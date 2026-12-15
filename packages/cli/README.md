# @strata/cli

Commander-based CLI for Strata (`strata`):

- `strata index <repo> [--db path] [--since rev] [--history first-parent|full] [--workers N] [--reindex] [--log-level level]`: ends with a summary of the issues recorded in this run
- `strata status <repo> [--db path]`: indexed vs repository HEAD, stages not yet caught up, issues by kind
- `strata history <repo> <path>:<line> [--db path] [--limit N] [--oldest-first] [--cursor c]`: newest versions first, one page at a time
- `strata cochange <repo> <path>:<line> [--db path] [--limit N]`
- `strata suspects <repo> <path>:<line> [--db path] [--since rev] [--limit N]`
- `strata bisect <repo> --good <rev> --bad <rev> --cmd "<test command>"`
- `strata serve [repo] [--db path] [--port N] [--host addr]`: serves every repository in the registry (plus `<repo>`, which the UI opens on), with the web UI when it is built (`pnpm build`), otherwise the API only, with a warning; exits with an error when the port is in use
- `strata repos [--json]` / `strata repos remove <repo>`: the registry of indexed repositories (`$STRATA_HOME/repos.json`, default `~/.strata`), written by every successful `strata index`
- `strata eval [--write-result]`

All commands support `--json`, write progress to `stderr`, results to `stdout`, and return meaningful exit codes (`0` ok, `1` error, `2` invalid arguments, `3` not found).

`<path>` may be relative to the repository root (`src/a.ts`, `./src/a.ts`) or an absolute path inside the repository.

JSON logs (pino) go to `stderr` only when asked for, with `--log-level` or `LOG_LEVEL`; `info` adds progress heartbeats (stage, items processed, rate, RSS) every 5 seconds.
