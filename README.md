# Strata

Strata reconstructs how a codebase's symbols and architecture evolved over Git
history. [STRATA.md](./STRATA.md) is the product and engineering source of
truth.

## Development setup

- Node.js 20 or newer
- pnpm 10 (the repository pins its expected version in `package.json`)

```sh
pnpm install
pnpm check
```

The workspace is split into `core`, `lineage`, `analysis`, `server`, `cli`, and
`web` packages. Core owns shared configuration, structured logging, and the
SQLite schema/migration runner; package dependencies follow the direction
documented in [STRATA.md](./STRATA.md).
