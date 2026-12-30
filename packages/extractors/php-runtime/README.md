---
description: "Interim: the bridge from a Rust built-in to its PHP extractor, until the PHP extractors publish to Packagist"
---

# PHP runtime

`projections-extractor-php-runtime` is shared by the PHP built-ins; it registers
no extractor itself. It is interim
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)):
it is deleted when the PHP extractors publish to Packagist and move out of the
CLI.

The PHP built-ins are each a program of their own,
[`sdk-php/cmd/<id>/main.php`](../sdk-php/README.md), that runs its library's
default composition as a team's own extractor runs it. Its Rust crate describes
it and runs the program with `run`:

```rust
const PROGRAM: Program = Program {
    id: "php-public-api",
    libraries: &["php-api"],
    schema: "api/v0",
    validate,
};

projections_extractor_php_runtime::run(cx, &PROGRAM)
```

`run` runs the program with the machine's PHP, without php.ini
(`php -n -d memory_limit=-1`), so only PHP's built-in extensions load and
nothing a machine's configuration enables writes to its output, with the request
on stdin and the revision's files listed for it. The environment is the
extractor's, with the variables the definition grants. Its warnings are the
extractor's, a failure it reports is the extractor's failure, in its words, and
its extraction is read again here, so its numbers are written as a Rust built-in
writes them, and checked against its schema and `validate`.

## Requirements

- PHP 8.3 or newer on `PATH`, outside the examined repository: `php`, found as
  the Python built-ins find their Python
  ([`python-support`](../python-support/README.md)'s lookup). One the repository
  holds or links to is passed over, since the repository controls what it runs.
  Nothing is installed.
- Nothing else. A distribution of Projections ships the PHP SDK, the built-ins'
  libraries and their programs (`helpers/php-extractors`); a source checkout
  runs them from `packages/extractors/sdk-php`.
- On macOS and Windows, PHP can't read a checkout without following links, so
  each PHP built-in declares those systems in the catalog (`LINK_FREE`), and the
  runner gives it a copy with no links in it
  ([a copy with no links in it](../../../docs/runner/link-free.md)), which the
  PHP SDK reads.

## Tests

The built-ins' own tests run their programs through `run` with the machine's
PHP: `cargo test -p projections-extractor-php-public-api`.
