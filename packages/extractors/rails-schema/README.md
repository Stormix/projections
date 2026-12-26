---
description: A Rails application's db/schema.rb or db/structure.sql as a database schema (database/v0)
---

# Rails schema — `database/v0`

`rails-schema` describes the schema a Rails application's `db/schema.rb` or
`db/structure.sql` declares as `table`, `view`, `column`, `constraint` and
`enum` entities. `contains`, `constrains`, `references`, `foreign-key` and
`enum-type` relationships connect them, as
[`prisma-schema`](../prisma-schema/README.md)'s do. Every column has a string
`data.type`.

```json
{
  "id": "database",
  "extractor": "rails-schema",
  "inputs": { "schema": "web/db/schema.rb" }
}
```

- `inputs.schema`: one schema file; `inputs.schemas`: a list of them, which wins
  over `schema`.
- Without either, the application's schema files: `db/schema.rb` or
  `db/structure.sql`, and each `db/<database>_schema.rb` or
  `db/<database>_structure.sql` (Rails' multiple databases, such as Solid
  Queue's `db/queue_schema.rb`) beside it, at any depth. Files under `test/`,
  `spec/`, `vendor/`, `tmp/` and the like (an engine's dummy app) are ignored.
  More than one application fails and asks for `schema`.
- A database with both `schema.rb` and `structure.sql` is read from the one
  `config.active_record.schema_format` chooses, when `config/application.rb`
  assigns it `:sql` or `:ruby` unconditionally (not with a trailing `if` or
  `unless`, nor inside an `if`, `unless` or `case` block); otherwise from
  `schema.rb`.
- `inputs.inflections`: the initializer whose inflections decide default
  foreign-key columns; default `config/initializers/inflections.rb` beside
  `db/`.
- `inputs.snapshot`: a pre-exported `database/v0` extraction, read as
  `prisma-schema` reads one.

The built-in is composable: it is the default composition of the public
[`active-record`](../active-record/README.md) library's stages, and this crate
only describes it. A gem's or a team's own schema statements, and the foreign
keys a team's naming implies, are stages it adds in a small custom extractor;
see [Extending](#extending).

## How schemas are read

Projections reads `db/schema.rb` itself, with
[`ruby-support`](../ruby-support/README.md)'s reader: no Ruby, Bundler, gems,
Rails boot or database, and no trust. The file is Active Record's schema
dumper's output, so it is a small, regular part of Ruby, and reading it
statically works on every revision, including those whose gems are no longer
installed. Evaluating it against a stub of Active Record's DSL in Ruby would
need Ruby on every machine and every revision for no more information.

It reads `ActiveRecord::Schema.define` and `ActiveRecord::Schema[7.1].define`,
and inside them:

- `create_table` with `id:` (`false`, a type or `{type:}`), `primary_key:` (a
  name or a composite key), `default:`, `limit:`, `comment:`, `options:`,
  `charset:` and `collation:`.
- Columns: `t.<type> "name", ...` for any type (`string`, `jsonb`, `citext`,
  `st_point`, ...), `t.column "name", :type`, `t.virtual` (with `type:`),
  `t.enum` (with `enum_type:`), `t.references`/`t.belongs_to` and
  `t.timestamps`, with `null:`, `default:` (literals, or `-> { "sql" }`),
  `limit:`, `precision:`, `scale:`, `array:`, `comment:`, `collation:` and any
  other option, kept as written.
- `t.index` and `add_index` (column lists or an expression, with `unique:`,
  `where:`, `using:`, `order:`, `length:`, `opclass:`, `include:`, `type:` and
  `nulls_not_distinct:`), `t.check_constraint` and `add_check_constraint`,
  `t.unique_constraint`, `t.exclusion_constraint`.
- `add_foreign_key` (and `t.foreign_key`) with `column:`, `primary_key:`,
  `name:`, `on_delete:`, `on_update:`, `validate:` and `deferrable:`; the
  default column is the target table's singular name with `_id`, by
  ActiveSupport's inflections and the application's own.
- `create_enum`, `enable_extension` and Scenic's `create_view` (with
  `sql_definition:` and `materialized:`).

Any other statement (`execute`, a plugin's `create_function`, a conditional) is
listed in `metadata.skipped` with its file and line, and reported as a
diagnostic, rather than interpreted, unless you teach the reader it (see
[Extending](#extending)). A file without a `define` block, a foreign key from a
table the schema doesn't create, and unbalanced Ruby fail with the file and
line.

## How structure.sql is read

`db/structure.sql` is the database's own dump (pg_dump, mysqldump or sqlite3's
`.schema`), so Projections reads it with the [`sql-ddl`](../sql-ddl/README.md)
library (which `sql-schema` is built on) and
[sqlparser](https://crates.io/crates/sqlparser), in the dialect the dump shows
(backquoted names or `ENGINE=` are MySQL, `pg_catalog` or `::` casts PostgreSQL,
`AUTOINCREMENT` or `sqlite_` tables SQLite). The file is tokenized once and
split at top-level semicolons (a function body's `$$...$$` is one token), and
each statement is parsed on its own, so one the parser doesn't know is listed
rather than fatal. The parser's tree says what a statement declares; the tokens
give back expressions as the dump writes them.

It reads, into the same declarations as `schema.rb`'s:

- `CREATE TABLE`: columns with their type, `NOT NULL`, `DEFAULT`, generated
  (`GENERATED ALWAYS AS (...) STORED`) and identity or auto-increment columns,
  `COMMENT` and `COLLATE`; inline and table `PRIMARY KEY`, `UNIQUE`, `CHECK`,
  `FOREIGN KEY` and `EXCLUDE`, and MySQL's `KEY`, `UNIQUE KEY` and
  `FULLTEXT`/`SPATIAL KEY` (with prefix lengths).
- `CREATE [UNIQUE] INDEX` with its method (`using`, except `btree`), each
  column's order and operator class, `INCLUDE`, `NULLS NOT DISTINCT` and
  `WHERE`; an expression index keeps its column list's text as `expression`.
- `ALTER TABLE ... ADD CONSTRAINT` (primary key, unique, check, exclusion and
  foreign keys with `ON DELETE`, `ON UPDATE`, `DEFERRABLE` and `NOT VALID`) and
  `ALTER COLUMN ... SET DEFAULT`.
- `CREATE TYPE ... AS ENUM`, `CREATE EXTENSION`, `COMMENT ON` a table, view,
  column or index, `CREATE [MATERIALIZED] VIEW` and the `schema_migrations`
  rows, whose latest version is the schema's.

So that one schema reads the same from either file, SQL becomes what
`bin/rails db:schema:dump` would write: types are Rails types
(`character varying(120)` is `string(120)`, `timestamp(6) without time zone` is
`datetime(6)`, `smallint` is `integer(2)`, MySQL's `tinyint(1)` is `boolean` and
its `varchar(255)` plain `string`, a type created as an enum is `enum` with its
`enum_type`), a key filled by a PostgreSQL sequence is `serial` (`integer`) or
stays `bigint`, and another sequence-filled `bigint` is `bigserial`. Literal
defaults, alone or cast once (`'USD'::character varying`), are read as the
column's type reads them; any other default is `{"sql": ...}`, as a lambda's.
Primary keys are unnamed, and a foreign key's `fk_rails_<hash>` name, which
Rails generates, is left out. Rails' own `schema_migrations` and
`ar_internal_metadata` tables are left out, as the Ruby dumper leaves them out,
and so are the dump's session settings (`SET`, `pg_catalog.set_config`), the
sequences behind serial columns and mysqldump's `DROP` and lock statements.

Checks, index expressions, predicates and other expressions are the dump's text,
which PostgreSQL deparses with more parentheses and casts than the
pretty-printed form Rails writes into `schema.rb`
(`char_length((name)::text) > 0` rather than `char_length(name::text) > 0`). Any
other statement (a function, trigger or policy, an `ALTER TABLE` that does
something else, or SQL the parser can't read) is listed in `metadata.skipped`
and reported as a diagnostic, and `metadata.limitations` counts them by kind. A
file the tokenizer can't read (an unterminated string) fails with the file and
line.

## What the extraction contains

- `table`: identified by database and name (`table:/<name>` for the primary
  database, `table:<database>/<name>` for `db/<database>_schema.rb`). Data:
  `database`, `namespace` (the schema a schema-qualified name such as
  `billing.invoices` is in), `comment`, `options`, `charset`, `collation`.
- `column`: identified by table and name. Data: `type`, the Rails type with its
  size as `bin/rails db:schema:dump` writes it (`string(100)`, `decimal(10,2)`,
  `datetime(6)`, `[]` for an array, a PostgreSQL enum's name); `railsType`;
  `nullable`, `primaryKey`, `hasDefault`, `default`; and each option as written
  (`limit`, `precision`, `scale`, `array`, `comment`, `virtual`, ...).
  `databaseType` is absent: the SQL type depends on the adapter.
- `constraint`: primary keys, indexes (`index` or `unique`), checks, unique and
  exclusion constraints, identified by table, kind and name (an unnamed key by
  its columns), and foreign keys, identified by their columns and target table.
  Data: `type`, `columns`, `databaseName` and the options above; foreign keys'
  `target`, `references`, `onDelete` and `onUpdate`.
- `enum`: `create_enum`, with its `values`, and its `namespace` as a table's.

Defaults that Rails 7.0 changed are read as the file's own format declares:
under `ActiveRecord::Schema[7.0]` and later a `datetime` without `precision:`
has precision 6 (`datetime(6)`) and `precision: nil` has none; in an older
`ActiveRecord::Schema.define` file a missing precision means none. Upgrading
Rails, which rewrites every timestamp's options, therefore changes nothing. The
implicit primary key is `bigint`, Rails 5.1's default.

Each item's evidence names its schema file and line. Metadata records the files,
the extensions they enable, each one's format and migration version
(`schemaVersions`, which change on every migration without changing the schema;
a `structure.sql` has no format and records its `dialect`), skipped statements
and the extraction's limitations.

## Extending

A gem's statement in `db/schema.rb`, such as TimescaleDB's `create_hypertable`
or a partitioning gem's, is skipped: the reader can't know what it declares.
Teach it the statement instead, as a declaration of the schema DSL the `schemas`
stage is made with. Foreign keys your naming implies but the database doesn't
declare are keys a stage adds after `schemas`. The extension is a custom
extractor: a small Rust program that runs the library's `run` with the default
composition, its schemas stage made with your DSL. It draws every table, column
and key the built-in draws, under the same IDs, plus what your stages add:

```rust
use projections_extractor_active_record::{Declaration, Dsl, STAGE_SCHEMAS, defaults, schemas};

fn main() -> std::process::ExitCode {
    let mut timescale = Dsl::active_record();
    // `create_hypertable "metrics", time_column: "recorded_at"` marks the table it names.
    timescale.define(
        "create_hypertable",
        Declaration::new(|schema, statement| {
            let name = statement.call.positional().next().and_then(|name| name.name()).map(str::to_owned);
            match name.and_then(|name| schema.table_mut(&name)) {
                Some(table) => {
                    table.data.insert("hypertable".into(), true.into());
                }
                None => schema.skip(statement.expr.line, &statement.expr.text),
            }
            Ok(())
        }),
    );
    projections_extractor_active_record::run(|options| defaults(options).replace(STAGE_SCHEMAS, schemas(timescale)))
}
```

```json
{
  "id": "database",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/database/Cargo.toml"],
    "sources": ["tools/database"]
  },
  "renderer": "database"
}
```

The [`active-record` README](../active-record/README.md) describes the core (the
readers, the `Dsl` and what a declaration uses), the stages, and the complete
example its extension conformance test runs, which also adds a team's foreign
keys.

## Tests

```sh
cargo test -p projections-extractor-rails-schema
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte.
