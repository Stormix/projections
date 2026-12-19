---
description: "Read Drizzle migrations or an exported PostgreSQL schema with the TypeScript extractor SDK"
---

# Drizzle in TypeScript

The [example projection](../../.github/projections/drizzle-ts/projection.json)
draws the library from the
[Drizzle fixtures](../../packages/extractors/drizzle-schema/tests/fixtures/). It
uses the same `database/v0` IDs as the Rust built-in.

From the repository root, with dependencies installed and Projections 0.10.0 on
your path, run

```sh
npm run tools -- build packages/sdk
npm test -w tools/drizzle-extractor
projections show -p drizzle-ts --trust
projections check -p drizzle-ts --trust
```

## Use it in another repository

Follow
[the SDK guide](../../docs/guides/write-an-extractor.md#1-install-the-sdk) to
set up this directory as a workspace and install the SDK from the release that
matches your CLI. Keep the two pinned Drizzle dependencies in the workspace.
Copy the projection and change both `inputs.out` and `execution.scope` to your
migrations directory.

By default the extractor reads committed snapshots. It follows the last journal
entry in drizzle-kit 0.x. For 1.0 it reads each migration's `snapshot.json`
beside `migration.sql`. PostgreSQL uses Drizzle's `up` and `reconstruct`. MySQL
and SQLite store full snapshots in both formats.

Omit `out` to discover a single migrations directory, or set `inputs.config` to
a config file with a literal `out`. Include the config and candidate directories
in the scope. Config files are never executed. If several branches are still
open, merge them first or use the Rust built-in for PostgreSQL.

## See edits before generating a migration

For PostgreSQL, replace the projection's inputs and execution settings with

```json
{
  "inputs": {"mode": "schema", "schema": "src/db/schema.ts"},
  "execution": {"scope": ["src/db", "package.json"]}
}
```

This imports the module and runs its code, so use `--trust` only in a repository
you trust. Use named exports for the tables and include the module's imports in
the scope. Node must be able to load it directly. With drizzle-orm 0.x, install
the matching drizzle-kit 0.x in the app as well. The diagram links to the entry
module because Drizzle doesn't return declaration lines.

The [tests](test/schema.test.ts) show how to add a stage or mark tables with a
`deleted_at` column before the graph is built.
