//! Terraform infrastructure: the infrastructure a revision's Terraform plan leaves behind, from `terraform show -json`.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-terraform-plan` library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_sdk::{Context, Descriptor, Trust};
use projections_extractor_terraform_plan::{defaults, extract};
use serde_json::{Value, json};

pub use projections_extractor_terraform_plan::VOCABULARY;

pub const ID: &str = "terraform-infrastructure";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Terraform infrastructure",
        description: "Terraform resources, modules and references, with each resource's planned action",
        schema: "architecture/v0",
        renderer: "infrastructure",
        trust: Trust::WhenExecutingTools,
        access: projections_extractor_sdk::Access::Checkout,
        determinism: projections_extractor_sdk::Determinism::Environmental,
        inputs: json!({
            "planJsonPath":"Pre-exported `terraform show -json` of a saved plan (or of the state); read without running Terraform",
            "planPath":"Saved binary plan, read with `terraform show -json` (requires --trust)",
            "directory":"Terraform working directory to plan when neither file is given, which asks the providers' cloud APIs and the state backend, a live service (requires --trust and execution.network: true; default: the repository root)",
            "planArguments":"Extra `terraform plan` arguments, for example [\"-var-file=prod.tfvars\"]",
            "terraformPath":"Terraform (or OpenTofu) executable; default `terraform`"
        }),
        template_inputs: Some(json!({"planJsonPath":".projections/inputs/terraform.json"})),
        template_execution: None,
        detects: &["*.tf", "**/*.tf"],
    }
}

pub fn requires_trust(inputs: &Value) -> bool {
    inputs.get("planJsonPath").is_none()
}

/// What its tools reach over the network with `inputs`: planning a directory asks the providers' cloud APIs and the
/// state backend, a live service; reading a plan reaches nothing.
pub fn network(inputs: &Value) -> Option<projections_extractor_sdk::Network> {
    use projections_extractor_sdk::{Network, NetworkKind, Offline};
    (inputs.get("planJsonPath").is_none() && inputs.get("planPath").is_none()).then_some(Network {
        reaches: "the providers' cloud APIs and the state backend (terraform plan)",
        kind: NetworkKind::LiveService,
        offline: Offline::Unavailable(Some("read a saved plan with planJsonPath or planPath")),
        remote_only: false,
    })
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let plan = named(inputs, &["planJsonPath", "planPath"]);
    if plan.is_empty() {
        under_input(inputs, "directory", &["**/*.tf", "**/*.tfvars", ".terraform.lock.hcl"])
    } else {
        plan
    }
}

/// The programs this extractor runs with `inputs`, which `projections doctor` and `explore` check are installed.
pub fn programs(inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    // A pre-exported plan is read without Terraform; a saved plan or a directory runs it.
    if inputs.get("planJsonPath").is_some() {
        return Vec::new();
    }
    vec![projections_extractor_sdk::Program::named(
        inputs,
        "terraformPath",
        "terraform",
        "install Terraform (https://developer.hashicorp.com/terraform/install) or OpenTofu",
    )]
}

/// The default pipeline of the `terraform-plan` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}
