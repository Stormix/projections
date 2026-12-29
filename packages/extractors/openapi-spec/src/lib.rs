//! OpenAPI: the HTTP API a committed OpenAPI 3.x or Swagger 2.0 document
//! describes, read statically as `api/v0` declarations.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md):
//! everything it extracts is the public `projections-extractor-openapi`
//! library, and its extraction is that library's default composition,
//! `collect(cx, defaults)`, as a custom extractor that composes its own
//! conventions on top runs it. This crate only describes it.

use anyhow::Result;
use projections_extractor_openapi::script::Script;
use projections_extractor_openapi::{collect as compose, defaults};
use projections_extractor_sdk::{Access, Context, Descriptor, Determinism, Trust};
use serde_json::{Value, json};

pub const ID: &str = "openapi-spec";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "OpenAPI",
        description: "The operations, schemas, shared parameters and responses, and security schemes an OpenAPI 3.x or Swagger 2.0 document declares, read from the committed JSON or YAML",
        schema: "api/v0",
        renderer: "api",
        trust: Trust::None,
        access: Access::Files,
        determinism: Determinism::Pure,
        inputs: json!({
            "document": "Path of the OpenAPI 3.x or Swagger 2.0 document, JSON or YAML",
            "extensions": "Array of x- extension names to keep as attributes, each exact or a prefix ending in * (x-acme-*); default none",
        }),
        template_inputs: Some(json!({"document": "openapi.yaml"})),
        template_execution: None,
        // Explore keeps only the files whose top level declares `openapi: 3.x` or `swagger: "2.0"`, never a workflow.
        detects: &[
            "**/openapi.json",
            "**/openapi.yaml",
            "**/openapi.yml",
            "**/swagger.json",
            "**/swagger.yaml",
            "**/swagger.yml",
            "**/*.json",
            "**/*.yaml",
            "**/*.yml",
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

    named_or(inputs, &["document"], under(".", descriptor().detects))
}

/// The default pipeline of the `openapi` library's stages, keeping the `x-` extensions `inputs.extensions` names.
pub fn collect(cx: &Context) -> Result<Value> {
    compose(cx, defaults)
}

/// The module a Starlark script loads to compose the built-in (experimental).
pub use projections_extractor_openapi::script::SCRIPT_MODULE;

/// The pipeline `script` composes from the `openapi` library's stages, and its own (experimental).
pub fn collect_script(cx: &Context, script: &Script) -> Result<Value> {
    projections_extractor_openapi::script::collect_script(cx, script)
}
