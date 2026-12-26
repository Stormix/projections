---
description: A Rails application's config/routes.rb as its route table (api/v0)
---

# Rails routes — `api/v0`

`rails-routes` describes the route table a Rails application's
`config/routes.rb` declares: one `route` entity per route, a `mount` per mounted
application, a `scope` per block that constrains the routes inside it, and an
`unresolved` entity for each declaration it can't expand without running the
application. The [`api`](../../renderers/api/README.md) renderer lists them by
path, each with its signature: the controller action or endpoint, the route's
name, and any constraints, defaults and conditions.

```json
{
  "id": "routes",
  "extractor": "rails-routes",
  "inputs": { "routes": "web/config/routes.rb" }
}
```

- `inputs.routes`: a routes file, or a list of them.
- Without it, every application's `config/routes.rb` at any depth, except under
  `test/`, `spec/`, `vendor/`, `tmp/` and the like (an engine's dummy app). Each
  route's ID names its application's directory, so several applications (a host
  and its engines) can be listed together.
- `inputs.inflections`: the initializer whose inflections singularize resource
  names; default `config/initializers/inflections.rb` beside `config/routes.rb`.

The built-in is composable: it is the default composition of the public
[`rails-routing`](../rails-routing/README.md) library's stages, and this crate
only describes it. A team's own routing helpers are methods it adds to the
library's routing DSL in a small custom extractor; see [Extending](#extending).

## How routes are read

Projections evaluates the routing DSL itself, with
[`ruby-support`](../ruby-support/README.md)'s reader, the way ActionDispatch's
`Mapper` evaluates it: no Ruby, Bundler, gems, Rails boot or database, and no
trust, so it is quick and works on every revision. `bin/rails routes`
(`bin/rails runner`) needs the revision's gems installed and boots the
application, seconds per revision, which history comparisons can't afford.

It evaluates `routes.draw` (and `append`/`prepend`) blocks:

- `get`, `post`, `put`, `patch`, `delete`, `options` and `match` (`via:`), with
  `to:` (`"controller#action"`, an action, `redirect(...)` or a Rack
  application), `controller:`, `action:`, `as:`, `on:`, `path:`, `format:`,
  `constraints:`, `defaults:` and requirements, the hash form
  (`get "about" => "pages#about"`) and the `"photos/search"` shorthand.
- `root`, `resources` and `resource` with `only:`, `except:`, `path:`, `as:`,
  `controller:`, `param:`, `module:`, `shallow:` and `concerns:`, nested
  resources, `member`, `collection`, `new` and `shallow`.
- `namespace` (`path:`, `as:`, `module:`, `shallow_path:`, `shallow_prefix:`),
  `scope` (a path, `module:`, `as:`, `controller:`, `only:`/`except:`,
  requirements), `controller`, `defaults` and `constraints` blocks.
- `concern` (with a block) and `concerns`, `mount` (`at:` or `=>`, `as:`) and
  `draw`, which reads `config/routes/<name>.rb`.
- `config.api_only = true` in `config/application.rb`, which drops resources'
  `new` and `edit`, and the application's inflections.

Route names, paths, controllers and actions follow ActionDispatch exactly:
`tests/fixtures/expected` holds the route tables ActionPack 6.1.7.10's own
router builds from the fixtures (`tests/fixtures/oracle.rb` printed them), and
the tests require the reader to reproduce them in order. Names Rails leaves off
(a second route with the same name) are left off too.

## What it can't see

Some routes exist only when the application runs. They are listed, never
guessed:

- Methods that aren't part of Rails' routing DSL, such as `devise_for` or a
  gem's `authenticate` block, are `unresolved` entities: their routes aren't
  expanded, and routes inside their blocks aren't either. Your own helpers, and
  a gem's, can be taught to it; see [Extending](#extending).
- Routes built from computed values (an interpolated path, a variable, a splat)
  or in loops (`%w[a b].each`), and any other Ruby, are `unresolved`, with the
  source text and a reason.
- A mounted engine's or Rack application's own routes: the mount is one entity
  at its path. Read an engine's `config/routes.rb` as its own application (its
  paths are relative to the mount).
- Conditions (`if Rails.env.development?`) and constraint objects or lambdas
  aren't evaluated: the routes are listed with the condition or constraint as
  written in their signature, `data.conditions` and `data.constraints`, or, for
  a block's constraints, its `scope`'s.
- Errors Rails raises while drawing (a route without a controller, `match`
  without `via:`) are `unresolved` entities with that reason.

## What the extraction contains

- `route`: identified by application, path (without `(.:format)`) and verbs,
  `route:/photos/:id GET` (`route:web:/photos/:id GET` for an application in
  `web/`), so IDs order routes by path; its label is `GET /photos/:id`. Data:
  `signature`, `verbs` (`ANY` for `via: :all`), `path`, `pattern` (as
  `bin/rails routes` prints it, with `(.:format)`), `controller`, `action`,
  `endpoint`, `name`, `constraints`, `defaults`, `conditions` and `scope`.
  `constraints` holds the constraints Rails applies to it, as
  `ActionDispatch::Routing::Mapper::Mapping` splits them: first the requirement
  of each of its segments (`id: /\d+/` for `:id`), in path order, wherever it's
  declared, then the request constraints it or its resource declares (a request
  attribute such as `subdomain`, `host` or `format`, or a constraint object). A
  key for a segment the route doesn't have is dropped, as Rails drops it. A
  nested resource's routes take a regular expression its parent's parameter must
  match for their parent segment (`post_id: /\d+/` for
  `resources :posts, constraints: { id: /\d+/ }`). `scope` is the ID of the
  innermost scope that gives it request constraints, or `null`.
- `mount`: identified by application and path (`mount:/sidekiq`); its label is
  the path. Data as a route's, with the application in `endpoint`.
- `scope`: a `scope`, `namespace`, `controller` or `constraints` block that
  gives the routes inside it constraints, identified by application and path
  (`scope:/admin`). A `constraints` block adds the keys it constrains, sorted,
  or a constraint object as written up to its arguments (`scope:/ subdomain`,
  `scope:/ AdminConstraint.new`). Only a block identical to an earlier one at
  its path is numbered (`scope:/ subdomain #2`), so adding a block leaves the
  other scopes' IDs as they were, and a new value, or a new key in a `scope`,
  `namespace` or `controller` block's constraints, modifies a scope rather than
  replacing it. Its label is the path. Data: `signature`
  (`constraints subdomain: "admin"`), `path`, `constraints` (those it adds, as
  written) and `scope` (the constrained scope it is in, or `null`). Its request
  constraints are recorded here rather than on each route, so changing one
  modifies the scope alone, not the routes or scopes inside it. A requirement it
  gives a segment is also listed on each route with that segment, so changing it
  modifies the scope and those routes, and moving an identical requirement
  between the block and a route or resource modifies neither route.
- `unresolved`: identified by application, file and first line of source. Data:
  `signature` (the reason), `text`, `reason`, `conditions`.

Each item's evidence names its routes file and line. Metadata records the
applications, whether each is API-only, the number unresolved and the
extraction's limitations.

## Extending

A routing helper of your own, such as `api_version 2 do … end` for a versioned
scope or `health_check` for the route every service has, is listed as
unresolved: the reader can't know what it draws. Teach it the helper instead, as
a method of the routing DSL the `evaluate` stage is made with. The extension is
a custom extractor: a small Rust program that runs the library's `run` with the
default composition, its evaluate stage made with your DSL. It draws every route
the built-in draws, under the same IDs, plus your helpers' routes:

```rust
use projections_extractor_rails_routing::{Dsl, Method, STAGE_EVALUATE, defaults, evaluate_stage};

fn main() -> std::process::ExitCode {
    let mut helpers = Dsl::rails();
    // `health_check` stands for one line of Rails routing.
    helpers.define(
        "health_check",
        Method::new(|mapper, expr, _, _| mapper.expand(expr, r#"get "/up", to: "rails/health#show""#)),
    );
    projections_extractor_rails_routing::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate_stage(helpers)))
}
```

```json
{
  "id": "routes",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/routes/Cargo.toml"],
    "sources": ["tools/routes"]
  },
  "renderer": "api"
}
```

The [`rails-routing` README](../rails-routing/README.md) describes the core (the
`Mapper`, the `Dsl` and the utilities a method uses: `expand`, `scope_block`,
`constraints_block`), the stages, and the complete example its extension
conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-rails-routes
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte; `PROJECTIONS_UPDATE_GOLDEN=1` rewrites them.

To regenerate the expected route tables, install ActionPack and run
`ruby tests/fixtures/oracle.rb tests/fixtures/<app>/config/routes.rb` for each
fixture.
