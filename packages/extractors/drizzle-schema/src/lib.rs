//! Extract database schemas from drizzle-kit migration snapshots.

use anyhow::Result;
pub use projections_extractor_drizzle::locate::{is_config, migration_root};
use projections_extractor_drizzle::{defaults, extract};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub const ID: &str = "drizzle-schema";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Drizzle schema",
        description: "Database schema from Drizzle ORM migration snapshots for PostgreSQL, MySQL and SQLite",
        schema: "database/v0",
        renderer: "database",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "out": "Migrations folder relative to the project root. Overrides `config`. By default, look for migrations and read the config's `out`",
            "config": "Config file relative to the project root. By default, look for `drizzle.config.*`",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["**/drizzle.config.*", "**/meta/_journal.json", "**/snapshot.json"],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let mut hints = named(inputs, &["out"]);
    if hints.is_empty() {
        hints.extend(named(inputs, &["config"]));
        hints.extend(under(
            ".",
            &[
                "**/drizzle.config.*",
                "**/meta/_journal.json",
                "**/meta/*_snapshot.json",
                "**/migration.sql",
                "**/snapshot.json",
            ],
        ));
    }
    hints
}

pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults())
}
