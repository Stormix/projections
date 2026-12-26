---
description: "The core of ecto-schema, public so a team composes its own schema macros on top"
---

# Ecto

`projections-extractor-ecto` is the core of the
[`ecto-schema`](../ecto-schema/README.md) built-in, public so a team can encode
its own schema conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_ecto::extract(cx, projections_extractor_ecto::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_ecto::run(|options| defaults(options).replace(STAGE_SCHEMAS, schemas_stage(macros())))
}
```

It reads Elixir with [`elixir-support`](../elixir-support/README.md)'s reader
(whose syntax types it re-exports: `Arg`, `Block`, `Expr`, `Kind`, `parse`) and
uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository at
the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-ecto = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `Reader` reads a file's schema modules as Ecto's `schema` and
  `embedded_schema` macros define them, with a schema DSL: each `Schema`'s
  table, `Column`s and `Association`s, configured by `Defaults` (the module
  attributes a module or a used module's `__using__` sets).
  `schemas_with(statements, path, using, dsl)` reads one file's,
  `schemas(statements, path, using)` with Ecto's DSL, and `using_defaults`
  gathers the `__using__` macros' attributes.
- `Dsl` is the schema DSL, each `Macro` by name. `Dsl::ecto()` is
  `Ecto.Schema`'s own (`field`, `timestamps`, `belongs_to`, `has_one`,
  `has_many`, `many_to_many`, `embeds_one`, `embeds_many`). A macro the DSL
  lacks is a condition's or another library's (`Reader::unknown`): with a block,
  its fields are read under it as a condition; without one, the statement is
  listed in the table's `data.unread`.
- `Migrations` applies migrations, in order, for their indexes, unique indexes
  and check constraints, and `extraction(schemas, migrations)` draws the tables.

A `Macro` reads an `Invocation` (the statement, its name, arguments and block)
into the `Schema` being read, `Within` the module's defaults, its aliases and
the conditions in effect. `Reader::expand(schema, statement, elixir, within)`
reads Ecto the macro stands for, at the macro's line; `Reader::statement` reads
one statement as the DSL does; a macro can also push `Column`s and
`Association`s itself.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the parsed `sources`, the `schemas` read, the `migrations`
applied and their files, what was `skipped`, and the `entities`, `relationships`
and more `metadata`. `defaults(options)` is, in order:

| Stage                    | What it does                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `ecto-schema/files`      | Reads the selected sources that declare a schema, and those in `lib` that define a `__using__` macro.          |
| `ecto-schema/schemas`    | Reads the schema modules they declare, their blocks with the schema DSL it was made with.                      |
| `ecto-schema/migrations` | Applies the migrations (`inputs.migrations`, else every `priv/<repo>/migrations`), in their timestamps' order. |
| `ecto-schema/entities`   | Draws each table, its columns, keys and indexes, and the foreign keys between them.                            |

Each stage has a factory that makes it: `files(paths)`, `schemas_stage(dsl)`,
`migrations(directories)` and `entities()`. `defaults(options)` builds the
pipeline from them, giving the files stage the sources `Options` selects
(`paths`), the schemas stage Ecto's DSL (`Dsl::ecto()`) and the migrations stage
the directories it names (`migrations`), which `options(definition)` reads once
from the definition's inputs; no stage reads the inputs while it runs. A stage
rejects an empty list as its input does.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the schemas stage with a DSL that defines
your schema macros; change the schemas read after it, or the entities after
`entities`.

## Extending

A team's field macros are macros of its own in the DSL. This DSL, Ecto's own
with two more, makes the schemas stage that teaches the reader them:
`money :name` stores an amount and its currency in two columns, and
`soft_delete()` adds the `deleted_at` column every soft-deleted table has.
Without them both are listed in the table's `data.unread`:

```rust
use projections_extractor_ecto::{Arg, Dsl, Macro, STAGE_SCHEMAS, defaults, schemas_stage};

fn macros() -> Dsl {
    let mut dsl = Dsl::ecto();
    dsl.define(
        "money",
        Macro::new(|reader, schema, call, within| {
            let Some(Arg::Positional(name)) = call.args.first() else { return };
            let Some(name) = name.atom() else { return };
            let fields = format!("field :{name}_amount, :decimal\nfield :{name}_currency, :string");
            if reader.expand(schema, call.statement, &fields, within).is_err() {
                schema.unread.push((call.statement.line, call.statement.compact()));
            }
        }),
    );
    dsl.define(
        "soft_delete",
        Macro::new(|reader, schema, call, within| {
            if reader.expand(schema, call.statement, "field :deleted_at, :utc_datetime", within).is_err() {
                schema.unread.push((call.statement.line, call.statement.compact()));
            }
        }),
    );
    dsl
}

fn main() -> std::process::ExitCode {
    projections_extractor_ecto::run(|options| defaults(options).replace(STAGE_SCHEMAS, schemas_stage(macros())))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these macros on top of the default and checks that every
table, column and key the built-in draws is there, unchanged, beside the macros'
columns.

## Tests

```sh
cargo test -p projections-extractor-ecto
```

The built-in's output, pinned on its fixtures, is
[`ecto-schema`](../ecto-schema/README.md#tests)' test.
