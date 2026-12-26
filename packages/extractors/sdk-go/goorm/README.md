---
description: "The core of go-orm-schema, public so a team composes its own naming conventions on top"
---

# goorm

`github.com/githubnext/projections/packages/extractors/sdk-go/goorm` is the core
of the [`go-orm-schema`](../../go-orm-schema/README.md) built-in, public so a
team can encode its own schema conventions on top of it rather than fork it. The
built-in is this package's default composition, run as an extractor:

```go
goorm.Run(goorm.Default)
```

An extension is the same line with stages of its own:

```go
goorm.Run(func(options goorm.Options) goorm.Pipeline {
	return goorm.Default(options).After(goorm.StageModels, myConvention())
})
```

It reads Go source itself, without loading or building the application, and uses
only Go's standard library and the [extractor SDK](../README.md), at the release
of the Projections that runs it:

```sh
go get github.com/githubnext/projections/packages/extractors/sdk-go@latest
```

## The core

- `Read(path, source)` reads a Go file into a `File`: its package directory,
  imports, `Struct`s and their `Field`s, `TableName()` methods and whether it
  configures GORM's naming with `schema.NamingStrategy{SingularTable: true}`
  (`SingularTables`). Its `Registration`s, `UnnamedRegistries` and `MapperCall`s
  are left empty: the `files` stage fills them in each of `Database.Sources`
  with the calls it proves, across the sources it reads, are made on the ORM:
  `Sync`, `Sync2`, `AutoMigrate` and the mapper setters on a value of xorm's or
  GORM's types (or one obtained from one), and `RegisterModel` as a function of
  a package that imports xorm. So pass `Database.Sources`, not `Read`'s results
  alone, to `ResolveModels`. `Declares(files)` says which registrations declare
  models. A stage after `files` can add the registrations a house wrapper makes
  to `Database.Sources`.
- `TagValue(tag, key)` reads a struct tag's key as Go's `reflect.StructTag.Get`
  does, `TagORM(tag)` the ORM it is written for, and `TagSpec(tag, orm)` the
  `Spec` it declares.
- `ResolveModels(files, modules)` resolves the registered models through each
  file's imports and the `Module`s `go.mod` files declare, into `Models`: each
  `Model` (its `Key`, `ORM`, `Table`, whether a `TableName()` `Named` it, the
  name it was `Given`, `Column`s, `Index`es and `Association`s) and the
  references not resolved (`Unresolved`).
- `Extraction(models, infer)` draws the tables with the SDK's
  [`database`](../extractor/database) emitter, with the foreign keys
  associations declare and, when `infer`, those a `<table>_id` column's name
  implies. A column names a table by its current name or the name it was given,
  so a table a stage renamed keeps its inferred foreign keys.
- The ORMs' naming is at hand for a naming strategy of your own: `GormName`
  (GORM's `toDBName`), `Plural` (its pluralizer) and xorm's `Mapper`s
  (`MapperNamed`, `Mapper.Map`).

`Extract(request, compose)` does what the built-in does with a request (reads
its inputs into `Options`, then runs `compose(options)`), and `Run(compose)`
runs it as an extractor process.

## Stages

A `Stage` is a named step over the `Database` stages share: the `Request`, the
Go `Sources` read and the `Registering` ones, the `Modules`, the `Models` and
what was `Unresolved`, and the `Entities`, `Relationships` and `Metadata` drawn.
`Default(options)` is, in order:

| Stage                       | Factory                 | What it does                                                                                        |
| --------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| `go-orm-schema/files`       | `Files(paths, exclude)` | Reads the Go sources (every application source, or those `paths` names, but `exclude`) and modules. |
| `go-orm-schema/models`      | `ModelsStage()`         | Resolves the registered models into tables, named by their `TableName()` or their ORM's naming.     |
| `go-orm-schema/conventions` | `Conventions(naming)`   | Applies the definition's table naming rule (`Options.Naming`, from `inputs.conventions`), if any.   |
| `go-orm-schema/entities`    | `Entities(infer)`       | Draws each table, its columns, keys and indexes, and the foreign keys between them.                 |

`ReadOptions(inputs)` reads a definition's inputs into `Options`, failing as the
built-in does on an invalid one, and each factory takes its part, so a stage
made by hand rejects what the inputs reject. Compose with `Before`, `After`,
`Replace` and `Without`, by stage name. A composition that names a stage it
doesn't have, or has two stages with one name, fails before any stage runs.

The `naming.tables` convention is a `Rule` (`DeclaredRule`, a prefix, a suffix
and a `Case`; `ReadConventions(inputs)` reads the definition's), and
`NamingTables(rule)` and `TablePrefix(prefix, suffix, case)` are the stages it
stands for (`go-orm-schema/conventions.naming.tables`). A `Rule` of your own,
with `Check` and `Apply` (given the Go type's name and the ORM's), names tables
as the convention does: a naming function of your own, in Go. Conventions take
no CEL hooks: a definition that gives one (`naming.tables.name`) fails to load,
saying to use a stage instead.

## Extending

For a naming strategy a convention can't say (one that reads another file, or
depends on more than the type's name), write a stage of your own after `models`
that renames the tables the ORM named (`Model.Named` says which a `TableName()`
named). This is GORM's `NamingStrategy{TablePrefix: "shop_"}` as code:

```go
package main

import "github.com/githubnext/projections/packages/extractors/sdk-go/goorm"

// tablePrefix renames every table the ORM named.
func tablePrefix() goorm.Stage {
	return goorm.Stage{Name: "table-prefix", Run: func(database *goorm.Database) error {
		for i := range database.Models {
			if !database.Models[i].Named {
				database.Models[i].Table = "shop_" + database.Models[i].Table
			}
		}
		return nil
	}}
}

func main() {
	goorm.Run(func(options goorm.Options) goorm.Pipeline {
		return goorm.Default(options).After(goorm.StageModels, tablePrefix())
	})
}
```

Run it as a custom extractor:

```json
{
  "id": "database",
  "extractor": {
    "command": ["go", "run", "./tools/database"],
    "sources": ["tools/database"]
  },
  "renderer": "database"
}
```

It draws what the built-in draws, with the tables renamed and their foreign
keys, declared or inferred, following them. `extend_test.go` is the extension
conformance test: it runs this stage on top of the default composition and
checks that it changes only the names, and that the `naming` convention gives
the extraction of the stage it stands for.

## Tests

```sh
go test ./goorm/
```

`output_test.go` pins the extraction (or failure) and the diagnostics of each
fixture and input against the goldens in
[`go-orm-schema/tests/fixtures/goldens`](../../go-orm-schema/tests/fixtures/goldens),
item for item in the Engine's order. `schema_test.go` checks the forge's xorm
models and the shop's GORM models, and variants of them, and that the forge's
extractions are the `database` renderer's `go-orm-forge` scenario.
`factories_test.go` checks that the stages made by hand reject what the inputs
reject, and the package's own tests cover the lexer, the reader, the tag readers
and the naming rules.
