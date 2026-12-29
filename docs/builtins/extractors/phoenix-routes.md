# Phoenix routes

This extractor reads a Phoenix application's router directly and lists every
route it declares: its HTTP verb, path, controller or LiveView with its action,
and the pipelines it goes through, as `mix phx.routes` would print them. When
you compare two revisions in a pull request, it answers a simple question: which
URLs does this change add, remove, send somewhere else, or put behind different
plugs?

<!-- generated: facts -->

- ID: `phoenix-routes`
- Extraction schema: [`api/v0`](../../reference/schemas/api.md)
- Drawn by default with: [`api`](../renderers/api.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `lib/*_web/router.ex`,
  `**/lib/*_web/router.ex`

<!-- end generated: facts -->

## When to use it

Use this extractor in any Phoenix application when you want to review routing
changes as the routes they produce rather than reading macro diffs. A
`resources` call gaining an action, a nested resource, a scope moving under a
new path or alias, a controller route turning into a LiveView, or a scope
gaining or losing a `pipe_through` all show up as concrete routes.

It needs Elixir 1.16 or newer, on Erlang/OTP 25 or newer, on `PATH`: the
built-in is written in Elixir, and the machine's Elixir runs it. A revision
without an application's router needs no Elixir. Earlier releases needed
nothing; built-ins for a code ecosystem are written in its language, so a team
extends them in the language it already writes
([decision 0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).
Projections never installs Elixir: one missing or too old fails the extraction,
saying what it found.

Projections evaluates the router's macros itself, the way `Phoenix.Router` does,
reading the router as text and never compiling or running your application, so
it needs no Mix, no dependencies, no compile and no `--trust`. It runs quickly
on any revision in your history, even old commits whose dependencies you no
longer have. It reads the revision's files from a copy with no links in it,
which the runner makes for it on every operating system, since Erlang can't open
a file without following a link; a link or special file the copy leaves out is
named in the extraction's limitations.

It only sees what the router module declares, not routes another library's
macros add (see [what it can't see](#what-it-cant-see)). Pair it with
[`ecto-schema`](ecto-schema.md) to review your data model alongside your routes,
and [`mix-dependencies`](mix-dependencies.md) for the packages you depend on.

## What it reads

By default, the extractor finds every application's router,
`lib/<app>_web/router.ex` at any depth (so an umbrella's web applications are
found too), skipping `deps/`, `_build/`, `test/` and the like. You can point it
at specific files with `router`. Each route's ID includes its application's
directory, so several applications can be listed together. A file is read for
each module in it that uses `Phoenix.Router`, or `use MyAppWeb, :router` as
Phoenix generates.

It evaluates the router the way `Phoenix.Router` does:

- `get`, `post`, `put`, `patch`, `delete`, `options`, `head`, `connect`, `trace`
  and `match` (with `:*` for every verb), with their controller and action, and
  their `as:`, `alias: false`, `private:`, `assigns:`, `log:` and `metadata:`
  options.
- `scope` in all its forms (a path, an alias, options, or all three), joining
  paths, aliases, `as:` helper prefixes and `host:` as Phoenix does, with
  `alias: false` and `as: false` resetting them.
- `pipeline` blocks and their plugs, in order, and `pipe_through` with pipeline
  names or plug modules, which a scope's routes go through in order.
- `resources` with `only:`, `except:`, `param:`, `name:`, `as:`, `alias:` and
  `singleton: true`, adding each action's routes in Phoenix's order, and nested
  resources under the member path (`/customers/:customer_id/notes`).
- `live` routes to LiveViews and `live_session` blocks with their options.
- `forward` to a plug, with the plug's options.

Each route becomes a `route` entity labeled with its verb and path
(`GET /orders/:id`). Its signature shows its controller or LiveView and action,
then its helper name, pipelines, live session, host, other options and
conditions, such as
`StorefrontWeb.OrderController :show pipe_through [:browser, :require_customer]`
or
`live StorefrontWeb.CatalogLive.Index :index pipe_through [:browser] live_session :storefront`.
A `forward` becomes a `forward` entity at its path
(`forward Plug.Swoosh.MailboxPreview`).

Each `pipeline` becomes a `pipeline` entity whose signature lists its plugs in
order (`:accepts, ["html"] → :fetch_session → :protect_from_forgery`), and each
`live_session` a `live_session` entity whose signature lists its options
(`on_mount: [{MyAppWeb.Auth, :ensure_authenticated}]`). Routes name the
pipelines and live session they use rather than repeating them, so adding a plug
to a pipeline modifies the pipeline, not every route that goes through it.

### What it can't see

Some routes only exist once the application compiles. Rather than guessing, the
extractor lists them as `unresolved` entities with their source location and a
reason:

- **Other libraries' route macros**, such as `live_dashboard` or
  `oban_dashboard`. The call itself is recorded, but the routes it adds aren't
  expanded, unless you teach the extractor the macro (see
  [Extending it with your conventions](#extending-it-with-your-conventions)).
- **Routes built from computed values**, such as a path in a module attribute
  (`get @health_path, ...`) or a path interpolating a function's result. A `for`
  loop over a literal list (`for prefix <- ["/", "/repos/:repository"]`) is
  expanded once per value, with the variable in scope paths and interpolated
  route paths.
- **Routes inside forwarded plugs**. A forward appears as a single entity at its
  path. Read a forwarded Phoenix router as its own router (its paths are
  relative to the forward).

Conditions (`if Application.compile_env(:my_app, :dev_routes)`) aren't
evaluated. Their routes are still listed, with the condition as written in the
signature. Routes inside another macro's block, such as a feature flag's
`within_feature :gift_cards do ... end`, are listed too, with the macro as their
condition.

## Options

<!-- generated: inputs -->

| Input    | Meaning                                                                               |
| -------- | ------------------------------------------------------------------------------------- |
| `router` | Router file or files; otherwise discovers each application's lib/<app>_web/router.ex. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public Elixir library
[`githubnext_projections_phoenix`](../../../packages/extractors/sdk-elixir/phoenix/README.md).
When your router uses macros of your own or a library's, such as `health_check`
for a route every service has or `admin_scope "/admin"` for the admin area's
scope and pipelines, teach the extractor each one as a macro of its router DSL:
say which Phoenix routing it stands for, or which scope its block opens. You
write this in a small Elixir script, run as a custom extractor, without forking
the built-in; it keeps every route the built-in draws, under the same IDs. See
[Extending](../../../packages/extractors/phoenix-routes/README.md#extending).

## What a comparison shows

The [`api`](../renderers/api.md) renderer sorts routes by path so all routes for
a resource stay grouped together.

- **Added or removed routes**, such as a resource's new action, a new nested
  resource, or a route moved to a new path. Because a route's identity is its
  verb and path, changing either one shows up as a removal and an addition.
- **Modified routes**, where the same verb and path now reach a different
  controller, LiveView or action, gain a helper name, go through different
  pipelines, join a different live session, or gain a condition. Changed
  portions of the signature are struck through and underlined in place.
- **Modified pipelines and live sessions**, where a plug or an `on_mount` hook
  is added, removed or reordered.
- **Added or removed unresolved declarations**, so a new `live_dashboard` call
  is still visible even though its routes aren't expanded.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "phoenix-routes",
  "id": "phoenix-routes",
  "renderer": "api",
  "title": "Phoenix routes"
}
```

<!-- end generated: definition -->

## Limitations

- Routes are ordered by path rather than Phoenix's matching order, so a change
  that only reorders two overlapping routes won't show up as a diff.
- Helper names are recorded only where an `as:` option gives them; Phoenix's
  default helper names aren't derived.
- Scope aliases are joined as written. `alias` directives in the router module
  aren't expanded.
- Plug options, `private:`, `assigns:` and conditions are captured verbatim, not
  evaluated.
- The `api` renderer displays up to 500 routes (putting changed routes first in
  a comparison); the host's table view shows all of them.

## Related

- [`api`](../renderers/api.md) — the renderer that displays the route table.
- [`ecto-schema`](ecto-schema.md) — your application's Ecto schemas.
- [`mix-dependencies`](mix-dependencies.md) — the Hex packages your project
  locks.
- [The default comparator](../comparators/default.md) — determines what changed
  between revisions.

## How it works

See the [package README](../../../packages/extractors/phoenix-routes/README.md)
for how the router is evaluated and how the extraction is shaped.

## Build your own

Consider writing a custom extractor if the router file doesn't capture what you
need:

- **The compiled route table**, including routes other libraries' macros add, by
  running `mix phx.routes --info` or calling `Phoenix.Router.routes/1` with
  `--trust`. Comparing history then requires an environment that fetches and
  compiles each revision's dependencies.
- **Routes grouped by what protects them**, as an architecture graph of
  pipelines, `on_mount` hooks and the routes behind each.
- **Route callers**, matching verified routes (`~p"/orders"`) in templates and
  LiveViews to the routes they reach.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor**, and
pick a language. You can also choose **Ask an agent to write it** and describe
what you want to see.

**With the CLI**:

```sh
projections init <id> --language node --renderer api
```

An extractor can be any program that prints an extraction. Test your changes as
you go with `projections show -p <id> --trust`.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the [`api/v0` schema](../../reference/schemas/api.md)
documents the fields the `api` renderer expects.
