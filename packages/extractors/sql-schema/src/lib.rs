//! The `sql-schema` built-in: [`projections_extractor_sql_ddl`]'s default pipeline of stages, which a team composes
//! its own schema conventions on top of (see that library).

use anyhow::Result;
use projections_extractor_sdk::{Context, Descriptor, Trust};
/// The one `schema.sql` it reads when the definition names no schema or migrations and it finds nothing else to read.
pub use projections_extractor_sql_ddl::discovered_schema;
/// The one sqlc configuration whose `engine` chooses the dialect when the definition sets none.
pub use projections_extractor_sql_ddl::sqlc_config;
/// The migration directories it can't choose between when the definition names no schema or migrations, so that every
/// extraction fails asking for `inputs.migrations`.
pub use projections_extractor_sql_ddl::unchosen_migrations;
/// The `schema.sql` files it can't choose between when the definition names no schema or migrations, so that every
/// extraction fails asking for `inputs.schema`.
pub use projections_extractor_sql_ddl::unchosen_schemas;
use projections_extractor_sql_ddl::{defaults, extract};
use serde_json::{Value, json};

pub const ID: &str = "sql-schema";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "SQL schema",
        description: "The tables a schema written in SQL declares, or its migrations build: columns, keys, indexes, checks, foreign keys, views and enums",
        schema: "database/v0",
        renderer: "database",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "schema": "Schema files to read, or globs of them; otherwise an SSDT project's files, the schema.sql beside a Reylo Migrate project's reylo.lock, or the repository's one schema.sql when it has no migration directory",
            "migrations": "Migration directories to replay in order; otherwise the repository's one migrations or migration directory",
            "layout": "How the migrations are named and run: flyway, golang-migrate, dbmate, goose, liquibase, atlas, dbup, reylo or numbered; otherwise detected from the files",
            "dialect": "postgresql, mysql, sqlite, sqlserver or oracle; otherwise sqlc's engine, or detected from the files' syntax",
            "exclude": "Globs of more table names to leave out, beside the migration tools' bookkeeping tables",
            "types": "Type names the database has that the files don't declare (an extension's, say), so columns of them aren't reported as of an unknown type",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &[
            "**/schema.sql",
            "**/migrations/*.sql",
            "**/migration/*.sql",
            "**/sqlc.yaml",
            "**/sqlc.yml",
            "**/sqlc.json",
            "**/*.sqlproj",
        ],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    // What it may read without inputs: any SQL file (sqlc and SSDT name files anywhere), and what decides which and in
    // what order.
    const AUTOMATIC: [&str; 7] = [
        "**/*.sql",
        "**/atlas.sum",
        "**/reylo.lock",
        "**/*.sqlproj",
        "**/sqlc.yaml",
        "**/sqlc.yml",
        "**/sqlc.json",
    ];
    // A hint naming a directory holds everything in it; a Reylo Migrate directory's order is the lock beside it.
    let migrations = named(inputs, &["migrations"]);
    let locks = migrations.iter().flat_map(|directory| under(&parent(directory), &["reylo.lock"]));
    let hints: Vec<String> = globs(inputs, &["schema"])
        .into_iter()
        .chain(migrations.iter().cloned())
        .chain(locks)
        .collect();
    match hints.is_empty() {
        true => AUTOMATIC.iter().map(|pattern| (*pattern).to_owned()).collect(),
        false => hints,
    }
}

pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}

/// The module a Starlark script loads to compose the built-in (experimental).
pub use projections_extractor_sql_ddl::scripting::SCRIPT_MODULE;

/// The pipeline `script` composes from the `sql-ddl` library's stages, and its own (experimental).
pub fn collect_script(cx: &Context, script: &projections_extractor_sql_ddl::scripting::Script) -> Result<Value> {
    projections_extractor_sql_ddl::scripting::collect_script(cx, script)
}
