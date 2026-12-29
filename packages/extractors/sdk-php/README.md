---
description: The PHP extractor SDK (PHP 8.3 or later, PHP's bundled extensions alone), its conformance driver and tests, the Composer package githubnext/projections-php
---

# The PHP extractor SDK

`githubnext/projections-php`, the extractor SDK for PHP, is being built in
slices ([#1787](https://github.com/githubnext/projections/issues/1787), the plan
in [extractor SDKs](../../../docs/design/proposals/extractor-sdks.md)). It needs
**PHP 8.3 or later**, the oldest PHP the PHP project supports from 2027 (8.2's
security support ends on 31 December 2026), and only the extensions every PHP
build has (`json`, `pcre`, `hash`, `standard`, `SPL`): it installs nothing else.
It passes every tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/php.yaml`; the cases PHP rules out are declared in
[`gaps.json`](../../schemas/fixtures/sdk/gaps.json)), and its API is
[the PHP extractor SDK reference](../../../docs/reference/php-extractor-sdk.md).
It isn't published yet. Why it is built this way is
[decision 0086](../../../.decisions/0086-php-sdk-bundled-extensions-alone.md).

```php
<?php

require __DIR__ . '/vendor/autoload.php';

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Extractor\Schema\Entity;
use GitHubNext\Projections\Extractor\Schema\Extraction;

Extractor::run(function (Request $request): Extraction {
    $entities = [];
    foreach ($request->files() as $path) {
        if (basename($path) === 'composer.json') {
            $entities[] = new Entity(id: "package:{$path}", kind: 'package', label: $path);
        }
    }

    return new Extraction(entities: $entities);
});
```

`Extractor::run` reads the request on stdin, runs the extractor and publishes
its extraction where the runner asked for it: in the request's result file, else
on stdout. It finishes the extraction first: its items checked and listed in
order of ID, the subject's presence filled in, the warnings `Request::warn`
reported beside it. An extractor may return its extraction's fields as an array
instead, its entities and relationships listed or keyed by ID, each an `Entity`
or `Relationship` or an array of its fields. PHP's own warnings and notices go
to stderr, the run's log, never to stdout.

An error the extractor doesn't catch is reported in the SDK's words alone: a
pull request or CI artifact shows which stage failed, how a tool `Request::run`
ran ended, or the error's class, never its message, which can hold a tool's
output or a secret. The whole error, with its previous ones and its stack, goes
to stderr, the run's log. To share why it failed, throw
`Extractor::fail('No composer.json in the project')`, in your own words, or opt
in to sharing your errors' messages with
`Extractor::run($extract, Summaries::Messages)`
([decision 0034](../../../.decisions/0034-failure-summaries-are-the-sdks-words.md)).

## What it has

| Namespace                                  | What                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GitHubNext\Projections\Extractor`         | `Extractor` (`run`, `runWith`, `fail`, `log`, `normalize`), `Request` (the accessors, `files`, `readBytes`, `readText`, the subject's anchors, `warn`, `finish`, `run` for tools, `estimateTokens`), `Diagnostic`, `Pipeline`, `Stage`, `Basis`, `Generations`, `Tokens`, `CanonicalJson`, `ExactNumber`, `Written` (an `api/v0` written form), `Contract` |
| `GitHubNext\Projections\Extractor\Testing` | `Fixtures::request` (a request for a fixture directory), `Golden::match` (golden files), `Preservation::compose` (an extension keeps the built-in's items)                                                                                                                                                                                                 |
| `GitHubNext\Projections\Extractor\Schema`  | The protocol's types, generated: `Extraction`, `Entity`, `Relationship`, `Evidence`, the request's `Request` and the rest, each a readonly class with `fromJson` and `jsonSerialize`                                                                                                                                                                       |
| `GitHubNext\Projections\Extractor\Domains` | Per domain schema, a factory per kind (`Database::column($id, $label, $data)`) and, in its own namespace, each kind's `data` (`Database\ColumnData`)                                                                                                                                                                                                       |

The types are generated by `tools/sdkgen` from the published schemas and the SDK
contract, and are read leniently: a field a type doesn't know is ignored, and a
field it can't read as its type is absent. JSON objects are `\stdClass`, as
`json_decode` gives them, so `{}` and `[]` stay apart; an array you give for one
is written as an object unless it is a list, and an empty one as `{}` where the
schema says an object (`data`, `metadata`).

A number past JavaScript's safe-integer range in an item's `data` or the
`metadata` (an `int` outside ±(2^53 − 1), an integer-valued `float` such as
`1e308`, or an `ExactNumber`) is written as an
[exact number](../../../docs/contracts/extractions.md#exact-numbers),
`{"exactNumber": "9223372036854775807"}`, and a real object that looks like one
is escaped with `~`: `Request::encode` does both, so an extractor never builds
the form. PHP's `int` is 64-bit, so hold a larger integer (a `uint64`, a 128-bit
ID) as `ExactNumber::integer('18446744073709551615')`. `Generations` reads a
replayed value's exact numbers back as an `int`, a `float` or an `ExactNumber`
(for a double's text no `float` holds, such as `1e+400`).

A tool runs from an argument list, never through a shell, after `--trust`, with
the base environment and the variables the definition grants:
`$request->run('composer', ['show', '--format=json'], purpose: 'Listing the packages')`.
Its stdout is bounded by the definition's `execution.maxOutputBytes` and the end
of its stderr is kept; a failure is a `ToolException`.

## Reading the revision

`$request->files()` lists the project's files: the runner's listing, a commit's
tree read from Git's objects, or the revision on disk.
`$request->readBytes('composer.json')` and `readText` read one of them: within
the repository and its declared scope, only the revision's own files, and never
through a symbolic link. PHP can't open a file relative to a held directory, so
a read checks each component without following it, opens the file by its path,
and reads it only when Linux says the file it opened is at that path, and it is
the file it checked, still linked: a component swapped for a link in between
leads to a file at another path, and the read is refused. Only Linux tells PHP
where a file it opened is, so on macOS and Windows a read from disk fails
closed, unless the runner gives a copy with no links in it: declare those
systems in the definition's `extractor.linkFree`
([a copy with no links in it](../../../docs/runner/link-free.md)), and the SDK
reads the revision's files from `repository.linkFree.root`, by their paths, on
every platform. A revision the runner gives as Git objects reads everywhere.

```json
"extractor": {"command": ["php", "extract.php"], "access": "files", "linkFree": ["macos", "windows"]}
```

## Generated values and tokens

`Basis::of(['source' => $text, 'model' => $model])` records what a value was
generated from, and
`Generations::read($request)->generate($path, $basis, $produce)` reuses the
value the runner's store holds for it, as every SDK does.
`$request->estimateTokens($text)` estimates a model's tokens with the estimator
version the definition's `tokens` names; `Tokens::estimate($text, '1')` with a
version of your own.

## Installing

Every release attaches the SDK as a Composer package,
`githubnext-projections-php-<version>.zip`, with its `.sha256`, until it
publishes to Packagist
([Packagist publishing](../../../docs/maintainers/packagist-publishing.md)). Put
the zip in a directory of your project and add it as an `artifact` repository
(Composer reads one with PHP's `zip` extension):

```json
{
  "repositories": [{"type": "artifact", "url": "composer-packages/"}],
  "require": {"githubnext/projections-php": "VERSION"}
}
```

`VERSION` is the exact version of the release that runs your extractor, a
prerelease's (`0.13.0-rc.1`) too, which Composer's default `minimum-stability`
would leave out of a range like `*`.

Without the `zip` extension, unzip it and add the directory as a `path`
repository instead. Without Composer, require its `autoload.php`, which loads
its classes from `src/` as Composer's autoloader does. The zip in the directory
should be the one of the Projections release that runs your extractor.

## Developing it

Nothing to install but PHP. From the repository's root:

```sh
npm run tools -- test packages/extractors/sdk-php   # its tests: php -n tests/run.php
npm run tools -- check --only php                   # every file through php -l
node tools/scripts/sdk-conformance.mjs --sdk php     # the shared conformance cases
node tools/sdkgen/sdkgen.mjs                         # regenerate the contract and types
```

`conformance/driver.php` is the SDK's conformance driver, and `tests/run.php`
its own test runner, without PHPUnit. Neither ships in the package.
