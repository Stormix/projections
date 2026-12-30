# laravel-routes' differential corpus

What the Rust `laravel-routing` library wrote, before `laravel-routes` moved to
PHP (#1972), for inputs that use every feature its router reads. The PHP
library's `RoutesCorpusTest`
(`packages/extractors/sdk-php/laravel/tests/RoutesCorpusTest.php`) runs every
case and checks it writes the same.

Three JSON Lines files hold it, one item per line:

- `apps.jsonl`: the files of 16 synthetic Laravel applications, each line one
  file's `app`, `path` and exact `contents`. They use verbs, actions, groups and
  their array form, every route modifier and `where*` helper, resources with
  every option and modifier, singletons, patterns, middleware declarations,
  `withRouting` with every argument, `withMiddleware`, a `RouteServiceProvider`
  and `Kernel`, PSR-4 class constants, conditions, loops, includes, unknown
  `Route::` methods, Unicode, CRLF and byte-order-mark sources, unparsable files
  and malformed `composer.json`, and a monorepo whose `vendor/` and
  `node_modules/` applications are left out. The test writes each application
  to a scratch directory and reads it there.
- `cases.jsonl`: 36 runs, each application with `{}` and
  `{"application": "."}`, and the monorepo with four more inputs. Each line is
  the case's `name`, `app` and `inputs`, the extraction the Rust reader wrote
  (`rust`), and the lines it wrote to the run's log (`log`).
- `truncations.jsonl`: 2,634 runs, each with `{}` and `{"application": "."}`:
  one application with one `file` cut at `at` bytes (every 5 to 23 bytes, so
  every parse-error path is reached), from the largest route file,
  registration, provider, kernel and class-constant files. Each line keeps the
  first 16 hex digits of the SHA-256 of the Rust reader's extraction
  (`extraction`), in its canonical form, and its `log`: the full extractions
  would be about 170 MB. In 6 the Rust reader panicked (`"rust": "panicked"`):
  a file that ends right after a statement's header or keyword, before its body.
  There the PHP read stage fails, with the `failure` given.

An extraction is compared in its canonical form, `RouteCorpus::canonical`: its
entities and relationships in order of ID (UTF-16 code units, the Engine's
order, which the PHP SDK writes and the Rust SDK didn't), each object's members
in byte order, written by PHP's JSON pretty printer. Everything else in it is as
written.

The outputs were captured from commit `cc0561c72` (the Rust `laravel-routing`
crate, unchanged until #1972 removed it) by a test in `laravel-routes/tests`
that ran `collect` over each case, as `tests/output.rs` does
(`testing::context(root, {"id": "routes", "extractor": "laravel-routes", "inputs": ...})`
with the root's `repository_files`), writing each extraction with
`serde_json::to_string_pretty` (or the panic) and `cx.diagnostics()`.
