---
description: A Laravel application's route table and middleware (api/v0)
---

# Laravel routes — `api/v0`

`laravel-routes` describes the route table a Laravel application's route files
declare: one `route` entity per route, a `middleware` entity per middleware
group, alias or setting the application configures, and an `unresolved` entity
for each declaration it can't expand without booting the application. The
[`api`](../../renderers/api/README.md) renderer lists them by path, each with
its signature: the action, and the name, middleware, constraints, domain,
settings and conditions it has.

```json
{
  "id": "routes",
  "extractor": "laravel-routes",
  "inputs": {"application": "apps/helpdesk"}
}
```

- `inputs.application`: the application's directory.
- Without it, every Laravel application in the repository: each directory whose
  `composer.json` requires `laravel/framework` and that has route files, outside
  `vendor/`, test and fixture directories. Each route's ID names its
  application's directory, so several can be listed together.

## Requirements

- **PHP 8.3 or newer on `PATH`**, outside the examined repository. It runs the
  built-in's program with PHP's built-in extensions alone (`php -n`, without
  php.ini); nothing is installed, and a `php` the repository holds is passed
  over. A revision without route files or a routing registration (and without
  `inputs.application`) needs no PHP.
- **No `--trust`.** PHP runs only the built-in's own program, which reads the
  route files as text and runs none of them.
- **macOS and Windows** read the working tree from a copy with no links in it:
  PHP can't tell a file it opened from one a link led to there, so the runner
  copies the files the built-in may read (its scope's, at most 50,000 files and
  the copy limit's bytes, 256 MiB by default; narrow a larger one with
  `execution.scope`) into a private directory, opening each without following a
  link ([a copy with no links in it](../../../docs/runner/link-free.md)). A link
  the copy leaves out is named among the extraction's limitations. Linux, and a
  commit read from Git objects, read the revision directly.

## How routes are read

Projections evaluates the route files itself, reading them as text with a PHP
reader written in PHP, the way Laravel's router evaluates them: no Laravel,
Composer, `vendor/` or database, and no trust, so it is quick and works on every
revision. `php artisan route:list` needs the revision's dependencies installed
and the application booted, which history comparisons can't afford.

- **Registration**: `withRouting(...)` in `bootstrap/app.php` (`web` files in
  the `web` group, `api` files in the `api` group under `apiPrefix`, the
  `health` route, the `then` callback, or `using` alone); else
  `app/Providers/RouteServiceProvider.php`'s `boot()` and `map()` (with
  `$this->routes(...)`, its `$namespace` and the methods it calls); else
  `routes/web.php` and `routes/api.php` as Laravel's defaults register them.
  Other files directly in `routes/` but `console.php` and `channels.php` are
  read without a group's attributes and listed as unregistered.
- **Routes**: `Route::get`, `post`, `put`, `patch`, `delete`, `options`, `any`,
  `match` (`GET` adds `HEAD`), `view`, `redirect`, `permanentRedirect` and
  `fallback`, with actions as `[Controller::class, 'method']`,
  `'Controller@method'`, an invokable class, a method of the group's controller,
  or a closure.
- **Groups**: the registrar's chained attributes (`prefix`, `name`/`as`,
  `middleware`, `withoutMiddleware`, `controller`, `namespace`, `domain`,
  `where`, `scopeBindings`) and `Route::group([...], ...)`, merged as
  `RouteGroup::merge` merges them, with a closure, or a file read in the group.
  `require` and `include` read a file in the current group.
- **Modifiers**: `name` (appended to the group's), `middleware`,
  `withoutMiddleware`, `where` and the `where*` helpers, `domain`, `prefix`,
  `can` (the `can:` middleware), `defaults`, `scopeBindings`, `withTrashed`,
  `missing`, `block`; `Route::pattern` and `patterns` constrain every route's
  parameter of that name that doesn't constrain it itself.
- **Class constants** (`Uuid::REGEX`) that the class's own file declares as a
  literal, found through the application's `composer.json` PSR-4 autoload.
- **Resources**: `resource`, `apiResource`, `singleton`, `apiSingleton` and
  their plural forms, expanded as `ResourceRegistrar` expands them, with `only`,
  `except`, `names`, `name`, `parameters`, `parameter`, `scoped`, `shallow`,
  `creatable`, `destroyable`, `middleware`, `middlewareFor`,
  `withoutMiddleware`, `withoutMiddlewareFor` (each for its actions' routes) and
  `where`, nested (`tickets.comments`) and prefixed (`admin/teams`) names, and
  the options array.
- **Middleware**: `bootstrap/app.php`'s `withMiddleware` callback (`web` and
  `api` with `append`, `prepend`, `remove` and `replace`, `group`,
  `appendToGroup`, `prependToGroup`, `removeFromGroup`, `alias`, the global
  stack's `append`, `prepend`, `remove` and `use`, and any other setting as
  written); `app/Http/Kernel.php`'s `$middleware`, `$middlewareGroups`,
  `$middlewareAliases` (or `$routeMiddleware`) and `$middlewarePriority`; and
  `Route::middlewareGroup` and `aliasMiddleware`.
- `if` blocks, whose routes carry the condition as written (later branches the
  earlier ones negated); a literal `true` or `false` is evaluated. A `foreach`
  over a literal list is expanded once per value. A `return` reached
  unconditionally ends its file or callback.
- **Actions**: a controller, `Controller@method`,
  `[Controller::class, 'method']`, a closure, or an action array with its
  `uses`, `as` and `middleware`.
- **Registering again**: a route registered again with the same verbs, domain
  and path replaces the earlier one, as Laravel's route collection does; one
  under a condition, in a file the registration doesn't reach, or whose prefix
  or domain is computed is listed as an alternative of its own.
- An application is present when it has route files or a registration of them
  (`bootstrap/app.php` or a `RouteServiceProvider`), which may load its routes
  from any directory.

## What it can't see

- Packages' routes (`Auth::routes()`, Fortify, Folio, Volt, broadcasting) and a
  package's route macros are `unresolved` entities.
- Routes whose path or action are computed (`config()`, a variable no literal
  loop binds) are `unresolved`, with the reason. A route whose modifier is
  computed (a constraint, middleware, name, domain, prefix, ability or default)
  is still a route, at its path, with the modifier as written in its `computed`
  data and signature.
- Route files a package's service provider loads, `Route::resourceVerbs` and
  route model bindings.

## What the extraction contains

- `route`: identified by application, path and verbs,
  `route:/tickets/{ticket} GET|HEAD` (`route:apps/helpdesk:/tickets GET|HEAD`
  for an application in `apps/helpdesk`), with its domain after them when it has
  one, so IDs order routes by path; a second route at the same verbs and path is
  `... #2`. Its label is `GET|HEAD /tickets/{ticket}`. Data: `signature`,
  `verbs`, `path`, `uri` (as `route:list` prints it), `action`, `controller`,
  `method`, `name`, `middleware`, `withoutMiddleware`, `where`, `domain`,
  `options` and `conditions`, and `computed` (each modifier it couldn't read, as
  written: `where('song', config('routes.song'))`) when it has any.
- `middleware`: `middleware:group:web`, `middleware:alias:auth`,
  `middleware:setting:validateCsrfTokens` or `middleware:global`, labeled with
  its name. Data: `signature` (its entries, joined), `role` and `entries`.
- `unresolved`: the declaration's first line as its label. Data: `signature`
  (the reason and conditions), `text`, `reason` and `conditions`.
- `metadata`: `framework` (`laravel`), `authority`, `applications` (each one's
  `path`, `registration` and the route `files` read, each `registered` or not),
  `unresolved` (their count) and `limitations`.

## Parts

Everything it extracts is the public PHP library
[`githubnext/projections-laravel`](../sdk-php/laravel/README.md#routes), and its
extraction is that library's default composition of stages
(`laravel-routes/applications`, `laravel-routes/read` and
`laravel-routes/entities`), which finds the applications, reads each one's
registration, route files and middleware, and draws them. The built-in's
program,
[`cmd/laravel-routes/main.php`](../sdk-php/cmd/laravel-routes/main.php), runs it
as a custom extractor composing its own conventions on top would:

```php
use GitHubNext\Projections\Laravel\Routes\LaravelRoutes;

LaravelRoutes::run(LaravelRoutes::defaults(...));
```

`src/lib.rs` is the descriptor, the relevance hints and the program `doctor`
checks, and runs the program through the interim bridge
[`php-runtime`](../php-runtime/README.md), with the machine's PHP
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
A revision without route files or a routing registration has no routes, which it
says without running PHP. `projections explore` finds Laravel applications with
the same rules before anything runs, in Rust
([`php-support`](../php-support/README.md)), and a test runs both copies over
the same layouts.

The released executable embeds the PHP SDK, the library and the program in
`helpers/php-extractors/`.

## Extending

A `Route::macro` of your own, such as `Route::healthCheck()` for the route every
service has or `Route::tenantResource('invoices', InvoiceController::class)` for
a resource under the tenant's prefix, is listed as unresolved: only running the
application would define it. Teach the reader the macro instead, as the PHP a
call to it stands for, given to the read stage (`LaravelRoutes::read($macros)`)
in place of the built-in's. The extension is a custom extractor: a small PHP
program that runs the library's `run` with the default composition, its read
stage made with your macros. It draws every route the built-in draws, under the
same IDs, plus your macros' routes, each read in the call's group and at its
line:

```php
<?php

require __DIR__ . '/vendor/autoload.php';

use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Routes\LaravelRoutes;
use GitHubNext\Projections\Laravel\Routes\Options;

// `Route::healthCheck()` stands for one route, in the group it is in.
$macros = (new Macros())->define('healthCheck', new Macro(
    static fn (): string => "Route::get('/up', \\App\\Http\\Controllers\\HealthController::class)->name('health');",
));

LaravelRoutes::run(static fn (Options $options) => LaravelRoutes::defaults($options)
    ->replace(LaravelRoutes::STAGE_READ, LaravelRoutes::read($macros)));
```

```json
{
  "id": "routes",
  "extractor": {
    "command": ["php", "tools/routes/extract.php"],
    "sources": ["tools/routes"],
    "linkFree": ["macos", "windows"]
  },
  "renderer": "api"
}
```

The [library's README](../sdk-php/laravel/README.md#routes) describes the core
(`LaravelRoutes::readApplication`, `Route`, `Macros` and what a macro is given),
the stages, and the complete example its extension conformance test runs.

## Tests

```sh
npm run tools -- test projections-extractor-laravel-routes
```

`tests/fixtures/helpdesk` is a synthetic Laravel 11 helpdesk's routes at two
revisions, and `tests/fixtures/legacy` a Laravel 10 application registered by
its `RouteServiceProvider`. They run with the machine's PHP:

- `tests/output.rs` pins the extraction (or failure) and diagnostics for each
  fixture and input in `tests/fixtures/goldens`, byte for byte, with its
  entities in order of ID, and checks it warns of nothing.
- `tests/routes.rs` checks the routes, middleware and unresolved declarations of
  each fixture and of small applications, and pins the `api` renderer's
  `laravel` scenario fixtures, the helpdesk's extractions.
- `tests/git_objects.rs` extracts a commit read from Git objects, and its
  extraction is the golden's; a `php` in the repository's working tree never
  runs.

Regenerate the goldens and scenario fixtures with
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-laravel-routes`.
The library's own tests, its extension conformance test among them, run with the
PHP SDK's: `npm run tools -- test packages/extractors/sdk-php`.
