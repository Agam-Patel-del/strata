# @strata/server

Express + Zod HTTP query API for Strata:

- Opens the SQLite index in **read-only** mode (`openReadOnlyDatabase`).
- Validates all path and query parameters with `zod`, returning HTTP `400` on invalid input and `404` on missing entities.
- Enforces cursor pagination (`cursor`, `limit`, `nextCursor`, `hasMore`), a hard response size cap (`maxResponseBytes`), and a per-query time budget (`queryBudgetMs`, setting `partial: true` if exceeded or when index issues exist).

## Endpoints

- `GET /api/status`
- `GET /api/symbols?q=&cursor=&limit=`
- `GET /api/files?q=&cursor=&limit=`
- `GET /api/file?path=&commit=`
- `GET /api/symbol?path=&line=&commit=`
- `GET /api/symbol/:id/history?cursor=&limit=`
- `GET /api/symbol/:id/diff?fromVersion=&toVersion=`
- `GET /api/symbol/:id/cochange?cursor=&limit=`
- `GET /api/symbol/:id/suspects?since=&cursor=&limit=`
- `GET /api/commit/:oid`
- `GET /api/commits?cursor=&limit=`
- `GET /api/graph/dependencies?commit=&cursor=&limit=`
