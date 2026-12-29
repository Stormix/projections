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

The built-in is composable: it is the default composition of the public Elixir
library [`githubnext_projections_ecto`](../sdk-elixir/ecto/README.md)'s stages,
run by its program
([`cmd/ecto-schema/main.exs`](../sdk-elixir/cmd/ecto-schema/main.exs)). This
crate describes it and runs the program with
[`elixir-support`](../elixir-support/README.md), until the Elixir extractors
publish to hex.pm
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
A team's own field macros are macros it adds to the library's schema DSL in a
small custom extractor; see [Extending](#extending).

## Requirements

Elixir 1.16 or newer, on Erlang/OTP 25 or newer, on `PATH` outside the examined
repository: the machine's Elixir runs the program. Before this release the
built-in needed nothing; built-ins for a code ecosystem are written in its
language and may need its runtime
([0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).
A revision with no Elixir source in a `lib` directory and no migration has no
schema, which the built-in says without Elixir. Nothing is installed, and a
missing or older Elixir fails the extraction, saying what it found.

It reads the sources as text and never runs the application, so it needs no
`--trust`, no network, no Mix, no dependencies and no database. Because Erlang
can't open a file without following a link, it reads the revision's files from a
copy with no links in it that the runner makes on every operating system; a link
or special file the copy leaves out is named in the extraction's limitations.

## How schemas are read

The library reads the source with
[`githubnext_projections_elixir`](../sdk-elixir/elixir/README.md)'s reader, the
same whichever Elixir runs it, and interprets Ecto's macros as `Ecto.Schema`
defines them, without compiling or running anything.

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
stage is made with. The extension is a custom extractor: a small Elixir script
that runs the library's `run` with the default composition, its schemas stage
made with your DSL. It draws every table, column and key the built-in draws,
under the same IDs, plus your macros' columns:

```elixir
alias Projections.Ecto
alias Projections.Ecto.{Dsl, Reader, Schema}

# `soft_delete()` stands for one line of Ecto, in the schema it is in.
macros =
  Dsl.define(Dsl.ecto(), "soft_delete", fn reader, schema, call, within ->
    case Reader.expand(reader, schema, call.statement, "field :deleted_at, :utc_datetime", within) do
      {:ok, read} -> read
      {:error, _} -> {reader, Schema.unread(schema, call.statement)}
    end
  end)

Ecto.run(fn options ->
  options |> Ecto.defaults() |> Projections.Pipeline.replace(Ecto.stage_schemas(), Ecto.schemas_stage(macros))
end)
```

```json
{
  "id": "database",
  "extractor": {
    "command": ["elixir", "tools/database/extract.exs"],
    "access": "files",
    "linkFree": ["linux", "macos", "windows"],
    "sources": ["tools/database"]
  },
  "renderer": "database"
}
```

The script is `tools/database/extract.exs`, which the machine's `elixir` runs
from the project root. The [library's README](../sdk-elixir/ecto/README.md) says
how it installs the library, from a checkout of the release's tag and offline,
and describes the core (the `Reader`, the `Dsl` and what a macro uses: `expand`,
`Within`, `Column`), the stages, and the complete example its extension
conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-ecto-schema
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte, with the machine's Elixir, and checks that a revision with nothing to read
needs no Elixir; the library's own tests hold it to the same goldens. The
library's behavior is tested in Elixir
([`sdk-elixir/ecto`](../sdk-elixir/ecto/README.md#tests)).

The tests keep the `database` renderer's Ecto scenario
(`packages/renderers/database/fixtures/ecto-storefront-{before,after}.json`)
equal to this extractor's output; `PROJECTIONS_UPDATE_GOLDEN=1` regenerates the
golden files.
