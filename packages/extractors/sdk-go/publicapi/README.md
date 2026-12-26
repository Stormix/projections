---
description: "The core of go-public-api, public so a team composes its own conventions on top"
---

# publicapi

`github.com/githubnext/projections/packages/extractors/sdk-go/publicapi` is the
core of the [`go-public-api`](../../go-public-api/README.md) built-in, public so
a team can encode its own conventions on top of it rather than fork it. The
built-in is this package's default composition, run as an extractor:

```go
publicapi.Run(publicapi.Default)
```

An extension is the same line with stages of its own:

```go
publicapi.Run(func(options publicapi.Options) publicapi.Pipeline {
	return publicapi.Default(options).After(publicapi.StageFields, myConvention())
})
```

It uses only Go's standard library and the [extractor SDK](../README.md), at the
release of the Projections that runs it:

```sh
go get github.com/githubnext/projections/packages/extractors/sdk-go@latest
```

## The core

`Analyze(dir, patterns, visitors...)` loads and type-checks the module with its
own `go` command ([`goprogram`](../goprogram)) and returns an `Analysis`, whose
`Program` holds the matched packages' types. Visitors see each package's syntax
as it loads, for facts of an extension's own.

`Build(analysis, root, options, stages)` runs a pipeline and returns the
extraction; `Extract(request, compose, visitors...)` does what the built-in does
with a request (an absent API for a revision without the module or the patterns'
directories, else `Analyze` and `Build`), and `Run(compose, visitors...)` runs
it as an extractor process.

The contract helpers write a declaration as the built-in does, so an extension's
own declarations compare the same way: `Contract(declaration, term, facts)`,
`TypeRef(text)`, `TypeText(type, qualifier)` (the predeclared `any` written as
the empty interface it stands for), `Qualifier(pkg)` and `Unnamed(signature)`.

## Stages

A `Stage` is a named step that adds declarations to the `API` they share (`Add`,
`Declaration`, `Declarations`, `Packages`, `Remove`, `Evidence`, and `Metadata`
for the extraction's). `Default(options)` is, in order:

| Stage                        | What it adds                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `go-public-api/packages`     | Each package the API covers: `Packages(Importable)`, the matched packages other modules can import.                           |
| `go-public-api/declarations` | Each exported package-level constant, variable, function and type of those packages, with its contract facts.                 |
| `go-public-api/methods`      | Each exported method of their named types: an interface's methods, or the type's pointer method set with the receiver needed. |
| `go-public-api/fields`       | Each exported field a selector reaches on their structs, promoted ones included.                                              |

Compose with `Before`, `After`, `Replace` and `Without`, by stage name. A
composition that names a stage it doesn't have, or a stage that fails or panics,
fails with an error naming it.

A `Declaration` has its `ID`, `Kind`, `Label`, `Signature`, `Contract`, the
`Package` and `Object` it declares, its `Parent`'s ID (its package, or its type
for a method or field) and its `Position`. `Data` holds what an extension shows
beside the signature and contract. Each becomes an entity, with a `contains`
relationship from its parent. `Remove(id)` removes a declaration and everything
in it.

- **IDs.** `go:` and the import path for a package (`go:example.com/ledger`),
  the package's ID, a dot and the name for its declarations
  (`go:example.com/ledger.Ledger`), and the type's ID, a dot and the name for a
  method or field (`go:example.com/ledger.Ledger.Len`). A declaration an
  extension adds uses an ID prefix of its own, never `go:`, so it can't collide
  with the built-in's. `Add` refuses a second declaration with an ID, or one
  whose parent isn't there.
- **Order.** Change which packages the API covers by replacing `packages`, and
  add data to declarations after the stage that adds them. The extraction is
  sorted by ID, so stages agree without coordinating. An `Analysis` serves one
  `Build`.

## Extending

A team's conventions are stages of its own. This one covers only its published
packages, leaving out its test helpers, and marks each declaration of a package
under `exp/` as experimental:

```go
package main

import (
	"go/types"
	"slices"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/publicapi"
)

// published are the packages the team publishes: importable ones, but its test helpers.
func published(pkg *types.Package) bool {
	return publicapi.Importable(pkg) && !strings.HasSuffix(pkg.Name(), "test")
}

// stability marks each declaration of a package under exp/ as experimental.
func stability() publicapi.Stage {
	return publicapi.Stage{Name: "stability", Run: func(api *publicapi.API) error {
		for _, d := range api.Declarations() {
			if slices.Contains(strings.Split(d.Package.Path(), "/"), "exp") {
				if d.Data == nil {
					d.Data = map[string]any{}
				}
				d.Data["stability"] = "experimental"
			}
		}
		return nil
	}}
}

func main() {
	publicapi.Run(func(options publicapi.Options) publicapi.Pipeline {
		return publicapi.Default(options).
			Replace(publicapi.StagePackages, publicapi.Packages(published)).
			After(publicapi.StageFields, stability())
	})
}
```

[`extend_test.go`](extend_test.go) is the built-in's own extension conformance
test: it composes this convention on top of the default over a small module in
`testdata` and checks that every declaration the built-in draws in the packages
the convention keeps is there, unchanged.
