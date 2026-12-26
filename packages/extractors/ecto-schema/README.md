---
description: Ecto schema modules and migrations as a database schema (database/v0)
---

# Ecto schema — `database/v0`

`ecto-schema` describes the data model an Elixir application's Ecto schema
modules declare: a `table` per `schema` (and per `embedded_schema`, marked
embedded), a `column` per column, and `constraint`s for primary keys, foreign
keys, and the indexes and check constraints its migrations create, in the shapes
[`rails-schema`](../rails-schema/README.md) uses, so the
[`database`](../../renderers/database/README.md) renderer draws it.

```json
{
  "id": "database",
  "extractor": "ecto-schema",
  "inputs": {"paths": ["apps/shop/lib"], "migrations": "apps/shop/priv/repo/migrations"}
}
```

- `inputs.paths`: directories or files whose `.ex` files to read. Without it,
  every `.ex` file in a `lib` directory at any depth, except under `deps/`,
  `_build/`, `test/` and the like.
- `inputs.migrations`: migration directories, or `false` to read none. Without
  it, every `priv/<repo>/migrations` directory.

The subject is the files that declare a schema: a revision without any (before
the application had one) is `absent`.

The built-in is composable: it is the default composition of the public
[`ecto`](../ecto/README.md) library's stages, and this crate only describes it.
A team's own field macros are macros it adds to the library's schema DSL in a
small custom extractor; see [Extending](#extending).

## How schemas are read

Projections reads the source with
[`elixir-support`](../elixir-support/README.md)'s reader and interprets Ecto's
macros as `Ecto.Schema` defines them: no Elixir, Mix, dependencies, compile or
database, and no trust.

- `schema "table"` and `embedded_schema`, in modules at any nesting depth, with
  the module's `@primary_key` (default `{:id, :id, autogenerate: true}`, or
  `:binary_id` for an embedded schema), `@foreign_key_type`, `@timestamps_opts`
  and `@schema_prefix`, set in the module or literally in the `__using__` macro
  of a module it uses.
- `field` (type, `source:`, `default:`, `primary_key:`, `Ecto.Enum`'s `values:`,
  other options as written; `virtual: true` fields aren't columns), `timestamps`
  (`type:`, `inserted_at:`, `updated_at:` and their `_source` options),
  `belongs_to` (its key column, with `foreign_key:`, `type:`, `references:`,
  `source:`, `primary_key:` and `define_field: false`), and `embeds_one` and
  `embeds_many` (a column, and an inline schema when given a block).
- `has_one` and `has_many` change no table of their own: one adds a foreign key
  on the related schema's column when that schema has no `belongs_to` for it. A
  `many_to_many` is a `many-to-many` relationship between the two tables.
- Association targets resolve through `alias` directives (`alias A.{B, C}` and
  `as:` included), those a used module's `__using__` adds (following the modules
  it uses in turn), nested modules and `__MODULE__`.
- Fields in `if`, `unless` and other macros' blocks are read with the condition
  in `data.conditions`; other statements in a schema block are listed in the
  table's `data.unread`, unless you teach the reader them (see
  [Extending](#extending)).

Migrations are applied in the order of their file names' timestamps, reading
each module's `change` or `up` function: `create` and `create_if_not_exists` of
`index`, `unique_index` (or `unique: true`) and `constraint` (`check:` or
`exclude:`); `drop` and `drop_if_exists` of the same, or of a table and its
indexes; and `rename table(...), to: table(...)`. Index names follow
`Ecto.Migration.Index`'s default, the table and columns joined with `_` and
ending in `_index`. Indexes land on the table the first schema mapping that
table has, in the index's `prefix:`.

## What the extraction contains

- `table`: identified by prefix and name (`table:/customers`,
  `table:analytics/events`); when two modules map one table, the later one is
  `table:/customers/<Module>`, both labeled with their module. An embedded
  schema is `embedded:<Module>`, labeled `<Module> (embedded)`. Data: `module`,
  `database` (the prefix), `namespace` (the prefix, when there is one), `name`
  or `embedded`, and `unread` when there is any.
- `column`: `column:<table>/<column>`. Data: `table`, `type` (the Ecto type as
  written), `primaryKey`, `hasDefault`, `default`, and `field` (when the column
  is a field's `source:`), `values`, `association`, `conditions` and `options`
  when they apply.
- `constraint`: `primary-key`, `foreign-key` (with `target`, `targetModule`,
  `references` and `association`), `index`, `unique`, `check` or `exclusion`
  (with `databaseName` and the index's `where`, `using`, `include` or the
  check's `expression`), contained by its table and constraining its columns.
- Relationships: `contains`, `constrains`, `references` (a foreign key to its
  table), `foreign-key` (column to column), `many-to-many` (table to table, with
  `association` and `joinThrough`). An embed is its column, typed
  `embeds_one Address` as written, with the module it resolves to in
  `data.options.embeds` and no relationship.

Metadata records the schema files read, the number of migrations, what was
skipped (migration statements not read, indexes on tables no schema maps, files
that aren't valid Elixir) and the extraction's limitations.

## Extending

A field macro of your own, such as `money :balance` for an amount and its
currency or `soft_delete()` for the column every soft-deleted table has, is
listed in the table's `data.unread`: the reader can't know which columns it
declares. Teach it the macro instead, as a macro of the schema DSL the `schemas`
stage is made with. The extension is a custom extractor: a small Rust program
that runs the library's `run` with the default composition, its schemas stage
made with your DSL. It draws every table, column and key the built-in draws,
under the same IDs, plus your macros' columns:

```rust
use projections_extractor_ecto::{Dsl, Macro, STAGE_SCHEMAS, defaults, schemas_stage};

fn main() -> std::process::ExitCode {
    let mut macros = Dsl::ecto();
    // `soft_delete()` stands for one line of Ecto, in the schema it is in.
    macros.define(
        "soft_delete",
        Macro::new(|reader, schema, call, within| {
            if reader.expand(schema, call.statement, "field :deleted_at, :utc_datetime", within).is_err() {
                schema.unread.push((call.statement.line, call.statement.compact()));
            }
        }),
    );
    projections_extractor_ecto::run(|options| defaults(options).replace(STAGE_SCHEMAS, schemas_stage(macros)))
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

The [`ecto` README](../ecto/README.md) describes the core (the `Reader`, the
`Dsl` and what a macro uses: `expand`, `Within`, `Column`), the stages, and the
complete example its extension conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-ecto-schema
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte.

The tests keep the `database` renderer's Ecto scenario
(`packages/renderers/database/fixtures/ecto-storefront-{before,after}.json`)
equal to this extractor's output; `PROJECTIONS_UPDATE_GOLDEN=1` regenerates the
golden files.
