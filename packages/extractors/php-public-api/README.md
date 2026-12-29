---
description: "A Composer package's public API, read statically without running its code (php-public-api)"
---

# PHP public API — `php-public-api`

The public namespaces and declarations of a Composer package, read statically:
`composer.json`'s `autoload` says which files, and a tokenizer and declaration
parser written in PHP read them as text, without running them. The user guide is
[its page](../../../docs/builtins/extractors/php-public-api.md).

```json
{
  "extractor": "php-public-api",
  "renderer": "api",
  "inputs": { "root": "packages/billing", "namespaces": ["Acme\\Billing"] }
}
```

<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `root` | The package's directory, holding `composer.json`; default the repository root |
| `namespaces` | Namespaces to read (`Acme\\Ledger`), each with the namespaces inside it; default every namespace the package autoloads |

## Requirements

- **PHP 8.3 or newer on `PATH`**, outside the examined repository. It runs the
  built-in's program with PHP's built-in extensions alone (`php -n`, without
  php.ini); nothing is installed, and a `php` the repository holds is passed
  over. A revision without the package's `composer.json` needs no PHP.
- **No `--trust`.** PHP runs only the built-in's own program, which reads the
  package's sources as text and runs none of them.
- **macOS and Windows** read the working tree from a copy with no links in it:
  PHP can't tell a file it opened from one a link led to there, so the runner
  copies the files the built-in may read (its scope's, at most 50,000 files and
  the copy limit's bytes, 256 MiB by default; narrow a larger one with
  `execution.scope`) into a private directory, opening each without following a
  link ([a copy with no links in it](../../../docs/runner/link-free.md)). A link
  the copy leaves out is named among the extraction's limitations. Linux, and a
  commit read from Git objects, read the revision directly.

## Parts

Everything it extracts is the public PHP library
[`githubnext/projections-php-api`](../sdk-php/php-api/README.md), and its
extraction is that library's default composition of stages
(`php-public-api/manifest`, `php-public-api/parse` and
`php-public-api/declarations`), which reads `composer.json` and the sources it
autoloads, reads each one's declarations, and writes the public ones. The
built-in's program,
[`cmd/php-public-api/main.php`](../sdk-php/cmd/php-public-api/main.php), runs it
as a custom extractor composing its own conventions on top would:

```php
use GitHubNext\Projections\PhpApi\PublicApi;

PublicApi::run(PublicApi::defaults(...));
```

`src/lib.rs` is the descriptor, the relevance hints and the program `doctor`
checks, and runs the program through the interim bridge
[`php-runtime`](../php-runtime/README.md), with the machine's PHP
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
A revision without the package's `composer.json` has no API, which it says
without running PHP. `projections explore` reads `composer.json` with the same
autoload rules before anything runs, in Rust
([`php-api`](../php-api/README.md)), and a test runs both copies over the same
layouts.

The released executable embeds the PHP SDK, the library and the program in
`helpers/php-extractors/`.

## Extending

Teams mark API their compatibility promise doesn't cover in ways PHP doesn't: an
attribute of their own (`#[Experimental]`), a doc comment tag the built-in
doesn't read (`@experimental`), a naming convention. The built-in shows all of
it as API. Add the convention as a stage of your own after `parse`, over the
library's default composition: each parsed declaration's `Declared` holds its
name, its doc comment's tags and its attributes, and `Api::retain` leaves out
the ones your markers say aren't API, with a class's members going with it. The
extension is a custom extractor: a small PHP program that runs the library's
`run` with the default composition and your stage. Every other declaration is
the built-in's, under the same ID:

```php
<?php

require __DIR__ . '/vendor/autoload.php';

use GitHubNext\Projections\Extractor\Stage;
use GitHubNext\Projections\PhpApi\Api;
use GitHubNext\Projections\PhpApi\Declared;
use GitHubNext\Projections\PhpApi\Options;
use GitHubNext\Projections\PhpApi\PublicApi;

$experimental = static fn (Declared $declared): bool => [] !== array_filter(
    $declared->attributes,
    static fn (string $attribute): bool => str_starts_with(ltrim(substr($attribute, 2), '\\'), 'Experimental'),
);
$stableOnly = new Stage('stable-only', static fn (Api $api) => $api->retain(static fn (Declared $declared): bool => !$experimental($declared)));

PublicApi::run(static fn (Options $options) => PublicApi::defaults($options)->after(PublicApi::STAGE_PARSE, $stableOnly));
```

```json
{
  "id": "api",
  "extractor": {
    "command": ["php", "tools/api/extract.php"],
    "sources": ["tools/api"],
    "linkFree": ["macos", "windows"]
  },
  "renderer": "api"
}
```

The [library's README](../sdk-php/php-api/README.md) describes the core (the
`Api`, the parsed declarations and `retain`), the stages, and the example its
extension conformance test runs.

## Contract facts

Each declaration carries `data.contract`, its
[language-neutral contract facts](../../../docs/reference/schemas/api.md#contract):
its `declaration` and PHP's `term` (`namespace`, `class`, `interface`, `trait`,
`enum`, `case`, `method`, `property`, `class constant`, `constant`, `function`),
`signatures` (each parameter's type, default, `variadic` and `passing: ref` for
`&`), `static`, `abstract` (abstract classes and methods, and every interface
method), `sealed` (`final` classes, methods and constants, and enums),
`readonly` (readonly properties, a readonly class's properties, constants and
cases), a property's `access` (`private(set)` and readonly leave out `write`),
`type`, `value`, an enum's `underlying` backing type, `supertypes` from
`extends` and `implements`, and `attributes`, each PHP attribute as written
(`#[\Deprecated('Use post() instead', since: '2.0')]`). PHP's own facts are in
`native`: `traits` (the traits a class uses), `readonly` (a readonly class),
`promoted` (a property promoted from a constructor parameter) and `api` (a
PHPDoc `@api` tag). A deprecated declaration (`@deprecated` or `#[\Deprecated]`)
also has `data.deprecated`, why in words (the tag's text, else the attribute's
message, else `yes`), which the api renderer draws in its UI font rather than as
code.

## Tests

`tests/fixtures/ledgerkit/{v1,v2}` is a PSR-4 library two releases apart, with
`autoload.files` helpers in braced namespaces and a `function_exists` guard, an
`@api` class using a trait, promoted constructor properties, a final readonly
class, a backed enum, interfaces, an abstract class, an `@internal` class and
method, private members, a typed constant, asymmetric visibility, a DNF type, a
long constant value and an `autoload-dev` test suite. v2 makes breaking changes
(a required parameter, a nullable return, a removed method, an interface method)
and compatible ones (an optional parameter, a method, an enum case, a class, a
deprecation). `tests/fixtures/broken` has a file that can't be read. They run
with the machine's PHP:

- `tests/output.rs` pins the extraction, or the failure, and the warnings for
  every fixture and input, byte for byte, in `tests/fixtures/goldens`.
  Regenerate them with
  `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-php-public-api`.
- `tests/api.rs` pins the api renderer's PHP scenario
  (`packages/renderers/api/fixtures/php-{before,after}.json`), `ledgerkit`'s
  extraction.
- `tests/git_objects.rs` extracts a commit read from Git objects, and its
  extraction is the golden's; a `php` in the repository's working tree never
  runs.

The library's own tests, its extension conformance test among them, run with the
PHP SDK's: `npm run tools -- test packages/extractors/sdk-php`.
