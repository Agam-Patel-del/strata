# @strata/server

Express + Zod HTTP query API for Strata:

- Opens the SQLite index in **read-only** mode (`openReadOnlyDatabase`). `checkIndexReadable(dbPath)` reports whether an index opens and has the tables the API reads, without scanning it.
- `startServer` refuses (`403`) requests whose `Host` header is not an IP address, `localhost`/`*.localhost`, the bound host, this machine's name when bound to every interface, or one of `allowedHosts` (`createHostCheck`), so a DNS-rebinding page cannot read the API.
- Validates all path and query parameters with `zod`, returning HTTP `400` on invalid input and `404` on missing entities.
- Enforces cursor pagination (`cursor`, `limit`, `nextCursor`, `hasMore`), a hard response size cap (`maxResponseBytes`), and a per-query time budget (`queryBudgetMs`, setting `partial: true` if exceeded or when index issues exist).

## Endpoints

`startServer` serves one index (`dbPath`) or several (`repos`, `defaultRepoId`). `GET /api/repos` lists them; every endpoint below is also served per repository under `/api/r/<repoId>/...` (for example `/api/r/3f2a9c1b7d04/status`), and plain `/api/...` answers for the default repository.

- `GET /api/status`
- `GET /api/overview`: totals, symbol changes per month by class, most reworked live symbols, latest changes, top authors. Computed once per indexed HEAD on a worker thread (it reads every symbol version), so other requests are not held up; not ready within the query budget, it answers `202 { pending: true, partial: true }` and the client asks again
- `GET /api/symbols?q=&cursor=&limit=`
- `GET /api/files?q=&cursor=&limit=`
- `GET /api/file?path=&commit=` (at most 1 MiB and 50,000 lines of text; `contentIncomplete` and `partial` are true when the text was cut or git did not answer in 3 s)
- `GET /api/symbol?path=&line=&commit=`
- `GET /api/symbol/:id/history?cursor=&limit=`
- `GET /api/symbol/:id/diff?fromVersion=&toVersion=` (`partial` when either side's text could not be read whole)
- `GET /api/symbol/:id/cochange?cursor=&limit=`
- `GET /api/symbol/:id/suspects?since=&cursor=&limit=` (`since`: any revision git resolves; 400 if it names no commit, 404 if that commit is not indexed)
- `GET /api/commit/:oid`
- `GET /api/commits?cursor=&limit=`
- `GET /api/graph/dependencies?commit=&cursor=&limit=&path=` (with `path`: only the edges into and out of that file)
