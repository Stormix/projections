---
description: "Tables, columns, keys and indexes of a Go application's xorm and GORM models, read statically (database/v0)"
---

# Go ORM schema — `database/v0`

Reads the models a Go application registers with [xorm](https://xorm.io) or
[GORM](https://gorm.io), and the tables, columns, keys, indexes and foreign keys
their struct tags declare, from the revision's Go source: no Go toolchain, no
build, no database and no `--trust`. The user guide is
[its page](../../../docs/builtins/extractors/go-orm-schema.md).

## Inputs

<!-- prettier-ignore -->
| Key | Meaning |
|---|---|
| `paths` | Directories or files of Go source to read; default every `.go` file but `_test.go` files and those under `vendor/`, `testdata/` and `node_modules/` |
| `exclude` | Directories or files of Go source not to read, such as migrations that sync snapshots of tables; default none |
| `inferForeignKeys` | `false` to draw only the foreign keys GORM associations declare; default `true` |
| `conventions` | How the ORM names the tables it derives, such as a prefix; see [Conventions](#conventions) |

The subject is the files that register models: a revision none of whose files
does (before the application had any) is
[absent](../../../docs/contracts/extractions.md#presence).

The built-in is composable: it is the default composition of the public
[`go-orm`](../go-orm/README.md) library's stages, and this crate only describes
it. A team's own naming strategy, such as a table prefix, is data in its
definition ([Conventions](#conventions)) or, beyond what data can say, a stage
it adds in a small custom extractor ([Extending](#extending)).

## Reading Go

The [`go-orm`](../go-orm/README.md) library reads the source:

- `../go-orm/src/lex.rs` tokenizes Go: identifiers, interpreted and raw strings
  (a struct tag is a raw string), numbers, punctuation and line ends; comments
  are skipped.
- `../go-orm/src/read.rs` reads each file's package directory, imports (by
  alias, else the path's last segment), struct types (single and grouped `type`
  declarations; each field's names, type as written and tag, an embedded field
  having no name), `TableName()` methods returning a string literal (with or
  without a named or pointer receiver), the calls that may register models
  (`RegisterModel`, `Sync`, `Sync2`, `AutoMigrate` with `new(T)`, `&T{}` or
  `T{}`, `T` optionally `pkg.T`, a literal's body skipped) or set the xorm
  mappers `SetMapper` (tables and columns), `SetTableMapper` and
  `SetColumnMapper` name, each with the expression it's called on and the block
  it's in, the names the file binds (variables, parameters and method receivers
  declared with a type, and names declared by assigning an expression or a
  composite literal, `:=`, `var x =` or a line of a `var (…)` group), each in
  its block (the package, a function's, an `if` statement's with its `else`
  branches, a `for`, `switch` or `select` statement's, a `case` clause's, or a
  block within one) from its position on, every declaration hiding the same name
  outside its block whether or not the reader can follow it, the types of its
  struct fields (an embedded field by its type's name) and of what its functions
  and methods return (named results too), and GORM's
  `schema.NamingStrategy{SingularTable: true}`. Interpreted strings are unquoted
  as Go's `strconv.Unquote` does, and so is a tag's quoted value.
- `../go-orm/src/proof.rs` keeps, across files, only the calls made on the ORM.
  A `Sync`, `Sync2`, `AutoMigrate` or mapper call counts when what it's called
  on is provably a value of that ORM's package (imported as `xorm.io/xorm`,
  `github.com/go-xorm/xorm`, `gorm.io/gorm` or `github.com/jinzhu/gorm`),
  followed step by step from the name declared in the nearest block around the
  call, or its package: a name declared with one of xorm's `Engine`,
  `EngineGroup`, `Session`, `Interface` or `EngineInterface` or GORM's `DB` or
  `Migrator`, the result of a call of the package (`gorm.Open(…)`) or of a
  method of such a value (`x.NewSession()`), a name assigned from either, the
  field or method of the struct type a name is declared with (`s.db` for
  `s *Store`), a struct that embeds one of those types, or a variable or
  function a repository package declares (`database.DB`). `RegisterModel` counts
  when the package it names, its own or the one it's qualified by, declares that
  function and imports xorm. A function of another package named `Sync`
  (`localproxycfg.Sync(…)`), or a method of a value whose type the source read
  doesn't declare, registers nothing.
- `../go-orm/src/tags.rs` reads a struct tag as Go's `reflect.StructTag.Get`
  does, then the ORM's own key: xorm's space-separated words (keywords
  case-insensitive, `NAME(argument)` forms, `'column'`, anything else a SQL
  type) and GORM's `;`-separated `key:value` settings.
- `../go-orm/src/naming.rs` names tables and columns as the ORMs do: xorm's
  `SnakeMapper`, `GonicMapper` and `SameMapper`, and GORM's `toDBName` (its
  common initialisms, then snake case) with jinzhu/inflection's common plural
  rules.

## Model

`../go-orm/src/model.rs` reads the registrations that declare models: every one,
unless some file calls `RegisterModel` (naming its models or not;
`../go-orm/src/read.rs` skips a function's declared name and an interface's
methods), whose list then is the xorm models (a direct `Sync` or `Sync2` being a
schema change, such as a migration's; GORM's `AutoMigrate` still declares its
models). It resolves each registered type (in the registering file's package, or
the imported package: under the module, from its `go.mod`, whose path the import
path starts with, else the directory the import path ends with) and reads its
fields, embedded structs' (xorm `extends`, GORM anonymous and `embedded` fields,
`gorm.Model`) as its own. Any other field is one column: an xorm embedded struct
without `extends` (a `JSON` column, say) as xorm's tag parser reads it, and a
GORM field whose tag sets `type` or a serializer, which GORM never reads as an
association. `../go-orm/src/build.rs` writes the extraction:

<!-- prettier-ignore -->
| Entity | `id` | `kind` | `data` |
|---|---|---|---|
| A model | `table:<table>`; a second model of one table `table:<table>/<package.Type>` | `table` | `name`, `struct`, `package`, `orm`, `tableName` (`TableName()` or `naming`) |
| A column | `column:<table id>/<column>` | `column` | `table`, `type` (Go), `databaseType` (the tag's SQL type or null), `primaryKey`, `nullable` (when known), `hasDefault`, `default`, `field`, `autoIncrement`, `role` (`created`, `updated`, `deleted`, `version`) |
| A key or index | `constraint:<table id>/<type>/<name or columns>` | `constraint` | `table`, `type` (`primary-key`, `unique`, `index`, `foreign-key`), `columns`, `name`; a foreign key's `target`, `references`, `association` or `inferred` |

Relationships are `contains` (table to column and constraint), `constrains`
(constraint to column), `references` (foreign key to its table), `foreign-key`
(column to column) and `many-to-many` (between two tables, with `joinTable`). A
foreign key inferred from a `<table>_id` name, and its relationships, have
`derived` confidence; everything else is `authoritative`. `metadata` names the
ORMs (`framework`), the registering files (`sources`), what wasn't resolved
(`unresolved`, each `{source, line, reason}`) and `limitations`.

## Conventions

Tables named by the ORM's naming follow its defaults: a GORM
`NamingStrategy{TablePrefix: "shop_"}` isn't applied, since the reader can't run
the Go that configures it. State it instead in `inputs.conventions`, with no
code and no `--trust` ([Conventions](../../../docs/contracts/conventions.md)).
The shared database `naming` convention names the tables the ORM derives; a
table a `TableName()` names keeps its name, and foreign keys, declared or
inferred, follow the renamed tables.

**Data: a prefix, a suffix and a case.** The ORM's name, in `case` (`snake`,
`camel` or `pascal`) if given, between `prefix` and `suffix`:

```json
{
  "id": "database",
  "extractor": "go-orm-schema",
  "inputs": { "conventions": { "naming": { "tables": { "prefix": "shop_" } } } }
}
```

The convention applies to tables only: columns are named by their tags or the
ORM's own naming, so `naming.columns` fails to load. Each rule is a stage the
library exports (`conventions::table_prefix`), run by the default composition's
`conventions` stage after `models`. A naming function of your own is a stage in
your own extractor ([Extending](#extending)).

## Extending

For a naming strategy a rule can't say (one that reads another file, or depends
on more than the type's name), write a stage of your own after `models`, which
renames the tables the ORM named (`Model::named` says which a `TableName()`
named). The extension is a custom extractor: a small Rust program that runs the
library's `run` with the default composition and your stage. It draws what the
built-in draws, with the tables renamed and their foreign keys, declared or
inferred, following them. This one is the `shop_` prefix above, written as code:

```rust
use projections_extractor_go_orm::{STAGE_MODELS, Stage, defaults};

fn main() -> std::process::ExitCode {
    let prefix = Stage::new("table-prefix", |database| {
        for model in database.models.iter_mut().filter(|model| !model.named) {
            model.table = format!("shop_{}", model.table);
        }
        Ok(())
    });
    projections_extractor_go_orm::run(|options| defaults(options).after(STAGE_MODELS, [prefix]))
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

The [`go-orm` README](../go-orm/README.md) describes the core (the reader, the
models and the ORMs' naming), the stages, and the example its extension
conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-go-orm-schema
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte.

`tests/fixtures/forge/v1` and `v2` are a synthetic forge's xorm models, in the
shape of Gitea's (`GonicMapper`, an embedded `db.Base`, `TableName()`, composite
`UNIQUE(name)` keys), before and after a change that adds runner groups;
`tests/fixtures/shop` is a GORM shop (`gorm.Model`, belongs-to, has-one,
has-many, many-to-many, named composite indexes, an unresolved model).
`tests/schema.rs` checks both, and variants of them in scratch copies: struct
fields stored as one column, a forge migration whose snapshots `Sync` adds no
tables, a `RegisterModel` call passing a slice, `exclude`, and an application
function of its own named `Sync` that registers nothing beside an xorm engine's
`Sync` that does. It writes the forge's extractions as the `database` renderer's
`go-orm-forge` scenario (`PROJECTIONS_UPDATE_GOLDEN=1` rewrites them). The
`go-orm` library's unit tests cover the lexer, the reader, the tag readers and
the naming rules.
