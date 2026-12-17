---
description: "The built-in extractor for Drizzle ORM migration snapshots (database/v0)"
---

# Drizzle schema (`database/v0`)

`drizzle-schema` runs the [default passes](../drizzle/README.md#passes) from
`projections-extractor-drizzle`. The
[user guide](../../../docs/builtins/extractors/drizzle-schema.md) lists
supported snapshots and explains how to select a migrations folder.

## Extraction

PostgreSQL table IDs include the schema, even for `public`. For example,
`table:public/books` and `table:archive/books` appear as `books` and
`archive.books`. MySQL and SQLite use `table:books`.

The [database SDK](../sdk/src/database.rs) percent-encodes each part of an ID.
The `id` column of `public.books` has the ID `column:table%3Apublic%2Fbooks/id`.

<!-- prettier-ignore -->
| Entity | Data |
|---|---|
| `table` | PostgreSQL `namespace` and `rowLevelSecurity` when enabled |
| `column` | `table`, `type`, `nullable`, `primaryKey`, `list`, `hasDefault`, `default` and, where applicable, `dimensions`, `autoIncrement`, `identity`, `generated`, `generatedType` |
| `constraint` | `table`, `type`, `columns` and an optional `databaseName` |
| `enum` | PostgreSQL `namespace` and `values` |
| `view` | `definition`, `materialized` and PostgreSQL `namespace` |

Primary keys and unique constraints use their columns as part of the ID. Foreign
keys also include the target table, so changing `onDelete` or `onUpdate`
preserves the ID. The `target` and `references` fields identify the referenced
table and columns.

Indexes and checks use their names. An index can record `orders`, `expressions`,
`where` and `method`. A unique index has `type: "unique"` and `index: true`,
except where the library
[converts it to a unique constraint](../drizzle/README.md#the-model). A check
stores its SQL in `expression`.

| Relationship  | From        | To                   |
| ------------- | ----------- | -------------------- |
| `contains`    | Table       | Column or constraint |
| `constrains`  | Constraint  | Column               |
| `references`  | Foreign key | Target table         |
| `foreign-key` | Column      | Referenced column    |
| `enum-type`   | Column      | Enum                 |

The `metadata` object records `dialect`, `migrations`, `format`, `latest`,
`sources` and `limitations`.

## Extending

This pass marks tables that have a `deleted_at` column with `softDelete: true`.
It runs after `PASS_ENTITIES` so it can update the table entities directly.

```rust
use projections_extractor_drizzle::{PASS_ENTITIES, Pass, defaults, table_id};

fn main() -> std::process::ExitCode {
    let soft_delete = Pass::new("soft-delete", |database| {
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
    projections_extractor_drizzle::main(defaults().after(PASS_ENTITIES, [soft_delete]))
}
```

The [extension test](../drizzle/tests/extend.rs) checks that the pass leaves
other tables and relationships alone.

## Tests

`cargo test -p projections-extractor-drizzle-schema` compares the two snapshot
formats after each migration. See [the fixtures](tests/fixtures/README.md) for
the source schemas and regeneration commands.
