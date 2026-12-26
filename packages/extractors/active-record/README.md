---
description: "The core of rails-schema, public so a team composes its own schema statements and conventions on top"
---

# Active Record

`projections-extractor-active-record` is the core of the
[`rails-schema`](../rails-schema/README.md) built-in, public so a team can
encode its own schema conventions on top of it rather than fork it. The built-in
is this crate's default composition:

```rust
projections_extractor_active_record::extract(cx, projections_extractor_active_record::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_active_record::run(|options| defaults(options).before(STAGE_SCHEMAS, [timescale()]))
}
```

It reads Ruby with [`ruby-support`](../ruby-support/README.md)'s reader (whose
syntax types it re-exports: `Arg`, `Block`, `Call`, `Expr`, `Kind`, `Stmt`,
`parse`, and `Inflections`), SQL with [`sql-ddl`](../sql-ddl/README.md)
(sqlparser), and uses the [Rust extractor SDK](../sdk/README.md). Add it from
this repository at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-active-record = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
serde_json = "1"
```

## The core

- `read(statements, path, inflections, dsl)` reads a `db/schema.rb` into a
  `Schema`: its `Table`s (and views), each with `Column`s and `Constraint`s, its
  `ForeignKey`s, its enums and extensions (`Named`), and the statements it
  `skipped`. `read_schema(path, source, inflections, dsl)` reads either format,
  `db/structure.sql` with `sql-ddl`, mapping its SQL types and defaults to the
  Rails types and values `schema.rb` writes.
- `Dsl` is the schema DSL: each top-level statement's `Declaration`, by name.
  `Dsl::active_record()` is Active Record's schema dumper's (`create_table`,
  `add_index`, `add_check_constraint`, `add_foreign_key`, `create_enum`,
  `enable_extension`) and Scenic's `create_view`; each is also a public function
  a declaration of your own can call. A statement the DSL has no declaration for
  is skipped: listed in `metadata.skipped` and reported as a diagnostic.
- `extraction(sources)` draws the schemas as `database/v0` entities and
  relationships, and `extract_sources(files, inflections)` runs both on files in
  memory.
- `schema_files(cx, files, selected)`, `inflections(...)`, `schema_file`,
  `sql_format` and `is_sql` find an application's schema files and inflections
  as the built-in does.

A `Declaration` reads an `Invocation` (the statement as an `Expr`, its `Call`,
and the application's `inflections`) into the `Schema`: it can change a table
(`Schema::table_mut`), add tables, keys or enums, or `Schema::skip` a statement
it can't read. `foreign_key(from, to, call, line, inflections)` builds a foreign
key by Rails' defaults.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the schema files' `sources`, the `inflections` (and the
initializer they came from), the `schemas` read, and the `entities`,
`relationships` and more `metadata`. `defaults(options)` is, in order:

| Stage                   | What it does                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `rails-schema/files`    | Finds the schema files (`inputs.schema`, `inputs.schemas`, or the application's) and its inflections.   |
| `rails-schema/schemas`  | Reads each file's declarations, `db/schema.rb`'s with the schema DSL it was made with.                  |
| `rails-schema/entities` | Draws each table and view, its columns, keys and indexes, the foreign keys between them, and the enums. |

Each stage has a factory that makes it: `files(schemas, inflections)`,
`schemas(dsl)` and `entities()`. `defaults(options)` builds the pipeline from
them, giving the files stage its part of `Options`, the schema files (`schemas`)
and the inflections initializer (`inflections`) the definition names, which
`options(definition)` reads once from its inputs, and the schemas stage Active
Record's DSL (`Dsl::active_record()`); no stage reads the inputs while it runs.
The files stage checks them as the inputs are. With `Options::snapshot`,
`extract` reads the pre-exported schema instead.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the schemas stage with a DSL that defines
your statements; change the schemas read (add the foreign keys your naming
implies, say) after it, or the entities after `entities`. With
`inputs.snapshot`, the extraction is the pre-exported schema and no stage runs.

## Extending

A gem's statements in `db/schema.rb`, such as TimescaleDB's `create_hypertable`,
are skipped by the built-in. This DSL, Active Record's with the statement
defined, makes the schemas stage that teaches the reader it, kept in the table's
data, and a stage after it adds the foreign key a team's naming implies but the
database doesn't declare (`created_by_id` is the user who created the row):

```rust
use projections_extractor_active_record::{Declaration, Dsl, ForeignKey, STAGE_SCHEMAS, Stage, defaults, schemas};
use serde_json::{Map, json};

fn timescale() -> Dsl {
    let mut dsl = Dsl::active_record();
    dsl.define(
        "create_hypertable",
        Declaration::new(|schema, statement| {
            let call = statement.call;
            let name = call.positional().next().and_then(|name| name.name()).map(str::to_owned);
            let column = call.option("time_column").and_then(|column| column.name()).map(str::to_owned);
            match (name.and_then(|name| schema.table_mut(&name)), column) {
                (Some(table), Some(column)) => {
                    table.data.insert("hypertable".into(), json!({"timeColumn": column}));
                }
                _ => schema.skip(statement.expr.line, &statement.expr.text),
            }
            Ok(())
        }),
    );
    dsl
}

fn authors() -> Stage {
    Stage::new("authors", |database| {
        for schema in &mut database.schemas {
            let mut keys = Vec::new();
            for table in schema.tables.iter().filter(|table| !table.view) {
                // A key the schema already declares stays as declared.
                let declared = schema
                    .foreign_keys
                    .iter()
                    .any(|key| key.from == table.name && key.columns == ["created_by_id"]);
                if declared {
                    continue;
                }
                if let Some(column) = table.columns.iter().find(|column| column.name == "created_by_id") {
                    keys.push(ForeignKey {
                        from: table.name.clone(),
                        to: "users".into(),
                        columns: vec![column.name.clone()],
                        references: vec!["id".into()],
                        line: column.line,
                        data: Map::from_iter([("inferred".to_owned(), json!(true))]),
                    });
                }
            }
            schema.foreign_keys.extend(keys);
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_active_record::run(|options| {
        defaults(options).replace(STAGE_SCHEMAS, schemas(timescale())).after(STAGE_SCHEMAS, [authors()])
    })
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that every
table, column and key the built-in draws is there, unchanged, beside the
hypertable's data and the convention's foreign key.

## Tests

```sh
cargo test -p projections-extractor-active-record
```

The built-in's output, pinned on its fixtures, is
[`rails-schema`](../rails-schema/README.md#tests)' test.
