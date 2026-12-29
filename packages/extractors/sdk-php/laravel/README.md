---
description: "Laravel for Projections extractors: the core of laravel-schema, public so a team composes its own schema conventions on top"
---

# Laravel for Projections extractors

`githubnext/projections-laravel`, the namespace
`GitHubNext\Projections\Laravel`, is the core of the Laravel built-ins, public
so a team can encode its own conventions on top of them rather than fork them.
`Laravel\Schema` is the [`laravel-schema`](../../laravel-schema/README.md)
built-in, its default composition, run by the built-in's program
([`cmd/laravel-schema/main.php`](../cmd/laravel-schema/main.php)):

```php
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;

LaravelSchema::run(LaravelSchema::defaults(...));
```

An extension is a custom extractor in PHP: the same composition with stages of
its own, run as an extractor process by `run`:

```php
LaravelSchema::run(static fn (Options $options) => LaravelSchema::defaults($options)
    ->replace(LaravelSchema::STAGE_APPLY, LaravelSchema::applyStage($macros)));
```

It needs PHP 8.3 or newer and the extensions every PHP build has, as the
[PHP extractor SDK](../README.md), `githubnext/projections-php`, which it uses,
does ([why](../README.md#why-it-is-built-this-way)). Neither is on Packagist
yet: until they are, the CLI bundles both to run the built-in
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
Without Composer, require the SDK's `autoload.php` and then this directory's,
which loads the library's classes from `src/` as Composer's autoloader does.

It reads PHP and SQL as text and never runs them: no Laravel, Composer,
`vendor/` or database is needed, nor PHP's `tokenizer`.

## The core

- `Php` reads PHP without running it: `Php\Lexer` splits a file into tokens and
  `Php\Parser` reads its statements and expressions with PHP's operator
  precedence; a statement it can't read is `Php\StmtKind::Unparsed`, spanning to
  its end, rather than failing the file. `Php\Scope::literal` evaluates what a
  migration writes as data (strings, numbers, booleans, `null`, arrays,
  `Foo::class`, `__DIR__`, `.` concatenation and variables bound to literals),
  and `Php\Chain` reads a call chain (`$table->string('email')->unique()`) and
  binds its arguments to parameters as PHP does. It is a port of the Rust reader
  [`php-support`](../../php-support/README.md), which `projections explore` and
  the `laravel-routes` built-in use.
- `Applications::find` finds the Laravel applications in a list of files: each
  directory whose `composer.json` requires `laravel/framework` and that has
  `artisan`, route files or migrations, outside `vendor/`, test, fixture and
  build directories. `Str` gives a word's plural and singular, and names a
  model's table and foreign key, as Laravel's `Str` helpers and Eloquent's
  defaults do. `projections explore` finds applications with `php-support`'s
  copy, in Rust, before anything runs, and a test
  (`php-support/tests/agreement.rs`) runs both copies over the same layouts and
  words.
- `Macros` are the team's `Blueprint::macro`s, by exact name. A Blueprint method
  Laravel doesn't have is looked up there; a `Macro` returns the PHP a call to
  it stands for, with the Blueprint as `$table`
  (`$table->decimal('total', 12, 2);`), given the call's `MacroCall`: its
  `name`, and each argument's PHP source (`arguments`), name when passed by name
  (`names`) and literal value (`literals`). `argument($index, $name)` and
  `text($index, $name)` bind a parameter as PHP does, by name or else by
  position. That PHP is applied to the call's table, and what it adds is at the
  call's line. A macro that throws `CannotExpandException`, PHP the reader can't
  parse, a call that spreads its arguments, or a call chained after a macro is
  listed as unresolved, with why.
- `Schema\Schema::applied($application, $macros)` applies an `Application` (its
  directory, `root`, its schema `dump` and its `migrations`, each a path and its
  contents): its dump, then its migrations in file-name order (those the dump
  holds aren't applied again), to the `State` a new database would have. It
  returns an `Applied`: the application's `root` and `dump` path, its `state`
  and the `migrations` it read. The `State` has its `tables` (each `Table` with
  its `columns`, `indexes`, `foreignKeys`, `options` and `origin`), the
  statements not applied (`unresolved`), those `skipped` because they change
  rows, and `notes`.
- `Schema\Files::defaultConnection($config)` reads the default connection
  `config/database.php` names; `Schema\Builder::tableId` and
  `Schema\Columns::shownType` name a table's entity and a column's type as the
  extraction does. `Schema\Dump\Dump::read` reads a schema dump.

## The stages

`Schema\Schema` is what the stages share: the request, the `applications` read,
the `states` applied (each an `Applied`, so a stage that filters or reorders
them keeps each with its own application), the `entities`, `relationships` and
more `metadata`. Each stage is made by its factory, given its part of
`Schema\Options`, the definition's inputs read once (`Options::read`);
`LaravelSchema::defaults($options)` is, in order:

| Stage                   | Factory                                                                        | What it does                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `laravel-schema/files`  | `LaravelSchema::files($options->application, $options->paths, $options->dump)` | Reads each application's schema dump and migrations (`inputs.application`, `paths` and `dump`, else each found). |
| `laravel-schema/apply`  | `LaravelSchema::applyStage($macros)`                                           | Applies each application's dump and migrations with the team's macros; the built-in's has none.                  |
| `laravel-schema/tables` | `LaravelSchema::tables()`                                                      | Draws each application's tables, columns, indexes and foreign keys.                                              |

No stage reads the inputs while it runs. The files stage checks what it's given
as the inputs are checked, before it reads anything.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the apply stage with your macros; change
the tables applied after `apply`; change or add to entities after `tables`.
Items an extension adds use an ID prefix of its own, never the built-in's
(`table:`, `column:`, `constraint:`).
`LaravelSchema::extract($request, $compose)` is the extraction as a function of
the request, and `LaravelSchema::run($compose)` runs it as an extractor process.

## Extending

A team's `Blueprint::macro`s are macros of its own. The apply stage made with
these teaches the reader two: `$table->auditColumns()` records who created and
last changed a row, and `$table->money($name)` is an amount in the team's
precision, never negative. A second stage leaves out the tables of Laravel
Telescope, the team's debugging tool. Without them both macro calls are
unresolved, their columns are missing, and the tooling tables are listed:

```php
<?php

require __DIR__ . '/vendor/autoload.php';

use GitHubNext\Projections\Extractor\Stage;
use GitHubNext\Projections\Laravel\CannotExpandException;
use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\MacroCall;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;
use GitHubNext\Projections\Laravel\Schema\Options;
use GitHubNext\Projections\Laravel\Schema\Schema;
use GitHubNext\Projections\Laravel\Schema\Table;

$macros = (new Macros())
    ->define('auditColumns', new Macro(static fn (): string => "\$table->foreignId('created_by')->nullable()->constrained('users');\n"
        . "\$table->foreignId('updated_by')->nullable()->constrained('users');"))
    ->define('money', new Macro(static function (MacroCall $call): string {
        $name = $call->text(0, 'name') ?? throw new CannotExpandException("money takes the column's name");

        return "\$table->decimal('{$name}', 12, 2)->unsigned();";
    }));

$withoutTooling = new Stage('without-tooling', static function (Schema $schema): void {
    foreach ($schema->states as $applied) {
        $applied->state->tables = array_values(array_filter(
            $applied->state->tables,
            static fn (Table $table): bool => !str_starts_with($table->name, 'telescope_'),
        ));
    }
});

LaravelSchema::run(static fn (Options $options) => LaravelSchema::defaults($options)
    ->replace(LaravelSchema::STAGE_APPLY, LaravelSchema::applyStage($macros))
    ->after(LaravelSchema::STAGE_APPLY, $withoutTooling));
```

`tests/ExtendTest.php` is that example, the built-in's extension conformance
test: it composes these stages on top of `LaravelSchema::defaults` through the
public library alone, and checks that every table, column and key the built-in
draws is there, unchanged, beside the macros' columns.

## Tests

`php -n tests/run.php` in the PHP SDK's directory runs the SDK's tests and this
library's (`npm run tools -- test packages/extractors/sdk-php`), without
PHPUnit. They read the built-in's fixtures
(`packages/extractors/laravel-schema/tests/fixtures`) on every platform: a
fixture holds no links, so a test gives it as its own copy with no links in it.
The built-in's output, pinned on its fixtures, is
[`laravel-schema`](../../laravel-schema/README.md#tests)' tests.
