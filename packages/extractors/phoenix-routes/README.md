---
description: A Phoenix router as its route table (api/v0)
---

# Phoenix routes — `api/v0`

`phoenix-routes` describes the route table a Phoenix application's router
declares: one `route` entity per route, a `forward` per forwarded plug, a
`pipeline` per pipeline and a `live_session` per live session, and an
`unresolved` entity for each declaration it can't expand without compiling the
application. The [`api`](../../renderers/api/README.md) renderer lists them by
path, each with its signature: the controller or LiveView and its action, and
the helper name, pipelines, live session, host, options and conditions it has.

```json
{
  "id": "routes",
  "extractor": "phoenix-routes",
  "inputs": {"router": "apps/shop_web/lib/shop_web/router.ex"}
}
```

- `inputs.router`: a router file, or a list of them, each a path in the project
  (`.` and `..` segments that stay inside it are fine); one outside the project
  is an invalid input.
- Without it, every application's `lib/<app>_web/router.ex` at any depth, except
  under `deps/`, `_build/`, `test/` and the like. Each route's ID names its
  application's directory, so an umbrella's web applications can be listed
  together. A file's routers are the modules in it that use `Phoenix.Router` (or
  `use MyAppWeb, :router`); a file with none is an error.

The subject is the discovered routers, or the declared ones: a revision without
any (before the application had one) is `absent`.

The built-in is composable: it is the default composition of the public Elixir
library [`githubnext_projections_phoenix`](../sdk-elixir/phoenix/README.md)'s
stages, run by its program
([`cmd/phoenix-routes/main.exs`](../sdk-elixir/cmd/phoenix-routes/main.exs)).
This crate describes it and runs the program with
[`elixir-support`](../elixir-support/README.md), until the Elixir extractors
publish to hex.pm
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
A team's own routing macros are macros it adds to the library's router DSL in a
small custom extractor; see [Extending](#extending).

## Requirements

Elixir 1.16 or newer, on Erlang/OTP 25 or newer, on `PATH` outside the examined
repository: the machine's Elixir runs the program. Before this release the
built-in needed nothing; built-ins for a code ecosystem are written in its
language and may need its runtime
([0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).
A revision without an application's router to discover has no routes, which the
built-in says without Elixir, and an `inputs.router` that names none fails
without it. Nothing is installed, and a missing or older Elixir fails the
extraction, saying what it found.

It reads the router as text and never runs the application, so it needs no
`--trust`, no network, no Mix, no dependencies and no compile. Because Erlang
can't open a file without following a link, it reads the revision's files from a
copy with no links in it that the runner makes on every operating system; a link
or special file the copy leaves out is named in the extraction's limitations.

## How routes are read

The library evaluates the router's macros itself, the way `Phoenix.Router`
evaluates them, reading the source with
[`githubnext_projections_elixir`](../sdk-elixir/elixir/README.md)'s reader, the
same whichever Elixir runs it: no Mix, dependencies or compile, and no trust, so
it is quick and works on every revision. `mix phx.routes` needs the revision's
dependencies fetched and the application compiled, which history comparisons
can't afford.

- The verb macros (`get`, `post`, `put`, `patch`, `delete`, `options`, `head`,
  `connect`, `trace`) and `match` (`:*` for every verb), with `as:`,
  `alias: false` and their other options (`private:`, `assigns:`, `log:`,
  `metadata:`), given as keywords or a list.
- `scope` with a path, an alias, options or all three (`path:`, `alias:`, `as:`,
  `host:`, and others kept as options): paths, aliases and helper prefixes join
  as `Phoenix.Router.Scope` joins them, `alias: false` and `as: false` reset
  them, and `host:` replaces the enclosing scope's hosts.
- `pipe_through`, appending pipelines or plug modules to the scope's, in order,
  and `pipeline` blocks, whose plugs (and the conditions they are under) are
  recorded once, on the pipeline.
- `resources` with `only:`, `except:`, `param:`, `name:`, `as:`, `alias:` and
  `singleton: true`: each action's routes in `Phoenix.Router.Resource`'s order
  (index, edit, new, show, create, update as PATCH and PUT, delete), and nested
  routes in a scope at the member path, named after the controller
  (`/customers/:customer_id/notes`).
- `live` (with or without an action) and `live_session` (its options recorded
  once, on it), and `forward` (its plug's options recorded as written).
- `if` and `unless` blocks, whose routes carry the condition as written (an
  `else` branch the negated one), and other macros' blocks, whose routes carry
  `within <macro>`.
- `for` over a literal list with no filters, expanded once per value: the
  variable can be a scope's path or interpolated in a route's path.

## What it can't see

- Other libraries' route macros (`live_dashboard`, `oban_dashboard`) are
  `unresolved` entities: the routes they add aren't expanded. Your own macros,
  and a library's, can be taught to it; see [Extending](#extending).
- Routes whose path, plug or options are computed (a module attribute, a
  function's result, a variable no literal loop binds) are `unresolved`, with
  the reason.
- A forwarded plug's own routes: the forward is one entity at its path.
- Plugs outside pipelines, and other Elixir in the router module, are
  `unresolved`; `use`, `import`, `alias`, `require` and function definitions are
  ignored.

## What the extraction contains

- `route`: identified by application, path and verb, `route:/orders/:id GET`
  (`route:apps/shop_web:/orders/:id GET` for an umbrella's application), so IDs
  order routes by path; a second route at the same verb and path is
  `route:/orders/:id GET #2`. Its label is `GET /orders/:id`. Data: `signature`,
  `verbs`, `path`, `target` (`controller`, `live` or `forward`), `module`,
  `action`, `name` (its helper, from `as:`), `pipelines`, `liveSession`,
  `hosts`, `options`, `conditions` and `router` (the router module).
- `forward`: identified by application and path (`forward:/mailbox`); its label
  is the path. Data as a route's, with the plug's options in `action`.
- `pipeline`: identified by application and name (`pipeline:browser`). Data:
  `signature` (its plugs joined with `→`), `plugs`, `conditions`, `router`.
- `live_session`: identified by application and name (`live_session:default`).
  Data: `signature` (its options), `options`, `conditions`, `router`.
- `unresolved`: identified by application, file and first line of source. Data:
  `signature` (the reason and conditions), `text`, `reason`, `conditions`,
  `router`.

Each item's evidence names its router file and line. Metadata records the
routers read, the number unresolved and the extraction's limitations.

## Extending

A routing macro of your own, such as `health_check` for the route every service
has or `admin_scope "/admin" do … end` for the admin area's scope and pipelines,
is listed as unresolved, or its block's routes as under a condition: the reader
can't know what it does. Teach it the macro instead, as a macro of the router
DSL the `evaluate` stage is made with. The extension is a custom extractor: a
small Elixir script that runs the library's `run` with the default composition,
its evaluate stage made with your DSL. It draws every route the built-in draws,
under the same IDs, plus your macros' routes:

```elixir
alias Projections.Phoenix
alias Projections.Phoenix.{Dsl, Evaluator}

# `health_check` stands for one line of Phoenix routing, in the scope it is in.
macros =
  Dsl.define(Dsl.phoenix(), "health_check", fn evaluator, call, scope ->
    case Evaluator.expand(evaluator, call.statement, ~S(get "/up", HealthController, :show), scope) do
      {:ok, evaluated} -> evaluated
      {:error, error} -> {Evaluator.unresolved(evaluator, call.statement, Exception.message(error), scope), scope}
    end
  end)

Phoenix.run(fn options ->
  options |> Phoenix.defaults() |> Projections.Pipeline.replace(Phoenix.stage_evaluate(), Phoenix.evaluate(macros))
end)
```

```json
{
  "id": "routes",
  "extractor": {
    "command": ["elixir", "tools/routes/extract.exs"],
    "access": "files",
    "linkFree": ["linux", "macos", "windows"],
    "sources": ["tools/routes"]
  },
  "renderer": "api"
}
```

The script is `tools/routes/extract.exs`, which the machine's `elixir` runs from
the project root. The [library's README](../sdk-elixir/phoenix/README.md) says
how it installs the library, from a checkout of the release's tag and offline,
and describes the core (the `Evaluator`, the `Dsl` and what a macro uses:
`expand`, `scope`, `route`, `resources`, `arguments`), the stages, and the
complete example its extension conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-phoenix-routes
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte, with the machine's Elixir, and checks that a revision without a router,
and an `inputs.router` that names none, need no Elixir; the library's own tests
hold it to the same goldens. The library's behavior, including the storefront
fixture's route table against `Phoenix.Router`'s own expansion rules, is tested
in Elixir ([`sdk-elixir/phoenix`](../sdk-elixir/phoenix/README.md#tests)).

The tests keep the `api` renderer's Phoenix scenario
(`packages/renderers/api/fixtures/phoenix-{before,after}.json`) equal to this
extractor's output; `PROJECTIONS_UPDATE_GOLDEN=1` regenerates the golden files.
