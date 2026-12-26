//! Prisma schema: the tables, columns, keys, indexes, relations and enums a Prisma schema declares, parsed without
//! Node, Prisma or a database.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-prisma` library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_prisma::{defaults, extract};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub use projections_extractor_prisma::{database_type, is_prisma_8};

pub const ID: &str = "prisma-schema";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Prisma schema",
        description: "Prisma data model: tables, columns, keys, indexes, relations and enums",
        schema: "database/v0",
        renderer: "database",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({"schema":"Prisma schema file or folder; otherwise discovers .prisma files","schemas":"Multiple schema files or folders","snapshot":"Pre-exported effective schema","conventions":"Data fields from documentation tags or CEL hooks (fields)"}),
        template_inputs: None,
        template_execution: None,
        detects: &["*.prisma", "**/*.prisma"],
    }
}

/// Conventions are data and CEL hooks, which read nothing but the schema: none needs trust.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// Checks `inputs` when the definition loads: its conventions ([`projections_extractor_prisma::conventions`]).
pub fn check_inputs(inputs: &Value) -> Result<(), projections_extractor_prisma::conventions::Problems> {
    projections_extractor_prisma::conventions::check(inputs)
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    if inputs.get("snapshot").is_some() {
        return named(inputs, &["snapshot"]);
    }
    let schemas = named(inputs, &["schema", "schemas"]);
    if schemas.is_empty() {
        return under(".", &["**/*.prisma", "**/*.json"]);
    }
    let mut hints = schemas.clone();
    hints.extend(
        schemas
            .iter()
            .filter_map(|path| path.strip_suffix(".prisma").map(|stem| format!("{stem}.json"))),
    );
    hints.push("**/contract.json".to_owned());
    hints
}

/// The default pipeline of the `prisma` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_contract_files_are_relevant_with_and_without_schema_selection() {
        let default = relevance(&json!({}));
        assert!(default.contains(&"**/*.json".to_owned()));
        let selected = relevance(&json!({"schema": "prisma/custom.prisma"}));
        assert!(selected.contains(&"prisma/custom.prisma".to_owned()));
        assert!(selected.contains(&"prisma/custom.json".to_owned()));
        assert!(selected.contains(&"**/contract.json".to_owned()));
        let folder = relevance(&json!({"schemas": ["prisma"]}));
        assert!(folder.contains(&"prisma".to_owned()));
        assert!(folder.contains(&"**/contract.json".to_owned()));
        let paths = relevance(&json!({"schemas": ["schema.prisma", "apps/[api]/db.prisma"]}));
        assert!(paths.contains(&"schema.json".to_owned()));
        assert!(paths.contains(&"apps/[[]api[]]/db.json".to_owned()));
        assert_eq!(relevance(&json!({"snapshot": "snapshot.json"})), ["snapshot.json"]);
    }
}
