// @ts-check

import { spawn } from "node:child_process";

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
 * One long-lived git cat-file process used to read object metadata or content.
 */
export class CatFileBatch {
  /**
   * @param {string} repoPath
   * @param {"--batch"|"--batch-check"} mode
   * @param {number} inactivityTimeoutMs
   */
  constructor(repoPath, mode, inactivityTimeoutMs) {
    this.child = spawn("git", ["cat-file", mode], {
      cwd: repoPath,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.reader = new StreamReader(this.child.stdout);
    this.inactivityTimeoutMs = inactivityTimeoutMs;
    this.stderr = "";
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-20_000);
    });
    this.child.on("error", (error) => {
      this.processError = error;
    });
    this.child.on("close", (code) => {
      this.exitCode = code ?? 1;
    });
  }

  /** @param {Promise<T>} promise @template T */
  async #withInactivityTimeout(promise) {
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.child.kill("SIGTERM");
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

  /** @param {string} oid */
  async #request(oid) {
    if (this.processError) throw this.processError;
    if (this.exitCode !== undefined) {
      throw new Error(
        `git cat-file exited (${this.exitCode}): ${this.stderr.trim()}`,
      );
    }
    if (!this.child.stdin.write(`${oid}\n`)) {
      await new Promise((resolve, reject) => {
        this.child.stdin.once("drain", resolve);
        this.child.stdin.once("error", reject);
      });
    }

    return this.#withInactivityTimeout(this.reader.readLine());
  }

  /** @param {string} oid */
  async check(oid) {
    const line = await this.#request(oid);
    const [objectOid, type, rawSize] = line.split(" ");
    if (type === "missing" || objectOid !== oid) {
      return { found: false, size: null, type: null };
    }
    const size = Number(rawSize);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`Invalid git cat-file size response: ${line}`);
    }
    return { found: true, size, type: type ?? null };
  }

  /** @param {string} oid */
  async read(oid) {
    const header = await this.#request(oid);
    const [objectOid, type, rawSize] = header.split(" ");
    if (type === "missing" || objectOid !== oid) {
      return { found: false, type: null, content: null };
    }
    const size = Number(rawSize);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`Invalid git cat-file size response: ${header}`);
    }
    const content = await this.#withInactivityTimeout(
      this.reader.readBytes(size),
    );
    const separator = await this.#withInactivityTimeout(
      this.reader.readBytes(1),
    );
    if (separator[0] !== 0x0a) {
      throw new Error("Invalid git cat-file object terminator");
    }
    return { found: true, type: type ?? null, content };
  }

  async close() {
    if (this.exitCode !== undefined) return;
    this.child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill("SIGTERM");
        resolve(undefined);
      }, 1000);
      this.child.once("close", () => {
        clearTimeout(timer);
        resolve(undefined);
      });
    });
  }

  /** @type {NodeJS.ErrnoException|undefined} */
  processError;

  /** @type {number|undefined} */
  exitCode;
}
