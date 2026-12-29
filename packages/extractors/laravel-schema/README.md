---
description: The tables a Laravel application's migrations build (database/v0)
---

# Laravel schema — `database/v0`

`laravel-schema` describes the tables a new database would have after a Laravel
application's migrations: one `table` entity per table with its `column`
entities, and a `constraint` entity per index, unique key, composite primary key
and foreign key, linked as the [`database`](../../renderers/database/README.md)
renderer draws them.

```json
{
  "id": "schema",
  "extractor": "laravel-schema",
  "inputs": {"application": "apps/helpdesk", "paths": ["modules/billing/migrations"]}
}
```

- `inputs.application`: the application's directory.
- `inputs.paths`: more migration directories, as a service provider's
  `loadMigrationsFrom` adds them; their migrations run in file-name order with
  the application's.
- `inputs.dump`: the schema dump to start from, of one application: with
  several, select it with `inputs.application`.
- Without `application`, every Laravel application in the repository: each
  directory whose `composer.json` requires `laravel/framework`, with
  `database/migrations/*_*.php` or a `database/schema/*-schema.sql` dump,
  outside `vendor/`, test and fixture directories.

## Requirements

- **PHP 8.3 or newer on `PATH`**, outside the examined repository. It runs the
  built-in's program with PHP's built-in extensions alone (`php -n`, without
  php.ini); nothing is installed, and a `php` the repository holds is passed
  over. A revision without a Laravel application's migrations or schema dump
  (and without `inputs.application`, `paths` or `dump`) needs no PHP.
- **No `--trust`.** PHP runs only the built-in's own program, which reads the
  migrations and dumps as text and runs none of them.
- **macOS and Windows** read the working tree from a copy with no links in it:
  PHP can't tell a file it opened from one a link led to there, so the runner
  copies the files the built-in may read (its scope's, at most 50,000 files and
  the copy limit's bytes, 256 MiB by default; narrow a larger one with
  `execution.scope`) into a private directory, opening each without following a
  link ([a copy with no links in it](../../../docs/runner/link-free.md)). A link
  the copy leaves out is named among the extraction's limitations. Linux, and a
  commit read from Git objects, read the revision directly.

## How migrations are applied

Projections applies the migrations itself, reading them as text with a PHP
reader written in PHP: no Laravel, Composer, `vendor/` or database, and no
trust, so it is quick and works on every revision.

- Migrations run in file-name order, as `php artisan migrate` runs them. Each
  file's migration class (an anonymous `return new class extends Migration` or a
  named one) has its `up()` applied; its `$connection` and properties with
  literal values are read, and calls to its own methods followed.
- **Schema builder**: `Schema::create`, `table`, `drop`, `dropIfExists`,
  `rename` and `dropColumns`, on `Schema::connection(...)`'s connection when it
  names one; `withoutForeignKeyConstraints` runs its callback, and
  `defaultStringLength` sets `string`'s default length.
- **Conditions**: `Schema::hasTable`, `hasColumn`, `hasColumns` and `hasIndex`
  (by name or columns, and of the type its third argument names) are evaluated
  against the tables so far, with `!`, `&&` and `||`, and with arguments by
  position or name. In a Blueprint callback they ask of the table as it was
  before the callback, as Laravel runs the callback before changing the table. A
  `return` ends the `up()` or callback it is in, however deeply nested.
- **Blueprint**: Laravel 11's column methods with their default arguments and
  column names (`id`, `timestamps`, `softDeletes`, `rememberToken`, `morphs`,
  `uuid`, `ulid`, `foreignId` and the rest), column modifiers (`nullable`,
  `default`, `useCurrent`, `unsigned`, `autoIncrement`, `primary`, `unique`,
  `index`, `comment`, `after`, `first`, `change`, ...), foreign keys
  (`constrained`, `foreignIdFor`, `foreign()->references()->on()` and their
  actions), index commands named as `Blueprint::createIndexName` names them, and
  the drops and renames of columns, indexes, keys and the table (keys to a
  renamed table or column follow it). A `->change()` replaces the column's
  definition, as Laravel 11 does.
- **Schema dumps**: `database/schema/<connection>-schema.sql` (the default
  connection's, as `config/database.php` names it, when there are several) is
  read first: `CREATE TABLE` with its columns, keys and indexes, `CREATE INDEX`,
  `ALTER TABLE ... ADD`, and pg_dump's sequences that make a column
  auto-increment, with SQL types mapped to Blueprint types. MySQL's index on
  each foreign key is left out, as Laravel creates none. The rows its
  `INSERT INTO migrations` or `COPY ... migrations` add are the migrations it
  holds, which aren't applied again. Its tables are those of PostgreSQL's
  `public` schema (or the one schema they're all in); another schema's, and
  `CHECK` and other constraints it doesn't read, are listed as unresolved.

## What it can't see

Everything not applied is listed, never dropped silently:

- `metadata.unresolved`: raw SQL (`DB::statement`), a dump's statements other
  than tables, keys and indexes, computed names and arguments, conditions on
  anything but the schema, loops, and methods and modifiers it doesn't know,
  each with its `source`, `line`, `text` and `reason`; each is a diagnostic too.
- `metadata.skipped`: statements that change rows, not the schema
  (`DB::table(...)->insert(...)`).
- A table no migration read creates is shown with only the changes read, its
  data `external: true`.

## What the extraction contains

- `table`: `table:users`, `table:apps/helpdesk/users` for an application in
  `apps/helpdesk`, `table:@analytics/events` on the `analytics` connection.
  Data: `database` (the connection, or null), `application`, `external`, and the
  table's `comment`, `engine`, `charset` and `collation` when set.
- `column`: `column:users/email`. Data: `table`, `type` (the Blueprint type with
  its arguments, `unsigned` integers named as their `unsigned*` methods:
  `string(255)`, `unsignedBigInteger`, `decimal(8, 2)`), `blueprintType`,
  `nullable`, `primaryKey`, `autoIncrement`, `unsigned`, `hasDefault`, `default`
  (`defaultExpression` when it is SQL, such as `CURRENT_TIMESTAMP`) and
  modifiers such as `comment`, `onUpdate` and `virtualAs`.
- `constraint`: `constraint:users/unique/users_email_unique`,
  `constraint:posts/foreign-key/posts_user_id_foreign`, and
  `constraint:tag_ticket/primary-key/primary` for a composite primary key (a
  one-column key is its column's `primaryKey`). Data: `table`, `type`
  (`primary-key`, `unique`, `index`, `fulltext`, `spatial` or `foreign-key`),
  `columns`, `databaseName`, and a foreign key's `target`, `references`,
  `onDelete` and `onUpdate`.
- Relationships: `contains` (table to column and constraint), `constrains`
  (constraint to column), `references` (foreign key to table) and `foreign-key`
  (column to the column it references).
- `metadata`: `framework` (`laravel`), `authority`, `applications` (each one's
  `path`, `dump` and its `migrations`, each `applied` or held by the dump),
  `unresolved`, `skipped` and `limitations`.

## Parts

Everything it extracts is the public PHP library
[`githubnext/projections-laravel`](../sdk-php/laravel/README.md), and its
extraction is that library's default composition of stages
(`laravel-schema/files`, `laravel-schema/apply` and `laravel-schema/tables`),
which reads each application's schema dump and migrations, applies them, and
draws the tables. The built-in's program,
[`cmd/laravel-schema/main.php`](../sdk-php/cmd/laravel-schema/main.php), runs it
as a custom extractor composing its own conventions on top would:

```php
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;

LaravelSchema::run(LaravelSchema::defaults(...));
```

`src/lib.rs` is the descriptor, the relevance hints and the program `doctor`
checks, and runs the program through the interim bridge
[`php-runtime`](../php-runtime/README.md), with the machine's PHP
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
A revision without a Laravel application's migrations or dump has no schema,
which it says without running PHP, finding the applications as the library does
(a test fixture's application isn't one) with the library's rules in Rust
([`php-support`](../php-support/README.md)). `projections explore` finds them
with the same rules before anything runs, and a test runs both copies over the
same layouts.

The released executable embeds the PHP SDK, the library and the program in
`helpers/php-extractors/`.

## Extending

A `Blueprint::macro` of your own, such as `$table->auditColumns()` for who
created and last changed a row or `$table->money('total')` for an amount in your
precision, is listed as unresolved, and its columns are missing: only running
the application would define it. Teach the reader the macro instead, as the PHP
a call to it stands for with the Blueprint as `$table`, given to the apply stage
(`LaravelSchema::applyStage($macros)`) in place of the built-in's. The extension
is a custom extractor: a small PHP program that runs the library's `run` with
the default composition and your apply stage. It draws every table, column and
key the built-in draws, under the same IDs, plus what your macros add, at the
call's line:

```php
<?php

require __DIR__ . '/vendor/autoload.php';

use GitHubNext\Projections\Laravel\CannotExpandException;
use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\MacroCall;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;
use GitHubNext\Projections\Laravel\Schema\Options;

// `$table->money('total')` is a decimal in the team's precision, never negative.
$macros = (new Macros())->define('money', new Macro(static function (MacroCall $call): string {
    $name = $call->text(0, 'name') ?? throw new CannotExpandException("money takes the column's name");

    return "\$table->decimal('{$name}', 12, 2)->unsigned();";
}));

LaravelSchema::run(static fn (Options $options) => LaravelSchema::defaults($options)
    ->replace(LaravelSchema::STAGE_APPLY, LaravelSchema::applyStage($macros)));
```

```json
{
  "id": "schema",
  "extractor": {
    "command": ["php", "tools/schema/extract.php"],
    "sources": ["tools/schema"],
    "linkFree": ["macos", "windows"]
  },
  "renderer": "database"
}
```

The [library's README](../sdk-php/laravel/README.md) describes the core (the
`Schema`, `State` and `Table`, `Macros` and what a macro is given), the stages,
and the complete example its extension conformance test runs.

## Tests

```sh
npm run tools -- test projections-extractor-laravel-schema
```

`tests/fixtures/helpdesk` is a synthetic Laravel 11 helpdesk's migrations at two
revisions, and `tests/fixtures/squashed` an application whose early migrations
were squashed into a MySQL schema dump. They run with the machine's PHP:

- `tests/output.rs` pins the extraction (or failure) and diagnostics for each
  fixture and input in `tests/fixtures/goldens`, byte for byte, with its
  entities and relationships in order of ID, and checks it warns of nothing.
- `tests/schema.rs` checks the tables, columns and keys of each fixture, and
  pins the `database` renderer's `laravel-helpdesk` scenario fixtures, the
  helpdesk's extractions.
- `tests/git_objects.rs` extracts a commit read from Git objects, and its
  extraction is the golden's; a `php` in the repository's working tree never
  runs.

Regenerate the goldens and scenario fixtures with
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-laravel-schema`.
The library's own tests, its extension conformance test among them, run with the
PHP SDK's: `npm run tools -- test packages/extractors/sdk-php`.
