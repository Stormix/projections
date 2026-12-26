---
description: "The core of go-request-flows, public so a team composes its own conventions on top"
---

# requestflows

`github.com/githubnext/projections/packages/extractors/sdk-go/requestflows` is
the core of the [`go-request-flows`](../../go-request-flows/README.md) built-in,
public so a team can encode its own conventions on top of it rather than fork
it. The built-in is this package's default composition, run as an extractor:

```go
requestflows.Run(requestflows.Default)
```

An extension is the same line with stages of its own:

```go
requestflows.Run(func(options requestflows.Options) requestflows.Pipeline {
	return requestflows.Default(options).Before(requestflows.StageReach, myConvention())
})
```

It uses only Go's standard library and the [extractor SDK](../README.md), at the
release of the Projections that runs it:

```sh
go get github.com/githubnext/projections/packages/extractors/sdk-go@latest
```

## The core

`Analyze(dir, patterns, visitors...)` loads and type-checks the module with its
own `go` command ([`goprogram`](../goprogram)) and returns an `Analysis`:

- `Functions`, `Callees(fn)` (static calls, interface calls resolved to the
  module's types, and calls through struct fields, package variables,
  parameters, function-typed locals and constructors' results; a function-typed
  field, variable or parameter handed on to another call or a struct literal,
  `OnDone(s.audit)`, reaches every function stored in it), `Position(fn)`,
  `Sinks(fn)` and `Reaches(fn)`, the databases, caches, queues and services a
  function uses directly and through any chain of calls.
- `Function(name)`, `Type(name)` and `Field(type, field)` find what a convention
  names, relative to the module (`internal/flags.(*Flags).Enabled`,
  `internal/rpc.Request`), with an error that says how to name it.
- `Facts()`, the convention facts that teams encode conventions in, gathered in
  the same pass over the syntax:
  - `Tests`: each constant a `switch` case or an `==` test compares an
    expression against (`switch name { case a, b: }`, `return x == a || x == b`,
    `switch { case req.Method == a: }`), with what the guarded code calls. The
    tested expression is a structural `Expression` (the variable it starts from,
    the fields it selects, its type), so a convention matches the `Method` field
    itself, not how it is spelled.
  - `Members`: the constant keys of map, slice and array literals, and the table
    that holds them.
  - `Assignments`: struct fields given a constant or a function.
  - `Guards`: branches that run when a module predicate holds
    (`if isMutation(req.Method) { … }`), with the predicate's argument
    structurally and the guarded calls.
  - `Goroutines`: the functions the module starts concurrently (`go` statements,
    errgroup's `Go`, sync.WaitGroup's `Go`).
  - `Branches`: each `if` body and `switch` case, with the conditions it runs
    under read structurally (comparisons with constants, of a value, an element
    at a constant index such as `path[0]`, or a length such as `len(path)`,
    joined by `||`; anything else is an opaque term with the functions it
    calls), the branch it is inside (`Chain`), the other cases of its switch,
    the earlier branches that return before it (`Unless`), and what it calls.
  - `Calls`: each call of a module function, with the innermost branch it is in,
    the returning branches before it, and its arguments that are a variable or a
    slice of one from a constant index (`path[2:]`), mapped to the callee's
    parameters.
  - `Records`: each struct literal in a table
    (`[]Route{{Method: "GET", Path: "/stores/{store}"}}`), with the constant or
    function each field is given.

Visitors given to `Analyze` see each package's syntax too, for facts of an
extension's own.

## Stages

A `Stage` is a named step that draws part of the extraction into the `Context`:
its `Graph`, its entry points (`Entries`, `AddEntry`) and its metadata.
`Default(options)` is, in order:

| Stage                           | What it does                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `go-request-flows/flag-checks`  | Marks the functions `inputs.flagChecks` names as flag checks (sugar over `Analysis.MarkFlagCheck`).             |
| `go-request-flows/flags`        | Follows flag keys through the module's own wrappers.                                                            |
| `go-request-flows/routes`       | Adds each route as an entry point.                                                                              |
| `go-request-flows/reach`        | Draws each entry point, the functions it reaches (one with a single caller in its package folded in) and calls. |
| `go-request-flows/capabilities` | Draws what each drawn function reads, writes and calls, and the flags it checks.                                |
| `go-request-flows/route-groups` | Groups routes that share their leading path segments, a route alone under its prefix in a group of its own.     |
| `go-request-flows/detail`       | Draws each package as one component when `inputs.detail` is `packages`.                                         |

`Context.Component` adds `data.implementationDigest` to each declared function
it draws, including handlers and middleware. It's the lowercase hexadecimal
SHA-256 of the function body printed without comments or source positions. It
excludes the signature and stays comparable even when a stage marks line counts
volatile.

Compose with `Before`, `After`, `Replace` and `Without`, by stage name. A
composition that names a stage it doesn't have, or a stage that fails or panics,
fails with an error naming it.

Conventions most teams have are a stage each:

- `Dispatch(ns, subject)` adds an entry point for each constant a dispatcher
  compares a subject against: `ByField("internal/rpc.Request", "Method")` for a
  field, or `Matching(rule)` for a rule of your own. Its stage is named
  `<ns>/dispatch`.
- `Background(ns)` adds an entry point for each goroutine the module starts. Its
  stage is named `<ns>/background`.
- `BoundaryReach(classify)` (opt-in, after `reach`) draws, for each entry point,
  a `reaches` relationship to each kind of boundary it reaches through any chain
  of calls: a `Boundary` (a system, and whether it writes) your `Classify`
  function names for a call, or a sink the core recognizes. The path that
  explains it is data declared volatile, so only the kinds an entry point
  reaches are changes; a comparison then shows "tool `publish` reaches
  `GitHub write`" as an added relationship.

  Its output is stable API that views read:

  | Item         | ID                                   | Kind       | Data                                           |
  | ------------ | ------------------------------------ | ---------- | ---------------------------------------------- |
  | Boundary     | `boundary:<system slug>:call\|write` | `boundary` | `system`, `write`, `category`, optional `icon` |
  | Relationship | `reaches:<entry>->boundary:…`        | `reaches`  | `via` and `path`, both volatile                |

  `data.category` is `http` for a `web-service`, the sink kind for `database`,
  `cache` and `storage`, and `service` otherwise, including `cloud-service`. A
  classifier can set `Boundary.Category` (default `service`) and `Boundary.Icon`
  (omitted when empty). Neither changes the boundary ID.

  A `reaches` goes from any entry point, whatever its namespace, to a boundary;
  a read is a `call`. Read whether it writes from `data.write`. The built-in
  alone (`Default`) draws none: its `metadata.reaches` lists, for each route,
  the systems it reaches.

- `BoundaryReachFor(classifyFor)` is `BoundaryReach` with a `Classify` for each
  entry point, for calls that depend on what the entry point is.
  `Facts.ForMethod("GET").Classify(classify)` is the usual one for a route of
  one method: it skips the calls its handler makes only for other methods (in an
  `if r.Method == …` branch or a `switch r.Method` case for others, or after a
  branch for `GET` that returns).

Hand-written path dispatch, a handler that splits the request path into segments
and tests them, has a utility of its own:
`Analysis.PathRoutes(PathDispatch{Func, Variable, Prefix})` reads its routes
from `Branches` and `Calls`. A branch that matches segments and hands none on is
a route (`/shop/stores/{}`), and one that passes the segments or a slice of them
(`h.orders(w, r, path[2:])`) teaches the function it calls the segments matched
so far. `PathRoute.Runs` is what a route runs, narrowed by a method scope's
`Runs` for one method's entry point.

## Writing a stage

A stage reads the analysis and draws with typed data:

```go
type capability struct {
	Predicate string `json:"predicate"`
}

const tools requestflows.Namespace = "tool"

func capabilities() requestflows.Stage {
	return requestflows.Stage{Name: "tool capabilities", Run: func(cx *requestflows.Context) error {
		readOnly, err := cx.Function("internal/tools.ReadOnly")
		if err != nil {
			return err
		}
		store := requestflows.Node[requestflows.NoData]{ID: requestflows.Namespace("service").ID("store"), Kind: "service", Label: "Store"}
		if err := requestflows.Draw(cx.Graph, store); err != nil {
			return err
		}
		for _, test := range cx.Facts().TestsIn(readOnly) {
			for _, value := range test.Values {
				tool, err := cx.AddEntry(tools, value.Text, value.Text, nil)
				if err != nil {
					return err
				}
				edge := requestflows.Edge[capability]{Kind: "reads", From: tool.ID, To: store.ID, Data: capability{"ReadOnly"}}
				if err := requestflows.Connect(cx.Graph, edge); err != nil {
					return err
				}
			}
		}
		return nil
	}}
}
```

- **IDs.** Every item a stage draws has an ID `<namespace>:<key>`
  (`Namespace.ID`): `Draw` and `AddEntry` refuse any other. An entry point's ID
  is `<namespace>:<key>`, keyed by what the convention names (a tool's name, not
  the constant that spells it), so it stays stable when code moves. A
  `Namespace` is lowercase words joined by hyphens, never one of the built-in's
  own prefixes (`Reserved`: `route`, `routes`, `func`, `package`, `sink`,
  `flag`, `boundary`), so an extension's items never collide with the
  built-in's.
- **Data.** `Node[T]` and `Edge[T]` carry typed data, a struct (or a map, as an
  escape hatch) encoded as `encoding/json` encodes it. `Graph.Entity` and
  `Graph.Relate` take data as a map.
- **Order.** Add entry points before `reach`, which draws them, and mark flag
  checks before `flags`; either fails, saying so, after it. An `Analysis` serves
  one `Build`.
- **Determinism.** The first item drawn with an ID is kept, and the extraction
  is sorted by ID, so stages agree without coordinating. Range over the facts
  (which are in load order) or sorted keys, never over a map.

## Testing a stage

[`flowstest`](flowstest) runs the built-in and your composition over a small
synthetic module and fails the test unless the composition keeps every item the
built-in draws, is deterministic and is well formed; it returns the extraction
for your own assertions.

```go
func TestTools(t *testing.T) {
	c := flowstest.Compose(t, "testdata/service", requestflows.Options{}, compose)
	if !c.Has("reads:tool:search->service:store") {
		t.Error(c.Added())
	}
}
```

[`extend_test.go`](extend_test.go) is the built-in's own extension conformance
test, and the examples in [`example_test.go`](example_test.go) run as tests.
