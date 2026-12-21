---
description: "Build a database diagram from Drizzle migrations or an exported PostgreSQL schema"
---

# @githubnext/projections-drizzle

This experimental package draws the same tables, columns, constraints, enums and
views as the Rust `drizzle-schema` built-in. Use the snapshot reader to review
generated migrations. To see PostgreSQL edits before anyone runs
`drizzle-kit generate`, use the schema reader.

## Try it locally

The package is unpublished. From a Projections checkout with dependencies
installed, build it and open the
[library example](../../../.github/projections/drizzle-ts/projection.json).

```sh
npm run tools -- build packages/extractors/drizzle-typescript
projections show -p drizzle-ts --trust
```

To try it in another repository, pack the workspace with
`npm pack -w @githubnext/projections-drizzle`. Install the resulting tarball as
a development dependency alongside the
[TypeScript SDK](../../../docs/guides/write-an-extractor.md#1-install-the-sdk).
Use Node 22.18 or later.

## Read migrations

In `.github/projections/schema/projection.json`, point `out` and the execution
scope at the migrations directory.

```json
{
  "id": "schema",
  "title": "Database schema",
  "extractor": {"command": ["node", "node_modules/@githubnext/projections-drizzle/dist/run.js"]},
  "renderer": "database",
  "inputs": {"out": "drizzle"},
  "execution": {"scope": ["drizzle"]}
}
```

Omit `out` to discover a single migrations directory. If there are several,
choose one with `out` or set `config` to a Drizzle config with a literal `out`.
Include the config and migrations in the scope. The reader never runs the config
or imports the schema.

The reader follows the last journal entry in Drizzle Kit 0.x. For 1.0 RC it
reads each migration's `snapshot.json` beside `migration.sql`. PostgreSQL uses
Drizzle's `up()` for older snapshots and `reconstruct()` for migration
histories. MySQL and SQLite store full snapshots in both formats.

Completed merges work. If two migrations still have no common successor, merge
them first. The Rust built-in can also combine compatible PostgreSQL branches.

## Read a PostgreSQL module

Replace the command, inputs and scope in the definition above with these fields.

```json
{
  "extractor": {"command": ["node", "node_modules/@githubnext/projections-drizzle/dist/run-schema.js"]},
  "inputs": {"schema": "src/db/schema.ts"},
  "execution": {"scope": ["src/db", "package.json"]}
}
```

This command **executes the module and its imports**. Use `--trust` only with
code you trust. Export tables by name and include the files they import in the
scope. Node must be able to load the module directly. For drizzle-orm 0.x,
install the matching drizzle-kit 0.x in the app as well. Drizzle returns no
declaration lines, so the diagram links to the entry module.

## Add a convention

Both readers use the same `database/v0` IDs and stages. Change the typed model
before the entities stage to mark tables that support soft deletion.

```ts
import {defaults, DRIZZLE, main} from '@githubnext/projections-drizzle'

await main(() =>
  defaults().before(DRIZZLE.ENTITIES, {
    name: 'library/soft-delete',
    run({analysis}) {
      for (const table of analysis.tables) {
        if (table.columns.some(column => column.name === 'deleted_at')) table.data.softDelete = true
      }
    },
  }),
)
```

For schema modules use `mainSchema` from
`@githubnext/projections-drizzle/schema`. To add your own entities or links,
insert a stage after `DRIZZLE.ENTITIES` and use `graph.draw()` or
`graph.connect()`. The [extension tests](test/schema.test.ts) exercise both
approaches.
