---
description: "A Go module's HTTP routes and what each reaches (go-request-flows)"
---

# Go request flows — `go-request-flows`

Each HTTP route a Go module registers, and what its handler and middleware
reach: the module's own functions, package by package, down to the databases,
caches, queues and outside services where the flow leaves the module. Read with
`go/types` by the Go SDK's public
[`requestflows`](../sdk-go/requestflows/README.md) package (Go standard library
only) and the project's own Go toolchain; the application never runs. Drawn with
the [architecture](../../renderers/graph/README.md) presentation.

The built-in is composable: it is composed from the Go SDK's `requestflows`
components, `requestflows.Main(requestflows.Default)`
([`cmd/go-request-flows`](../sdk-go/cmd/go-request-flows/main.go)), and this
crate only starts that program with the project's Go. A team assembles those
components with its own conventions in a small typed program, without forking
the built-in (see [Extending](#extending)).

```json
{
  "extractor": "go-request-flows",
  "renderer": "architecture",
  "inputs": { "module": "services/api" },
  "execution": {
    "timeoutMs": 600000,
    "environment": ["HOME", "GOCACHE", "GOMODCACHE"]
  }
}
```

Inputs `module`, `patterns`, `goPath` and `goHelperPath`, the requirements (Go
1.24 or newer, `--trust`) and cache handling are those of
[Go support](../go-support/README.md); `module` and `patterns` behave as in
[Go public API](../go-public-api/README.md). `detail` is `functions` (the
default) or `packages`, never chosen by size: a package graph merges every call
between two packages into one relationship, so the changes a pull request makes
inside a large module would vanish from its comparison, and the `architecture`
renderer collapses unchanged boundaries in a large comparison instead.
`flagChecks` names the module's own flag checks (see Flags below).

## What it extracts

Direct relationships only, never paths: a change to one function's calls is one
changed relationship, however many routes reach that function.

- **Routes** (`route`, `route:<METHOD> <path>`): every registration through
  `net/http` (`Handle`, `HandleFunc`, Go 1.22 `"GET /items/{id}"` patterns, the
  default and custom `ServeMux`), chi, gorilla/mux, gin, echo and fiber, with
  the prefixes of groups, sub-routers, mounts and `http.StripPrefix` applied,
  and `data.method`, `data.path`, `data.framework`, `data.handler` and
  `data.middleware` (statically visible, in order). A method-less registration
  is `ANY`. Routes sharing their leading path segments (`/api/v1/items`) are
  grouped in a `module` boundary (`routes:<prefix>`), a route alone under its
  prefix too, so the group is the same whether it has one route or several.
- **Functions** (`handler`, `middleware`, `function`, `func:<full name>`): the
  route handlers and middleware, and every function they reach that is called
  from another package or from more than one function, inside a `package`
  boundary. A function with exactly one caller, in its own package, is folded
  into that caller: a private chain is one component, unless the caller would
  fold in more than `maxFoldedCallees` (8), a dispatcher whose callees stay
  drawn. Each drawn function lists what it folds in, sorted, in `data.folds`, so
  adding or removing a private helper modifies its owner. Whether a function is
  drawn never depends on what it reaches. `data.implementationDigest` tracks the
  drawn function's own body, not its signature or the bodies of folded helpers.
  Changing a literal can modify the function even if its calls stay the same.
  Comments and layout don't count.
- **Sinks** (`database`, `cache`, `search`, `storage`, `queue`, `web-service`
  for an HTTP API, `service` for a gRPC one, `cloud-service`, `mail`): where
  flows leave the module, named by what they reach (`PostgreSQL`, `Redis`,
  `api.payments.example`, `AWS S3`) with `data.clients` (`database/sql`, `GORM`,
  `go-redis`). A generic SQL client names the database the module's drivers name
  when they name one.
- **Flags** (`flag`, `flag:<key>`): the feature flags code checks through
  LaunchDarkly, OpenFeature, Unleash, GrowthBook, Split, ConfigCat, Flagsmith or
  PostHog, with `data.provider`, named by a constant key, also one passed
  through the module's own wrapper; and through the module's own checks that
  `inputs.flagChecks` names (sugar over the `FlagChecks` stage), each with its
  first string parameter as the key and itself as the provider.
- **Relationships**: `calls` (route to handler or middleware, with `data.role`,
  and function to function); `reads` and `writes` from a function to a storage
  sink, by the client method it calls (`QueryContext` reads, `ExecContext`
  writes), and `calls` to an outside service, each with `data.sink`, the sink's
  kind; and `gated-by` from a function to a flag.
- **Reachability** is derived, not drawn: `metadata.reaches` lists, for each
  route, the sinks its handler and middleware reach, so it moves with the
  relationships rather than being a change of its own.

Route discovery follows router values through variables, struct fields,
parameters, results and module interface methods (a flow-insensitive points-to
analysis), so routes registered in `func routes(r chi.Router)` get the prefix of
every router passed there. Flows follow static calls, function values the code
refers to, closures, and interface calls resolved to every module type that
implements the interface (class hierarchy analysis) among the packages the
`main` packages serving the routes import, so a fake or a tool's implementation
the server never links isn't one (`scope.go`, which also skips packages named
`*test` as test support and never names a loopback host as a service). Handlers
kept for later are holders: a field of a module struct, a module package
variable or a module function's parameter of a handler or function type, and a
module function's `http.Handler` result. Every value the module stores or
returns there is recorded, in whatever package, and resolved once every package
is visited, so a route registered with `routes.Hosted`, a middleware applied
with `routes.Authenticate(inner)` and a call to `g.Reports.ServeHTTP(w, r)` or
`g.Audit(ctx, event)` reach what the module stores there (`held.go`). The
analysis visits each package as it is type-checked and keeps only a summary of
it, so memory stays bounded on large modules. `metadata.limitations` lists what
it can't see.

## Extending

A convention the built-in can't know, such as "a tool's capability is the
predicate whose case list names its constant", is a stage of your own composed
on top of the built-in. The extension is a custom extractor: a small Go program
that runs `requestflows.Main` with the default composition and your stages. It
writes the built-in's items unchanged, under the same IDs, plus its own items in
a namespace of their own.

The usual shape adds entry points before `reach`, which draws them, and boundary
reach after it, so a comparison shows each entry point that newly reaches a kind
of boundary (`tool:publish` reaches `Storage write`):

```go
package main

import (
	"go/types"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"
)

const tools requestflows.Namespace = "tool"

// classify names the service's own systems: a call into its storage package crosses into Storage, and writes when
// its name says so.
func classify(_, callee *types.Func) (requestflows.Verdict, requestflows.Boundary) {
	if strings.HasSuffix(callee.Pkg().Path(), "/internal/storage") {
		return requestflows.Cross, requestflows.Boundary{
			System: "Storage", Write: strings.HasPrefix(callee.Name(), "Put"), Category: "storage",
		}
	}
	return requestflows.Follow, requestflows.Boundary{}
}

func main() {
	requestflows.Main(func(options requestflows.Options) requestflows.Pipeline {
		return requestflows.Default(options).
			Before(requestflows.StageReach,
				// Each constant a case of `call.Name` tests is a tool that runs what the case calls.
				requestflows.Dispatch(tools, requestflows.ByField("internal/tools.Call", "Name")),
				// Each goroutine the module starts is a background entry point.
				requestflows.Background("background"),
			).
			After(requestflows.StageReach, requestflows.BoundaryReach(classify))
	})
}
```

`BoundaryReach` adds `data.category` to each outside boundary: `http` for web
services, `database`, `cache` or `storage` for those stores, and `service`
otherwise. A classifier can specify its own `Category` and optional `Icon`
(`data.icon`) without changing the boundary's ID or label.

```json
{
  "id": "flows",
  "extractor": {
    "command": ["go", "run", "./tools/flows"],
    "sources": ["tools/flows", "go.mod", "go.sum"]
  },
  "renderer": "architecture",
  "inputs": { "module": "services/api" },
  "execution": {
    "environment": ["HOME", "GOCACHE", "GOMODCACHE", "GOPATH"]
  }
}
```

The [`requestflows` README](../sdk-go/requestflows/README.md) describes the core
(`Analyze`, the convention facts in `Facts`), the stages and how to write one,
typed data (`Node`, `Edge`), opt-in boundary reach (`BoundaryReach`) and the
conformance kit (`flowstest.Compose`) that an extension's test runs.

## Explore

`projections explore` proposes it for each Go module (the root one, and each
below it with `module` set) with a non-test source that imports chi,
gorilla/mux, gin, echo or fiber, or imports `net/http` and registers a handler
(`serves_http`, a text check).

## Tests

Unit tests cover relevance and how the program is started, with a fake one;
`cd packages/extractors/sdk-go && go test ./requestflows/...` covers the core,
the stages and the extension conformance test. Its
[end-to-end cases](../README.md#end-to-end-cases) in `tests/cases` run the
built-in through the CLI
(`npm run tools -- test packages/extractors/go-request-flows`, with Go 1.24 or
newer): one module per router library (`net-http`, `chi`, `gorilla-mux`, `gin`,
`echo`, `fiber`, `fiber-v3`), the `shop` service before and after a change
(whose extractions are the graph renderer's `go-request-flows` scenario), a
helper an inline handler shares with a named one, behind a flag, that gains a
write (`inline-handler-helper`), a flag checked through a wrapper (`flags`) and
the module's own flag checks named in `flagChecks` (`in-house-flag-checks`),
handlers built in one package and registered from another through fields, a
package variable and constructor results, with a cache interface implemented by
test support, a tool the server never links, a loopback sidecar whose package
also calls an outside host and a route that only checks a constructor's error
(`held`), a handler calling two hosts (`hosts`), a wrapper given its middleware
and handler as parameters and a handler built through a local function variable
or returned by forwarding a constructor's results (`wrapped`), and a dispatcher
and a handler that gains a private helper (`dispatch`). Each `case.yaml` says
what its outcome shows. The modules `replace` the router and client modules with
synthetic stand-ins in `tests/fixtures/stubs`, so they load offline with an
empty module cache.
`PROJECTIONS_NATIVE_ECOSYSTEMS=1 cargo test -p projections-cli --test native_tools native_go_request_flows`
runs the one test a case can't express: a helper shared by several routes that
gains a write (`tests/fixtures/shared`), compared after a pass marks line counts
volatile, is one changed relationship.
