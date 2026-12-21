# @strata/cli

Commander-based CLI for Strata (`strata`):

- `strata index <repo> [--db path] [--since rev] [--history first-parent|full] [--workers N] [--reindex] [--log-level level]`: ends with a summary of the issues recorded in this run
- `strata status <repo> [--db path]`: indexed vs repository HEAD, stages not yet caught up, issues by kind
- `strata history <repo> <path>:<line> [--db path] [--limit N] [--oldest-first] [--cursor c]`: newest versions first, one page at a time
- `strata cochange <repo> <path>:<line> [--db path] [--limit N]`
- `strata suspects <repo> <path>:<line> [--db path] [--since rev] [--limit N]`
- `strata bisect <repo> --good <rev> --bad <rev> --cmd "<test command>"`
- `strata serve [repo] [--db path] [--port N] [--host addr] [--allow-host name]...`: serves every repository in the registry (plus `<repo>`, which the UI opens on), with the web UI when it is built (`pnpm build`), otherwise the API only, with a warning; exits with an error when the port is in use. Checks that each index can be read first: an unreadable one is listed as unavailable with a warning and never opened on, and `serve` fails when it is the named `<repo>` or none can be read. Answers only requests whose `Host` is an IP address, `localhost`, the `--host` name or an `--allow-host` name (DNS-rebinding guard), and warns when `--host` is reachable from other machines
- `strata repos [--json]` / `strata repos remove <repo>`: the registry of indexed repositories (`$STRATA_HOME/repos.json`, default `~/.strata`), written by every successful `strata index`
- `strata eval [--write-result]`

All commands support `--json`, write progress to `stderr`, results to `stdout`, and return meaningful exit codes (`0` ok, `1` error, `2` invalid arguments, `3` not found).

`bin.js` runs the CLI with a 4096 MiB heap (STRATA.md's default for the memory guard): when Node's own limit is lower and none was chosen with `--max-old-space-size` (directly or in `NODE_OPTIONS`), it starts the CLI again in a child Node process with that flag, passing stdio, signals and the exit status through. `STRATA_HEAP_MB` changes the size. An error no command handles prints one `Error:` line and exits `1`; `STRATA_DEBUG=1` adds the stack trace.

`<path>` may be relative to the repository root (`src/a.ts`, `./src/a.ts`) or an absolute path inside the repository.

JSON logs (pino) go to `stderr` only when asked for, with `--log-level` or `LOG_LEVEL`; `info` adds progress heartbeats (stage, items processed, rate, RSS) every 5 seconds.
