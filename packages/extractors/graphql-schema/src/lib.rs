//! GraphQL schema: the types, fields, arguments and directives committed GraphQL SDL files define, read statically as
//! `api/v0` declarations.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-graphql` library, and its extraction is that library's default composition,
//! `collect(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_graphql::{DEFAULT_PATHS, collect as compose, defaults};
use projections_extractor_sdk::{Access, Context, Descriptor, Determinism, Trust};
use serde_json::{Value, json};

pub use projections_extractor_graphql::declares_schema;

pub const ID: &str = "graphql-schema";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "GraphQL schema",
        description: "The types, fields, arguments, enum values and directives a GraphQL schema declares, read from its committed SDL files, extensions folded in",
        schema: "api/v0",
        renderer: "api",
        trust: Trust::None,
        access: Access::Files,
        determinism: Determinism::Pure,
        inputs: json!({
            "paths": "Array of globs selecting the SDL files that make up the schema; default every .graphql, .graphqls and .gql file. Files with only operations or fragments are skipped",
            "exclude": "Array of globs to skip",
        }),
        template_inputs: None,
        template_execution: None,
        // Explore keeps the files that define or extend part of a schema.
        detects: &DEFAULT_PATHS,
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let paths = globs(inputs, &["paths"]);
    if paths.is_empty() { under(".", &DEFAULT_PATHS) } else { paths }
}

/// The default pipeline of the `graphql` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    compose(cx, defaults)
}

/// The module a Starlark script loads to compose the built-in (experimental).
pub use projections_extractor_graphql::script::SCRIPT_MODULE;

/// The pipeline `script` composes from the `graphql` library's stages, and its own (experimental).
pub fn collect_script(cx: &Context, script: &projections_extractor_graphql::script::Script) -> Result<Value> {
    projections_extractor_graphql::script::collect_script(cx, script)
}
