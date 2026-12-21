---
description: "Rust library for reading Drizzle snapshots and extending drizzle-schema"
---

# Drizzle

This Rust library is provisional. When the
[TypeScript extractor](../drizzle-typescript/README.md#extending) ships, it will
replace this crate. The bundled `drizzle-schema` reader still works without
Node.js.

To extend [`drizzle-schema`](../drizzle-schema/README.md), add both crates to
`Cargo.toml`. Replace `<version>` with your Projections CLI version.

```toml
[dependencies]
projections-extractor-drizzle = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## Stages

`defaults(options)` runs these stages in order. Each stage reads and updates the
same `Database`.

<!-- prettier-ignore -->
| Stage | Result |
|---|---|
| `STAGE_FILES` | `folder` and `snapshots`, including file paths and line numbers |
| `STAGE_ROWS` | `dialect` and the DDL `rows` for the latest schema |
| `STAGE_SCHEMA` | A typed `Schema` with tables, enums and views |
| `STAGE_ENTITIES` | `database/v0` entities and relationships |

Each stage has a factory that makes it: `files(out, config)`, `rows()`,
`schema()` and `entities()`. `defaults(options)` builds the pipeline from them,
giving the files stage its part of `Options`, the migrations folder (`out`) or
the config file (`config`), which `options(definition)` reads once from the
definition's inputs; no stage reads the inputs while it runs. The files stage
checks them as the inputs' are.

## Extending

This stage marks tables that have a `deleted_at` column with `softDelete: true`.
It runs after `STAGE_ENTITIES` so it can update the table entities directly.

```rust
use projections_extractor_drizzle::{STAGE_ENTITIES, Stage, defaults, table_id};

fn main() -> std::process::ExitCode {
    let soft_delete = Stage::new("soft-delete", |database| {
        let marked: Vec<String> = database
            .schema
            .tables
            .iter()
            .filter(|table| table.column("deleted_at").is_some())
            .map(table_id)
            .collect();
        for entity in database
            .entities
            .iter_mut()
            .filter(|entity| marked.iter().any(|id| entity["id"] == *id))
        {
            entity["data"]["softDelete"] = true.into();
        }
        Ok(())
    });
    projections_extractor_drizzle::run(|options| defaults(options).after(STAGE_ENTITIES, [soft_delete]))
}
```

The [extension test](tests/extend.rs) checks that the stage leaves other tables
and relationships alone.

To leave a table out of the diagram, remove it from `database.schema` after
`STAGE_SCHEMA`. Use `table_id`, `column_id`, `enum_id` and `view_id` to match
schema items to entities.

`Pipeline` supports `before`, `after`, `replace` and `without`. Before reading
any files, `extract` calls `Pipeline::check` to report the first unknown stage
name and list the available stages. Custom stages can also write to
`database.metadata`.

## Reading snapshots

If neither `inputs.out` nor `inputs.config` is set, [`locate`](src/locate.rs)
looks for config files and migrations. The [0.x reader](src/journal.rs) and
[1.0 RC reader](src/folders.rs) both return DDL rows.

For PostgreSQL, `folders::rows` follows the first parent in `prevIds` back to
the base snapshot, then replays `deltas` in order. At a merge, it applies
changes from the other branches once, before the merge migration. For branches
that haven't merged yet, it checks the `footprints` Drizzle recorded for each
statement and stops if the branches conflict.

Renaming a column updates its foreign keys and indexes. If a change refers to an
object that no longer exists, the extractor skips the change and reports it.

## The model

`model::schema_of(dialect, rows)` accounts for differences between drizzle-kit
versions so an upgrade alone doesn't change the diagram.

- `numeric(8, 2)` becomes `numeric(8,2)`. A `text[]` column has `type: "text"`
  and `list: true`. The model stores defaults as SQL text and foreign key
  actions in lowercase.
- In checks and partial indexes, `"books"."price" >= 0` becomes `"price" >= 0`.
  String literals and schema-qualified references keep their original text.
- MySQL and SQLite can represent `unique()` as a constraint or an index. The
  model treats a unique index on ascending columns as a unique constraint unless
  it has a predicate or an expression.
- Names such as `members_email_unique` and `members_email_key` match
  drizzle-kit's naming patterns. The model omits these names even when you
  supply them explicitly.

`extraction(schema, sources)` passes the model and snapshot paths to the
[Rust SDK](../sdk/README.md) to emit entities and relationships.
