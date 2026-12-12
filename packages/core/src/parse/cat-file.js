// @ts-check

import { spawn } from "node:child_process";

/** Consecutive failed requests (each followed by a respawn) before giving up. */
const MAX_CONSECUTIVE_FAILURES = 3;

class StreamReader {
  /** @param {import("node:stream").Readable} readable */
  constructor(readable) {
    this.iterator = readable[Symbol.asyncIterator]();
    /** @type {Buffer<ArrayBufferLike>} */
    this.buffer = Buffer.alloc(0);
    this.closed = false;
  }

  /** @returns {Promise<void>} */
  async #append() {
    const result = await this.iterator.next();
    if (result.done) {
      this.closed = true;
      return;
    }
    const chunk = Buffer.isBuffer(result.value)
      ? result.value
      : Buffer.from(String(result.value));
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
  }

  /** @returns {Promise<string>} */
  async readLine() {
    while (true) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline !== -1) {
        const line = this.buffer.subarray(0, newline).toString("utf8");
        this.buffer = this.buffer.subarray(newline + 1);
        return line;
      }
      if (this.closed) throw new Error("Unexpected end of git cat-file stream");
      if (this.buffer.length > 4096) {
        throw new Error("Git cat-file response header exceeded 4096 bytes");
      }
      await this.#append();
    }
  }

  /** @param {number} length */
  async readBytes(length) {
    while (this.buffer.length < length && !this.closed) await this.#append();
    if (this.buffer.length < length) {
      throw new Error("Unexpected end of git cat-file object data");
    }

    const bytes = this.buffer.subarray(0, length);
    this.buffer = this.buffer.subarray(length);
    return bytes;
  }
}

/**
 * Raised when `git cat-file` keeps failing after respawns, i.e. Git itself is
 * unusable for this repository. Callers should abort the stage (resumably) rather
 * than record a failure for every remaining blob.
 */
export class CatFileUnavailableError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "CatFileUnavailableError";
  }
}

/**
 * @typedef {object} CatFileProcess
 * @property {import("node:child_process").ChildProcessWithoutNullStreams} child
 * @property {StreamReader} reader
 * @property {string} stderr
 * @property {boolean} dead
 * @property {number|undefined} exitCode
 * @property {Error|undefined} error
 */

/**
 * One long-lived git cat-file process used to read object metadata or content.
 * If the process dies, times out, or its output stream desynchronizes, it is
 * killed and transparently respawned on the next request, so one hung or killed
 * process does not fail every remaining blob of the run.
 */
export class CatFileBatch {
  /**
   * @param {string} repoPath
   * @param {"--batch"|"--batch-check"} mode
   * @param {number} inactivityTimeoutMs
   */
  constructor(repoPath, mode, inactivityTimeoutMs) {
    this.repoPath = repoPath;
    this.mode = mode;
    this.inactivityTimeoutMs = inactivityTimeoutMs;
    this.consecutiveFailures = 0;
    this.respawnCount = 0;
    /** Serializes requests: the protocol is strictly request/response. */
    /** @type {Promise<unknown>} */
    this.queue = Promise.resolve();
    /** @type {CatFileProcess} */
    this.proc = this.#spawn();
  }

  /** @returns {CatFileProcess} */
  #spawn() {
    const child = spawn("git", ["cat-file", this.mode], {
      cwd: this.repoPath,
      stdio: ["pipe", "pipe", "pipe"],
    });
    /** @type {CatFileProcess} */
    const proc = {
      child,
      reader: new StreamReader(child.stdout),
      stderr: "",
      dead: false,
      exitCode: undefined,
      error: undefined,
    };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      proc.stderr = (proc.stderr + chunk).slice(-20_000);
    });
    child.on("error", (error) => {
      proc.error = error;
      proc.dead = true;
    });
    child.on("close", (code) => {
      proc.exitCode = code ?? 1;
      proc.dead = true;
    });
    // EPIPE after the process died must not crash the run.
    child.stdin.on("error", () => {
      proc.dead = true;
    });
    return proc;
  }

  /** @param {CatFileProcess} proc */
  #kill(proc) {
    proc.dead = true;
    if (proc.exitCode === undefined) {
      try {
        proc.child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  }

  /**
   * @param {CatFileProcess} proc
   * @param {Promise<T>} promise
   * @template T
   */
  async #withInactivityTimeout(proc, promise) {
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.#kill(proc);
            reject(
              new Error(
                `git cat-file inactivity timeout after ${this.inactivityTimeoutMs} ms`,
              ),
            );
          }, this.inactivityTimeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Run one request/response exchange on a live process, respawning first if needed.
   * Any failure marks the process dead so the next request starts clean.
   * @param {(proc: CatFileProcess) => Promise<T>} exchange
   * @returns {Promise<T>}
   * @template T
   */
  #run(exchange) {
    const task = this.queue.then(async () => {
      if (this.proc.dead) {
        if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          throw new CatFileUnavailableError(
            `git cat-file ${this.mode} failed ${this.consecutiveFailures} times in a row; last stderr: ${this.proc.stderr.trim() || "(none)"}`,
          );
        }
        this.#kill(this.proc);
        this.proc = this.#spawn();
        this.respawnCount += 1;
      }
      const proc = this.proc;
      try {
        const result = await exchange(proc);
        this.consecutiveFailures = 0;
        return result;
      } catch (error) {
        this.consecutiveFailures += 1;
        this.#kill(proc);
        if (proc.error && error !== proc.error) {
          throw new Error(
            `git cat-file failed: ${proc.error.message}; ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        throw error;
      }
    });
    // Keep the chain alive after a rejection.
    this.queue = task.catch(() => undefined);
    return task;
  }

  /**
   * @param {CatFileProcess} proc
   * @param {string} oid
   */
  async #request(proc, oid) {
    if (proc.error) throw proc.error;
    if (proc.exitCode !== undefined) {
      throw new Error(
        `git cat-file exited (${proc.exitCode}): ${proc.stderr.trim()}`,
      );
    }
    if (!proc.child.stdin.write(`${oid}\n`)) {
      await this.#withInactivityTimeout(
        proc,
        new Promise((resolve, reject) => {
          proc.child.stdin.once("drain", resolve);
          proc.child.stdin.once("error", reject);
        }),
      );
    }
    return this.#withInactivityTimeout(proc, proc.reader.readLine());
  }

  /** @param {string} oid */
  check(oid) {
    return this.#run(async (proc) => {
      const line = await this.#request(proc, oid);
      const [objectOid, type, rawSize] = line.split(" ");
      if (type === "missing" || objectOid !== oid) {
        return { found: false, size: null, type: null };
      }
      const size = Number(rawSize);
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`Invalid git cat-file size response: ${line}`);
      }
      return { found: true, size, type: type ?? null };
    });
  }

  /** @param {string} oid */
  read(oid) {
    return this.#run(async (proc) => {
      const header = await this.#request(proc, oid);
      const [objectOid, type, rawSize] = header.split(" ");
      if (type === "missing" || objectOid !== oid) {
        return { found: false, type: null, content: null };
      }
      const size = Number(rawSize);
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`Invalid git cat-file size response: ${header}`);
      }
      const content = await this.#withInactivityTimeout(
        proc,
        proc.reader.readBytes(size),
      );
      const separator = await this.#withInactivityTimeout(
        proc,
        proc.reader.readBytes(1),
      );
      if (separator[0] !== 0x0a) {
        throw new Error("Invalid git cat-file object terminator");
      }
      return { found: true, type: type ?? null, content };
    });
  }

  async close() {
    await this.queue;
    const proc = this.proc;
    if (proc.exitCode !== undefined) return;
    proc.child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#kill(proc);
        resolve(undefined);
      }, 1000);
      proc.child.once("close", () => {
        clearTimeout(timer);
        resolve(undefined);
      });
    });
  }
}
