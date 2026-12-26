---
description: "The core of laravel-schema, public so a team composes its own schema conventions on top"
---

# Laravel database

`projections-extractor-laravel-database` is the core of the
[`laravel-schema`](../laravel-schema/README.md) built-in, public so a team can
encode its own schema conventions on top of it rather than fork it. The built-in
is this crate's default composition:

```rust
projections_extractor_laravel_database::extract(cx, projections_extractor_laravel_database::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_laravel_database::run(|options| defaults(options).replace(STAGE_APPLY, apply_stage(macros())))
}
```

It reads PHP with [`php-support`](../php-support/README.md)'s reader (whose
`Literal`, `Macro`, `MacroCall` and `Macros` it re-exports) and uses the
[Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-laravel-database = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- An `Application` is one application to read: its directory (`root`), its
  schema `dump` and its `migrations`, each a path and its contents.
- `apply(application, macros)` applies its dump, then its migrations in
  file-name order (those the dump holds aren't applied again), to the `State` a
  new database would have, and returns it as an `Applied`: the application's
  `root` and `dump` path, its `state` and the `migrations` it read. The `State`
  has its `tables` (each `Table` with its `columns`, `indexes`, `foreign_keys`,
  `options` and `origin`), the statements not applied (`unresolved`), those
  `skipped` because they change rows, and `notes`.
- `default_connection(config)` reads the default connection
  `config/database.php` names; `table_id` and `shown_type` name a table's entity
  and a column's type as the extraction does.
- `Macros` are the team's `Blueprint::macro`s, by exact name. A Blueprint method
  Laravel doesn't have is looked up there; a `Macro` returns the PHP a call to
  it stands for, with the Blueprint as `$table`
  (`$table->decimal('total', 12, 2);`), given the call's `MacroCall`: its
  `name`, and each argument's PHP source (`arguments`), name when passed by name
  (`names`) and literal value (`literals`). `argument(index, name)` and
  `text(index, name)` bind a parameter as PHP does, by name or else by position.
  That PHP is applied to the call's table, and what it adds is at the call's
  line. A macro that returns an error, PHP the reader can't parse, a call that
  spreads its arguments, or a call chained after a macro is listed as
  unresolved, with why.

## Stages

A `Stage` is a named step over the `Schema` stages share: the extractor's
context (`cx`), the `applications` read, the `states` applied (each an
`Applied`: the application's `root`, its `dump`, its `state` and the
`migrations` read, so a stage that filters or reorders them keeps each with its
own application), the `entities`, `relationships` and more `metadata`.
`defaults(options)` is, in order:

| Stage                   | What it does                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `laravel-schema/files`  | Reads each application's schema dump and migrations (`inputs.application`, `paths` and `dump`, else each found). |
| `laravel-schema/apply`  | Applies each application's dump and migrations with the team's macros.                                           |
| `laravel-schema/tables` | Draws each application's tables, columns, indexes and foreign keys.                                              |

Each stage has a factory that makes it: `files(application, paths, dump)`,
`apply_stage(macros)` and `tables()`. `defaults(options)` builds the pipeline
from them, giving the files stage the application, paths and dump of `Options`,
which `options(definition)` reads once from the definition's inputs, and the
apply stage no macros; no stage reads the inputs while it runs. The files stage
checks what it's given as the inputs are checked, before it reads anything.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the apply stage with your macros; change
the tables applied after `apply`; change or add to entities after `tables`.
Items an extension adds use an ID prefix of its own, never the built-in's
(`table:`, `column:`, `constraint:`).

## Extending

A team's `Blueprint::macro`s are macros of its own. The apply stage made with
these teaches the reader two: `$table->auditColumns()` records who created and
last changed a row, and `$table->money($name)` is an amount in the team's
precision, never negative. A second stage leaves out the tables of Laravel
Telescope, the team's debugging tool. Without them both macro calls are
unresolved, their columns are missing, and the tooling tables are listed:

```rust
use projections_extractor_laravel_database::{Macro, Macros, STAGE_APPLY, Stage, apply_stage, defaults};

fn macros() -> Macros {
    let mut macros = Macros::default();
    macros.define(
        "auditColumns",
        Macro::new(|_| {
            Ok("$table->foreignId('created_by')->nullable()->constrained('users');\n\
                $table->foreignId('updated_by')->nullable()->constrained('users');"
                .into())
        }),
    );
    macros.define(
        "money",
        Macro::new(|call| match call.text(0, "name") {
            Some(name) => Ok(format!("$table->decimal('{name}', 12, 2)->unsigned();")),
            None => Err("money takes the column's name".into()),
        }),
    );
    macros
}

fn without_tooling() -> Stage {
    Stage::new("without-tooling", |schema| {
        for applied in &mut schema.states {
            applied.state.tables.retain(|table| !table.name.starts_with("telescope_"));
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_laravel_database::run(|options| {
        defaults(options)
            .replace(STAGE_APPLY, apply_stage(macros()))
            .after(STAGE_APPLY, [without_tooling()])
    })
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that every
table, column and key the built-in draws is there, unchanged, beside the macros'
columns.

## Tests

```sh
cargo test -p projections-extractor-laravel-database
```

The built-in's output, pinned on its fixtures, and its schema tests are
[`laravel-schema`](../laravel-schema/README.md#tests)' tests.
