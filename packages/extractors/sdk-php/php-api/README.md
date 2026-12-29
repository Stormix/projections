---
description: "A Composer package's public API for Projections extractors: the core of php-public-api, public so a team composes its own conventions on top"
---

# PHP API for Projections extractors

`githubnext/projections-php-api`, the namespace `GitHubNext\Projections\PhpApi`,
is the core of the [`php-public-api`](../../php-public-api/README.md) built-in,
public so a team can encode its own conventions on top of it rather than fork
it. The built-in is its default composition, run by the built-in's program
([`cmd/php-public-api/main.php`](../cmd/php-public-api/main.php)):

```php
use GitHubNext\Projections\PhpApi\PublicApi;

PublicApi::run(PublicApi::defaults(...));
```

An extension is a custom extractor in PHP: the same composition with stages of
its own, run as an extractor process by `run`:

```php
PublicApi::run(static fn (Options $options) => PublicApi::defaults($options)->after(PublicApi::STAGE_PARSE, $stableOnly));
```

It needs PHP 8.3 or newer and the extensions every PHP build has, as the
[PHP extractor SDK](../README.md), `githubnext/projections-php`, which it uses,
does ([why](../README.md#why-it-is-built-this-way)). Neither is on Packagist
yet: until they are, the CLI bundles both to run the built-in
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
Without Composer, require the SDK's `autoload.php` and then this directory's,
which loads the library's classes from `src/` as Composer's autoloader does.

It reads PHP as text and never runs it, so neither PHP's `tokenizer` nor the
package's code is needed.

## The core

- `Composer` reads `composer.json`: the directories and files its `autoload`
  names (`psr-4`, `psr-0`, `classmap`, `files`), less `exclude-from-classmap`,
  `autoload-dev`'s paths and directories that ship no code (`vendor`, `tests`,
  `Tests`, `test`, `node_modules`, hidden ones), as `sources`, and the
  directories they are in (`sourceRoots`). `projections explore` applies the
  same rules in Rust ([`php-api`](../../php-api/README.md)), and a test runs
  both over the same layouts. `JsonReader` reads the manifest strictly, saying
  where one that isn't JSON goes wrong.
- `Parse\Lexer` splits a file into tokens: inline HTML skipped, comments dropped
  but the doc comment before a token kept on it, strings, heredocs and nowdocs
  whole, qualified names as one token. A file that isn't UTF-8 is read with each
  bad sequence replaced, as PHP reads source as bytes.
- `Parse\Parser` reads a file's declarations from its tokens: namespaces
  (`namespace A;` and braced), classes, interfaces, traits and enums with their
  members, functions and namespace constants, including those inside a control
  block (`if (! function_exists('collect')) { … }`). Bodies are skipped
  balanced, unread. `Declaration`, `ClassLike`, `Method`, `Property`,
  `ClassConstant`, `EnumCase`, `FunctionDeclaration`, `NamespaceConstant`,
  `Parameter`, `Modifiers` and `Doc` hold what it read.
- `Parse\Printer` writes a run of tokens (a type, a default, a value, an
  attribute) as normalized text, so reformatting changes nothing.
- `Emit\Builder` decides what is public and writes the `api/v0` entities, and
  `Emit\Writer` their signatures, contract facts and deprecation.

## The stages

`Api` is what the stages share: the package's root and manifest, its sources,
each source's declarations (`parsed`), what couldn't be read (`unresolved`), and
the entities, relationships and metadata the last stage writes. Each stage is
made by its factory, given its part of `Options`, the definition's inputs read
once (`Options::read`):

| Stage                         | Factory                                         | What it does                                                           |
| ----------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------- |
| `php-public-api/manifest`     | `PublicApi::manifest($options->root)`           | Reads `composer.json` and the sources it autoloads                     |
| `php-public-api/parse`        | `PublicApi::parse()`                            | Reads each source's declarations; one that can't be read is unresolved |
| `php-public-api/declarations` | `PublicApi::declarations($options->namespaces)` | Writes the public declarations in the namespaces as `api/v0`           |

A stage of your own between `parse` and `declarations` reads and changes
`$api->parsed`. `Api::retain($keep)` keeps the declarations `$keep` accepts,
given each one's `Declared` (its name, line, doc comment tags and attributes),
and a class left out takes its members with it.
`PublicApi::extract($request, $compose)` is the extraction as a function of the
request, and `PublicApi::run($compose)` runs it as an extractor process.

## Extending

The [`php-public-api` README](../../php-public-api/README.md#extending) shows an
extension: a team's `#[Experimental]` attribute, whose declarations it leaves
out. `tests/ExtendTest.php` is that example, the extension conformance test: it
composes the convention on top of `PublicApi::defaults` through the public
library alone, and checks that everything else is the built-in's.

## Tests

`php -n tests/run.php` in the PHP SDK's directory runs the SDK's tests and this
library's (`npm run tools -- test packages/extractors/sdk-php`), without
PHPUnit. They read the built-in's fixtures
(`packages/extractors/php-public-api/tests/fixtures`) on every platform: a
fixture holds no links, so a test gives it as its own copy with no links in it.
