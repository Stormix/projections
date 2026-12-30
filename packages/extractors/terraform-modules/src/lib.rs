//! Terraform modules: the resources, data sources, module calls, variables, outputs and locals a repository's
//! Terraform modules declare in `.tf` files, and the references between them, read without a plan.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-terraform-configuration` library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_sdk::{Access, Context, Descriptor, Determinism, Trust};
use projections_extractor_terraform_configuration::{defaults, extract};
use serde_json::{Value, json};

pub use projections_extractor_terraform_configuration::{VOCABULARY, configures_root};

pub const ID: &str = "terraform-modules";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Terraform modules",
        description: "Resources, data sources, module calls, variables, outputs and locals that a repository's Terraform modules declare, and the references between them, read from .tf files without a plan",
        schema: "architecture/v0",
        renderer: "infrastructure",
        trust: Trust::None,
        access: Access::Files,
        determinism: Determinism::Pure,
        inputs: json!({
            "include":"Array of globs selecting .tf files to read; default every .tf file. Each directory with a selected file is a module",
            "exclude":"Array of globs to skip, in addition to .terraform directories"
        }),
        template_inputs: None,
        template_execution: None,
        // Explore proposes it only when no directory is a root configuration a plan can run in.
        detects: &["*.tf", "**/*.tf"],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let include = globs(inputs, &["include"]);
    if include.is_empty() { under(".", &["**/*.tf"]) } else { include }
}

/// The default pipeline of the `terraform-configuration` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}

/// The module a Starlark script loads to compose the built-in (experimental).
pub use projections_extractor_terraform_configuration::script::SCRIPT_MODULE;

/// The pipeline `script` composes from the `terraform-configuration` library's stages, and its own (experimental).
pub fn collect_script(cx: &Context, script: &projections_extractor_terraform_configuration::script::Script) -> Result<Value> {
    projections_extractor_terraform_configuration::script::collect_script(cx, script)
}
