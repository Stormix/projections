---
description: "The core of go-orm-schema, public so a team composes its own naming conventions on top"
---

# Go ORM

`projections-extractor-go-orm` is the core of the
[`go-orm-schema`](../go-orm-schema/README.md) built-in, public so a team can
encode its own schema conventions on top of it rather than fork it. The built-in
is this crate's default composition:

```rust
projections_extractor_go_orm::extract(cx, projections_extractor_go_orm::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_go_orm::run(|options| defaults(options).after(STAGE_MODELS, [prefix()]))
}
```

It reads Go itself, with no Go toolchain, and uses the
[Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-go-orm = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `read(path, source)` reads a Go file into a `File`: its package, imports,
  `Struct`s and their `Field`s, `TableName()` methods, the `Call`s that may
  register models or set xorm's mappers (each with the `Step`s of the expression
  it's called on), the names it binds in each block or the package (`Binding`s,
  by `Scope`, with the file's `blocks`), the `Type`s of its struct fields and of
  what its functions and methods return, and GORM's naming.
  `prove(files, modules)` keeps, as each file's `Registration`s and mappers
  (`MapperTarget`), only the calls made on the ORM: on a value of its package's
  types or one obtained from one, and `RegisterModel` as a function of a package
  that imports xorm; a function of another package named `Sync` registers
  nothing. `declares(files)` says which registrations declare models, and
  `registering_sources(files)` which of a project's Go sources register any. A
  stage after `files` can add the registrations a house wrapper makes to
  `Database::sources`.
- `tag_value(tag, key)` reads a struct tag's key as Go does, `orm_of(tag)` the
  ORM it is written for, and `tag_spec(tag, orm)` the `Spec` it declares.
- `models(files, modules)` resolves the registered models through each file's
  imports and the `Module`s `go.mod` files declare, into `Models`: each `Model`
  (its `Key`, `Orm`, `table`, whether a `TableName()` `named` it, the name it
  was `given`, `Column`s, `Index`es and `Association`s) and the references not
  resolved.
- `extraction(models, infer)` draws the tables, with the foreign keys
  associations declare and, when `infer`, those a `<table>_id` column's name
  implies. A column names a table by its current name or the name it was given,
  so a table a stage renamed keeps its inferred foreign keys.
- The ORMs' naming is at hand for a naming strategy of your own: `gorm_name`
  (GORM's `toDBName`), `plural` (its pluralizer) and xorm's `Mapper`s.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the Go `sources` read and the `registering` ones, the `modules`,
whether to `infer` foreign keys, the `models` and the `unresolved` references,
the `entities`, `relationships` and more `metadata`. `defaults(options)` is, in
order:

| Stage                       | What it does                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| `go-orm-schema/files`       | Reads the selected Go sources and the modules `go.mod` files declare.                         |
| `go-orm-schema/models`      | Resolves the registered models into tables, named by their `TableName()` or the ORM's naming. |
| `go-orm-schema/conventions` | Applies the definition's `inputs.conventions` (a table naming rule); nothing without them.    |
| `go-orm-schema/entities`    | Draws each table, its columns, keys and indexes, and the foreign keys between them.           |

Each stage has a factory that makes it: `files(paths, exclude)`,
`models_stage()`, `conventions(naming)` and `entities(infer)`.
`defaults(options)` builds the pipeline from them, giving each stage its part of
`Options` (the paths and exclusions, the table naming rule, whether to infer
foreign keys), which `options(definition)` reads once from the definition's
inputs, conventions included; no stage reads the inputs while it runs. The files
stage checks its paths as the inputs' are, and the conventions stage and
`conventions::tables` and `table_prefix` check a naming rule as the definition's
is checked (`Rule::check`).

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Rename tables, or change their columns, after
`models`; change the entities after `entities`.

## Conventions

The built-in's conventions (`inputs.conventions`; see the
[`go-orm-schema` README](../go-orm-schema/README.md#conventions)) are the
`conventions` module: `conventions::read` checks a definition's, and each rule
builds a stage, `conventions::table_prefix(prefix, suffix, case)`, which a
custom extractor composes as it would its own. The `conventions` stage runs a
definition's. The extension conformance test checks each against the
hand-written stage it stands for.

## Extending

GORM's `NamingStrategy{TablePrefix: "shop_"}` prefixes every table it names, but
the reader can't run the Go that configures it, so the built-in draws the
unprefixed names. This stage applies it after `models`, leaving the tables a
`TableName()` names as they are:

```rust
use projections_extractor_go_orm::{STAGE_MODELS, Stage, defaults};

fn prefix() -> Stage {
    Stage::new("table-prefix", |database| {
        for model in database.models.iter_mut().filter(|model| !model.named) {
            model.table = format!("shop_{}", model.table);
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_go_orm::run(|options| defaults(options).after(STAGE_MODELS, [prefix()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes this stage on top of the default and checks that the
extraction is the built-in's with the ORM-named tables renamed, their declared
and inferred foreign keys following them.

## Tests

```sh
cargo test -p projections-extractor-go-orm
```

The built-in's output, pinned on its fixtures, is
[`go-orm-schema`](../go-orm-schema/README.md#tests)' test.
