# @strata/cli

Commander-based CLI for Strata (`strata`):

- `strata index <repo> [--db path] [--since rev] [--history first-parent|full] [--workers N] [--reindex]`
- `strata status <repo> [--db path]`
- `strata history <repo> <path>:<line> [--db path] [--limit N]`
- `strata cochange <repo> <path>:<line> [--db path] [--limit N]`
- `strata suspects <repo> <path>:<line> [--db path] [--since rev] [--limit N]`
- `strata bisect <repo> --good <rev> --bad <rev> --cmd "<test command>"`
- `strata serve <repo> [--db path] [--port N] [--host addr]`
- `strata eval [--write-result]`

All commands support `--json`, write progress to `stderr`, results to `stdout`, and return meaningful exit codes (`0` ok, `1` error, `2` invalid arguments, `3` not found).
