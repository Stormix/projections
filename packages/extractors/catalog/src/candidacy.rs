//! Each built-in extractor's candidacy rules, by extractor: what it accepts and how it selects its inputs, for callers
//! that propose definitions without running it (`projections explore`). They are the extractor's own rules, exposed by
//! its crate, so a caller calls them rather than restating them and can't drift from the extractor.

pub use projections_extractor_drizzle_schema::{is_config as is_drizzle_config, migration_root as drizzle_migrations};
/// Which Go a module needs, and what to do when the `go` the Go built-ins run is older: they run it with
/// `GOTOOLCHAIN=local`, so it never switches toolchains by itself.
pub use projections_extractor_go_support::toolchain as go_toolchain;
/// Whether a GraphQL file defines or extends part of a schema, rather than holding only operations and fragments, which
/// `graphql-schema` reads.
pub use projections_extractor_graphql_schema::declares_schema as declares_graphql_schema;
/// Whether a YAML file declares a Kubernetes object, which `kubernetes-resources` needs one to.
pub use projections_extractor_kubernetes_resources::declares_object as declares_kubernetes_object;
/// What a Helm chart's `charts/` directory lacks of the dependencies it lists, which `kubernetes-resources` builds with
/// `helm dependency build`, fetching them only with `--remote`.
pub use projections_extractor_kubernetes_resources::{
    ChartAdvice, ChartDependency, ChartNeeds, chart_advice, chart_advice_without_fetching, chart_needs,
};
/// Which MCP servers `mcp-server` can start without asking anyone: a project that depends on an MCP SDK or publishes a
/// server manifest, and the stdio entry points that run its own code.
pub use projections_extractor_mcp::detect as mcp_server;
/// Which files the NestJS route reader reads: the TypeScript source discovery finds.
pub mod nestjs_routes {
    pub use projections_extractor_nestjs_routes::{discovered_source, source_file};
}
/// Which `java` `jpa-schema` runs its program with, never one inside the repository, so a caller asks the same one.
pub use projections_extractor_java_support::{machine_java as jpa_schema_java, machine_path as jpa_schema_path};
/// Whether `jpa-schema`'s extraction of a definition over a project's files starts its program, and so needs Java.
pub use projections_extractor_jpa_schema::starts_java as jpa_schema_starts_java;
/// The application a `mix.exs` names, as `mix-dependencies` reads it: `None` for an umbrella's.
pub use projections_extractor_mix_dependencies::application as mix_application;
/// How `php-public-api` reads a Composer package's sources from `composer.json`, and tells a library from an
/// application.
pub use projections_extractor_php_public_api::composer as php_public_api;
/// The directories (`""` or ending in `/`) of the Laravel applications among `files`: each whose composer.json requires
/// laravel/framework and that has `artisan`, route files or migrations, outside vendored, test and fixture directories,
/// as `laravel-schema` and `laravel-routes` find them. Explore proposes those extractors only for files in one.
pub use projections_extractor_php_support::laravel::applications as laravel_applications;
/// Whether a schema opts into Prisma 8, which `prisma-schema` reads from its committed contract.json and explore
/// doesn't propose yet.
pub use projections_extractor_prisma_schema::is_prisma_8;
/// Which interpreter `python-public-api` runs, never one inside the repository, so a caller asks the same one.
pub use projections_extractor_python_api::interpreter as python_interpreter;
/// How `python-public-api` finds the packages a project publishes from its `pyproject.toml`.
pub use projections_extractor_python_api::layout as python_public_api;
/// The modules `python-public-api` reads of one package it finds: stubs in their sources' place, without the
/// subpackages its build backend doesn't ship.
pub use projections_extractor_python_api::modules::modules as python_public_api_modules;
/// The Python a project requires, which `python-public-api`'s interpreter must be at least to parse it.
pub use projections_extractor_python_api::requires as python_requires;
/// Whether a project's root `setup.py` or `setup.cfg` lists dependencies or extras `python-dependencies` reads, or
/// names ones it can't read statically. Explore proposes it for one that does.
pub use projections_extractor_python_dependencies::setuptools_lists_dependencies as python_setuptools_dependencies;
/// The `packages` a project's `setup.py` passes to `setup()`, read without running it. `python-public-api` doesn't read
/// them, so explore doesn't propose it for them, but says they are there.
pub use projections_extractor_python_packages::setuptools::{Packages as SetupPyPackages, packages as setup_py_packages};
/// Whether a file's text is a `projections.scenarios` document, which `renderer-scenarios` reads: another file named
/// `scenarios.json` (a test suite's own) it leaves out, extracting nothing from it.
pub use projections_extractor_renderer_scenarios::declares_document as declares_renderer_scenarios;
/// The one `schema.sql` `sql-schema` reads when inputs name no schema or migrations and it finds nothing else to read.
pub use projections_extractor_sql_schema::discovered_schema;
/// The one sqlc configuration `sql-schema` reads its schema and its dialect (`engine`) from, when inputs name none.
pub use projections_extractor_sql_schema::sqlc_config;
/// The migration directories `sql-schema` can't choose between without `inputs.migrations` or `inputs.schema`: with
/// two or more, every extraction fails until one is named.
pub use projections_extractor_sql_schema::unchosen_migrations;
/// The `schema.sql` files `sql-schema` can't choose between without `inputs.schema` or `inputs.migrations`: with two
/// or more, every extraction fails until one is named.
pub use projections_extractor_sql_schema::unchosen_schemas;
/// How `typescript-public-api` reads a package's public API from `package.json`.
pub use projections_extractor_typescript_public_api::manifest as typescript_public_api;
/// The workspace lockfiles that require an explicit package manager before extraction can select one.
pub use projections_extractor_workspace_dependencies::unchosen_package_manager as workspace_unchosen_package_manager;
