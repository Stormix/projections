---
description: "The Composer autoload rules projections explore reads a PHP package with"
---

# PHP API

`projections-extractor-php-api` holds the rules `projections explore` reads a
Composer package's `composer.json` with, before anything runs: which PHP files
its `autoload` ships (`composer::sources`: `psr-4`, `psr-0`, `classmap` and
`files`, less `exclude-from-classmap`, `autoload-dev`'s paths and directories
that ship no code), whether it is a library at all (`composer::classify`: a
`type: project`, or a Laravel application's `artisan` beside an untyped
manifest, is an application) and the directories it reads
(`composer::source_roots`). The catalog's `candidacy` calls them.

The [`php-public-api`](../php-public-api/README.md) built-in itself is the PHP
library [`githubnext/projections-php-api`](../sdk-php/php-api/README.md), which
has its own copy of these rules. `tests/agreement.rs` runs both copies over the
same layouts and manifests with the machine's PHP, and fails when they differ.
