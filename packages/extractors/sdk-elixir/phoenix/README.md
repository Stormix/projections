---
description: "Phoenix for Projections extractors: the core of phoenix-routes, public so a team composes its own routing macros on top"
---

# Phoenix for Projections extractors

`githubnext_projections_phoenix`, its modules under `Projections.Phoenix`, is
the core of the [`phoenix-routes`](../../phoenix-routes/README.md) built-in,
public so a team can encode its own routing conventions on top of it rather than
fork it. The built-in is its default composition, run by the built-in's program
([`cmd/phoenix-routes/main.exs`](../cmd/phoenix-routes/main.exs)):

```elixir
Projections.Phoenix.run(&Projections.Phoenix.defaults/1)
```

An extension is a custom extractor in Elixir: the same composition with stages
of its own, run as an extractor process by `run`:

```elixir
Projections.Phoenix.run(fn options ->
  options
  |> Projections.Phoenix.defaults()
  |> Projections.Pipeline.replace(Projections.Phoenix.stage_evaluate(), Projections.Phoenix.evaluate(macros))
end)
```

It needs Elixir 1.16 or newer on Erlang/OTP 25 or newer, and uses the
[Elixir extractor SDK](../README.md), `githubnext_projections`, and the reader
of Elixir source the Elixir built-ins share,
[`githubnext_projections_elixir`](../elixir/README.md). None of them is on Hex
yet: until they are, the CLI bundles all three to run the built-in
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
and an extension adds them from this repository, at the tag of the Projections
release that runs it. The extension is one script that the machine's `elixir`
runs from the project root. `Mix.install` gives it the library as a path
dependency on a sparse checkout of that tag, so it needs no Mix project, and the
extraction itself never reaches the network. Check the tag out once, outside the
extraction (in CI, a setup step), and keep the checkout and Mix's cache out of
Git:

```sh
git clone --depth 1 --branch vVERSION --filter=blob:none --sparse https://github.com/githubnext/projections.git tools/routes/projections
git -C tools/routes/projections sparse-checkout set packages/extractors/sdk-elixir
printf '/tools/routes/projections/\n/tools/routes/.mix/\n' >> .gitignore
```

The script, `tools/routes/extract.exs`, starts by installing the library:

```elixir
# Mix keeps its home and the compiled dependencies beside the script, since the runner gives an extractor no HOME.
System.put_env("MIX_HOME", Path.expand(".mix", __DIR__))
System.put_env("MIX_INSTALL_DIR", Path.expand(".mix/installs", __DIR__))

Mix.install([
  {:githubnext_projections_phoenix, path: Path.expand("projections/packages/extractors/sdk-elixir/phoenix", __DIR__)}
])
```

The library names the SDK and the reader by their paths beside it, so the one
dependency brings all three. The first run compiles them into
`tools/routes/.mix/installs`, and later runs reuse them. The definition runs the
script and reads the revision's files from the runner's copy with no links in
it, as every Elixir extractor does
([the SDK's README](../README.md#reading-the-revisions-files)):

```json
"extractor": {"command": ["elixir", "tools/routes/extract.exs"], "access": "files", "linkFree": ["linux", "macos", "windows"], "sources": ["tools/routes"]}
```

On Windows, where Elixir installs `elixir.bat`, the same command works: the
runner finds a bare name with `.com`, `.exe`, `.bat` and `.cmd`, in that order
([how the runner finds a command's program](../../../../docs/runner/program-search.md)).

## The core

- `Projections.Phoenix.Evaluator` evaluates a router module's body as
  `Phoenix.Router` builds it, with a router DSL: each
  `Projections.Phoenix.Router`'s `Route`s, `Pipeline`s, `LiveSession`s and
  `Unresolved` declarations. `Projections.Phoenix.read_with(path, source, dsl)`
  reads a file's routers, `read(path, source)` with Phoenix's DSL.
- `Projections.Phoenix.Dsl` is the router DSL, each macro by name.
  `Dsl.phoenix()` is `Phoenix.Router`'s own (`pipeline`, `pipe_through`,
  `scope`, `live_session`, `resources`, `live`, `forward`, `match` and the
  verbs) with `if`, `unless`, `for` over literals and the module-level
  declarations that add no routes. A macro the DSL lacks is another library's
  (`Evaluator.unknown/3`): with a block, its routes are listed under it as a
  condition; without one, it is unresolved.
- `Projections.Phoenix.entities(prefix, router)` draws a router's routes as
  `api/v0` entities, and `signature(route)` writes a route's.

A macro is a function of the evaluator, the `Invocation` (the statement, its
name, arguments and block) and the `Scope` it is in, returning the evaluator and
the scope after it: a `pipe_through` adds to the scope. The evaluator's
functions are what Phoenix's own macros are built from, each returning the
evaluator with what it evaluated:

| Function                                                | What it does                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `expand(evaluator, statement, elixir, scope)`           | Evaluates router DSL the macro stands for, in `scope`, at the macro's line. |
| `scope(evaluator, statement, args, block, scope)`       | `scope "/path", Alias, options do … end`: its block, in the scope it opens. |
| `route`, `live`, `forward`, `resources`, `live_session` | Phoenix's macros of those names, given their arguments.                     |
| `body(evaluator, statements, scope)`, `statement/3`     | Evaluates a block's statements, or one, as the DSL does.                    |
| `unknown(evaluator, invocation, scope)`                 | Evaluates a macro as another library's.                                     |
| `unresolved(evaluator, expr, reason, scope)`            | Lists a declaration whose routes aren't expanded, with why.                 |
| `router(evaluator)`                                     | What it has evaluated so far, as a `Router`, in the router's order.         |

`expand/4` returns `{:ok, {evaluator, scope}}`, or the
`Projections.Elixir.SyntaxError` of Elixir that isn't valid.
`Projections.Phoenix.arguments("\"/admin\", ShopWeb.Admin, as: :admin")` reads a
macro's arguments written in Elixir.

## Stages

A stage is a named step over the `Projections.Phoenix.Routing` stages share: the
request, each router file (`files`), the router modules they define with their
files (`routers`), the `entities`, more `metadata` and the declared routers the
revision lacks (`missing_inputs`). `defaults(options)` is, in order:

| Stage                     | What it does                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `phoenix-routes/files`    | Finds each router file (`inputs.router`, else every `lib/*_web/router.ex` outside test folders). |
| `phoenix-routes/evaluate` | Evaluates the router modules each file defines with the router DSL it was made with.             |
| `phoenix-routes/entities` | Draws each router's routes, pipelines, live sessions and unresolved declarations.                |

Each stage's name is a function (`stage_files/0`, `stage_evaluate/0`,
`stage_entities/0`), and each has a factory that makes it: `files(router)`,
`evaluate(dsl)` and `entities_stage()`. `defaults(options)` builds the pipeline
from them, giving the files stage the router files `Projections.Phoenix.Options`
names (`router`), which `Options.read/1` reads once from the definition's
inputs, and the evaluate stage Phoenix's DSL, `Dsl.phoenix()`; no stage reads
the inputs while it runs. The files stage checks each router file as
`inputs.router`'s are checked.

Compose with `Projections.Pipeline`'s `insert_before/3`, `insert_after/3`,
`replace/3` and `without/2`, by stage name. A composition that names a stage it
doesn't have, or has two stages with one name, fails before any stage runs,
naming the stages it has. Make the evaluate stage with a DSL that defines your
routing macros; change or add to entities after `phoenix-routes/entities`. Items
an extension adds use an ID prefix of its own, never the built-in's (`route:`,
`forward:`, `pipeline:`, `live_session:`, `unresolved:`).

## Extending

A team's routing macros are macros of its own in the DSL. This DSL, Phoenix's
own with two more, makes the evaluate stage that teaches the reader them:
`health_check` draws the health route every service has, in the scope it is in,
and `admin_scope path do … end` is a scope of the admin area's controllers that
goes through the browser and admin pipelines. Without them the first is
unresolved and the second's routes are listed at the wrong path:

```elixir
alias Projections.Phoenix
alias Projections.Phoenix.{Dsl, Evaluator}

# Evaluates `elixir` in place of the macro's statement, or lists the statement as unresolved when it isn't Elixir.
expand = fn evaluator, call, scope, elixir ->
  case Evaluator.expand(evaluator, call.statement, elixir, scope) do
    {:ok, evaluated} -> evaluated
    {:error, error} -> {Evaluator.unresolved(evaluator, call.statement, Exception.message(error), scope), scope}
  end
end

macros =
  Dsl.phoenix()
  |> Dsl.define("health_check", &expand.(&1, &2, &3, ~S(get "/up", HealthController, :show)))
  |> Dsl.define("admin_scope", fn evaluator, call, scope ->
    with [path | _] <- call.args,
         {:ok, args} <- Phoenix.arguments("ShopWeb.Admin, as: :admin"),
         {:ok, {evaluator, admin}} <- Evaluator.expand(evaluator, call.statement, "pipe_through [:browser, :admin]", scope) do
      {Evaluator.scope(evaluator, call.statement, [path | args], call.block, admin), scope}
    else
      {:error, %Projections.Elixir.SyntaxError{} = error} ->
        {Evaluator.unresolved(evaluator, call.statement, Exception.message(error), scope), scope}

      _ ->
        {Evaluator.unresolved(evaluator, call.statement, "admin_scope takes a path and a block", scope), scope}
    end
  end)

Phoenix.run(fn options ->
  options |> Phoenix.defaults() |> Projections.Pipeline.replace(Phoenix.stage_evaluate(), Phoenix.evaluate(macros))
end)
```

[`test/extend_test.exs`](test/extend_test.exs) is the built-in's extension
conformance test: it composes these macros on top of the default and checks,
with `Projections.Testing.Preservation.compose/3`, that every route the built-in
draws is there, unchanged, beside the macros' routes, but for what the macros
replace (the health check listed as unresolved, and the admin scope's routes at
the wrong path).

## Tests

`mix test` runs the library's tests (`npm run test:elixir` runs every Elixir
project's). `test/output_test.exs` holds the library to the goldens the
built-in's crate pins
([`phoenix-routes/tests/fixtures/goldens`](../../phoenix-routes/tests/fixtures/goldens)),
byte for byte; `PROJECTIONS_UPDATE_GOLDEN=1` writes them. `test/routes_test.exs`
checks the storefront fixture's route table against `Phoenix.Router`'s own
expansion rules.
