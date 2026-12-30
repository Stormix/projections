---
section: behaviour-changes
---

- **`laravel-routes` needs PHP 8.3 or newer on `PATH`** (#1972). It is now written in PHP, on the PHP extractor SDK, and the CLI runs its program with the machine's `php` (`php -n`, PHP's built-in extensions alone), outside the repository; install PHP where it runs, as `projections doctor` says. A revision without route files or a routing registration still needs no PHP, and it still needs no `--trust`: it reads the route files as text and runs none of them. On macOS and Windows it reads the working tree from a copy with no links in it, which the runner makes in a private directory: a scope over 50,000 files or 256 MiB (`PROJECTIONS_MAX_COPY_BYTES`) fails, saying to narrow it with `execution.scope`, and a link the copy leaves out is named among the extraction's limitations. Its extraction is the same as before, IDs included; Linux, and a commit read from Git objects, read the revision as before. See `docs/builtins/extractors/laravel-routes.md`.
