# Go ORM schema

This extractor reads the data model of a Go application that uses
[xorm](https://xorm.io) or [GORM](https://gorm.io) straight from its source: the
models the code registers, their tables and columns, primary keys, indexes and
unique keys from the struct tags, GORM's association foreign keys, and the
`<table>_id` columns that point at another table. Compared across a pull
request, it shows what a change does to the database: which tables, columns,
keys and indexes are added or removed, and which types, defaults or keys
changed.

<!-- generated: facts -->

- ID: `go-orm-schema`
- Extraction schema: [`database/v0`](../../reference/schemas/database.md)
- Drawn by default with: [`database`](../renderers/database.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `**/*.go`

<!-- end generated: facts -->

## When to use it

Use it in a Go service or application whose database schema lives in xorm or
GORM struct tags, such as a forge, a CMS or an internal API, to review schema
changes as an entity-relationship diagram instead of reading struct tags across
dozens of files.

It reads the source without building it or loading its packages, so it needs no
build and no database, and reads any commit in your history. Its reader is a Go
program it runs with the machine's Go (1.24 or newer, on `PATH`, outside the
repository), isolated from your Go settings. It reads your Go source as text and
uses only Go's standard library, so it runs none of your code, downloads nothing
and needs no `--trust`: it works on pull requests from forks. A revision without
Go source, or without the `paths` you name, is empty without running Go.

It reflects what the registered models declare, not a live database: it won't
connect, run migrations or detect drift. For other ecosystems, see
[`prisma-schema`](prisma-schema.md), [`ecto-schema`](ecto-schema.md),
[`rails-schema`](rails-schema.md), [`django-schema`](django-schema.md),
[`jpa-schema`](jpa-schema.md) and [`efcore-schema`](efcore-schema.md).

## What it reads

By default it reads every `.go` file except tests, `vendor/`, `testdata/` and
`node_modules/`; `paths` narrows it to directories or files, and `exclude`
leaves directories or files out. A model is a struct the code registers:

- xorm's `RegisterModel(new(T))` (or a wrapper of that name, as Gitea's
  `db.RegisterModel`), `Sync(…)` and `Sync2(…)`.
- GORM's `AutoMigrate(&T{}, …)`.

When any file it reads calls `RegisterModel`, that list is the application's
xorm models, and the code syncs the list as a whole (`x.Sync(tables...)`). An
xorm `Sync` or `Sync2` call that names a type directly is then a schema change,
as a migration syncing its snapshot of a table at that step, and adds no table.
That holds even when the call passes its models in a way it can't read
(`RegisterModel(models...)`), which `metadata.unresolved` reports; declaring a
`RegisterModel` function isn't calling it. Without a `RegisterModel` call, each
of those calls registers its models. GORM's `AutoMigrate` always does, since no
such list covers it. Code that syncs migration snapshots that these rules keep
(a GORM application whose migrations call `AutoMigrate`, say) leaves its
migrations out with `exclude`.

Each argument is `new(T)`, `&T{}` or `T{}`, with `T` in the same package or in
one the file imports (`new(repo_model.Repository)`); a literal's own fields
aren't models. An import resolves through the `go.mod` of the module whose path
it starts with, wherever that module sits in the repository, else to the
directory whose path the import path ends with. Whether a model is xorm's or
GORM's comes from its struct tags, else from the call that registers it.

From each model it reads:

- **The table**: what a `TableName()` method returns, when it returns a string
  literal, in whichever of its package's files; otherwise the ORM's naming. For
  xorm that is the mapper the code configures (`SetMapper` for tables and
  columns, `SetTableMapper` and `SetColumnMapper` for one each, a later call
  winning; `names.GonicMapper{}` gives `owner_id` for `OwnerID`), or xorm's
  default `SnakeMapper` (`owner_i_d`). For GORM it is snake case with its common
  initialisms, pluralized (`OrderLine` is `order_lines`), or singular when
  `SingularTable: true` is set.
- **Columns**: each exported field, named the same way unless its tag names it
  (xorm `'name'`, GORM `column:name`). Its Go type as written is `data.type`; a
  SQL type the tag names (xorm `VARCHAR(255)`, GORM `type:varchar(64)`) is
  `data.databaseType`. `NOT NULL` / `NULL`, `DEFAULT`, `autoincr` /
  `autoIncrement`, and the columns the ORM fills itself (xorm `created`,
  `updated`, `deleted`, `version`; GORM `autoCreateTime`, `autoUpdateTime`) are
  recorded too. A field tagged `-` isn't a column.
- **Embedded structs**: xorm `extends`, GORM's anonymous and `embedded` fields
  (with `embeddedPrefix`), and `gorm.Model` (`id`, `created_at`, `updated_at`,
  `deleted_at`) add their fields to the table. Any other struct field is one
  column, as the ORM stores it: in xorm an embedded struct without `extends`
  (such as one tagged `xorm:"'config' JSON"`, stored encoded) is a column named
  by its tag or its type, and in GORM a field whose tag gives it a type
  (`type:json`) or a serializer (`serializer:json`) is a column, never an
  association.
- **Keys and indexes**: `pk` / `primaryKey`, or a column named `id` when no
  field is tagged as a key; xorm `INDEX`, `UNIQUE`, `INDEX(name)` and
  `UNIQUE(name)`, GORM `index`, `uniqueIndex`, `unique`, `index:name` and
  `index:name,unique`. Columns that share an index's name are one composite
  index.
- **Foreign keys**: GORM associations declare theirs. A `Customer Customer`
  field is a belongs-to through `CustomerID`, a `[]Order` a has-many through
  `Order.CustomerID`, a `Profile Profile` without a `ProfileID` a has-one, each
  following `foreignKey:` and `references:` (a composite key's comma-separated
  fields pair by position, as a composite primary key's do), and
  `many2many:product_tags` is a many-to-many link between the two tables. xorm
  declares none, so a column named `<table>_id` (or GORM's plural of it) is
  linked to that table's key, marked `data.inferred` with `derived` confidence.
  Set `inferForeignKeys` to `false` to draw only declared ones.

Each table is a `table` entity (with its `struct`, `package`, `orm` and whether
`TableName()` named it), each column a `column` entity, and each key, index and
foreign key a `constraint` entity, in the shapes the other schema built-ins
write.

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `conventions` | How the ORM names the tables it derives, such as a prefix (naming.tables). |
| `exclude` | Directories or files of Go source not to read, such as migrations that sync snapshots of tables the models already declare. |
| `inferForeignKeys` | Set false to draw only the foreign keys GORM associations declare, without those inferred from <table>_id column names; default true. |
| `paths` | Directories or files of Go source to read models from; otherwise every .go file but tests, vendor and testdata. |

<!-- end generated: inputs -->

## Extending it with your conventions

When your code configures a naming strategy the reader doesn't run, such as a
GORM `TablePrefix` or a naming function of your own, state it in
`inputs.conventions`, with no code:

```json
{ "conventions": { "naming": { "tables": { "prefix": "shop_" } } } }
```

A rule is a `prefix`, `suffix` and `case`. It renames the tables the ORM named,
never one a `TableName()` names, and foreign keys follow. See
[Conventions](../../../packages/extractors/go-orm-schema/README.md#conventions)
and [the contract](../../contracts/conventions.md).

For what a rule can't say, the built-in is composable: it is composed from the
Go SDK's public [`goorm`](../../../packages/extractors/sdk-go/goorm/README.md)
package, so a stage of your own renames the tables the ORM named after the
library reads the models. You write this in a small Go program, run as a custom
extractor, without forking the built-in; it keeps every column, key and foreign
key the built-in draws, following the renamed tables. See
[Extending](../../../packages/extractors/go-orm-schema/README.md#extending).

## What a comparison shows

The [`database`](../renderers/database.md) renderer draws each table as a card
with its columns, keys and indexes, and each foreign key as a link from the
dependent column to the referenced one.

- **Tables** that were added, removed or modified, and the **columns** added or
  removed inside them.
- **Column changes**: a Go type, a SQL type, a default or nullability.
- **Keys, indexes and foreign keys** that were added, removed or modified, such
  as a unique key gaining a column.

The summary bar counts tables, columns, constraints and foreign keys with their
deltas. Renaming a struct field or a table changes its ID, so it appears as a
removal and an addition unless you map the old ID in the definition's
`correspondence`.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "go-orm-schema",
  "id": "go-orm-schema",
  "renderer": "database",
  "title": "Go ORM schema"
}
```

<!-- end generated: definition -->

## Limitations

- It reflects the registered models, not the database: a database type is known
  only where a tag names one, and tables or columns no model declares don't
  appear.
- Models registered from a slice, a variable or a helper in another module
  aren't found; a call naming a model no Go file read declares is listed in
  `metadata.unresolved`.
- A `TableName()` method is read only when it returns a string literal; table
  prefixes and custom naming strategies aren't applied, unless you apply them
  (see [Extending](#extending-it-with-your-conventions)). GORM's pluralizer is
  followed for its common rules.
- Inferred foreign keys follow names only: `owner_id` pointing at `user` isn't
  linked, and a `<table>_id` column that isn't a foreign key is.
- ent's schema DSL isn't read yet.

## Related

- [`database`](../renderers/database.md): the renderer that draws the diagram.
- [`go-dependencies`](go-dependencies.md) and
  [`go-public-api`](go-public-api.md): the same Go module's dependencies and
  public API.
- [`prisma-schema`](prisma-schema.md), [`ecto-schema`](ecto-schema.md),
  [`rails-schema`](rails-schema.md), [`django-schema`](django-schema.md),
  [`jpa-schema`](jpa-schema.md) and [`efcore-schema`](efcore-schema.md): the
  same schema model for other frameworks.

## How it works

See the [package README](../../../packages/extractors/go-orm-schema/README.md)
for the reading rules and the extraction model.

## Build your own

Consider a custom extractor when the struct tags aren't the view you need: the
live database (query `information_schema` with `--trust`), the schema the ORM
itself builds (run its table creation against an in-memory SQLite from a small
program, with `--trust` and a build per revision), or naming conventions your
code applies (`owner_id` meaning a user).

**With the CLI**, keep the `database` renderer:

```sh
projections init <id> --language node --renderer database
```

[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the
[`database/v0` schema](../../reference/schemas/database.md) documents the fields
the `database` renderer expects.
