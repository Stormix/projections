//! Go ORM schema: the tables, columns, keys and indexes the models a Go application registers with xorm or GORM
//! declare in their struct tags, read from its source with no Go toolchain, no build and no database.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-go-orm` library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_go_orm::{defaults, extract};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub use projections_extractor_go_orm::registering_sources;

pub const ID: &str = "go-orm-schema";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Go ORM schema",
        description: "Tables, columns, keys and indexes of the xorm and GORM models a Go application registers, read from their struct tags",
        schema: "database/v0",
        renderer: "database",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "paths": "Directories or files of Go source to read models from; otherwise every .go file but tests, vendor and testdata",
            "exclude": "Directories or files of Go source not to read, such as migrations that sync snapshots of tables the models already declare",
            "inferForeignKeys": "Set false to draw only the foreign keys GORM associations declare, without those inferred from <table>_id column names; default true",
            "conventions": "How the ORM names the tables it derives, such as a prefix (naming.tables)",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["**/*.go"],
    }
}

/// Conventions are data, which reads nothing but names: none needs trust.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// Checks `inputs` when the definition loads: its conventions ([`projections_extractor_go_orm::conventions`]).
pub fn check_inputs(inputs: &Value) -> Result<(), projections_extractor_go_orm::conventions::Problems> {
    projections_extractor_go_orm::conventions::check(inputs)
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    named_or(inputs, &["paths"], under(".", &["**/*.go"]))
}

/// The default pipeline of the `go-orm` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}
