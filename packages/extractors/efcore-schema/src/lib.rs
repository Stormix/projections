//! Effective EF Core model from the application's `DbContext`, found the way
//! `dotnet ef` finds it, or from an explicit factory.
//!
//! Shares the .NET helper in `../dotnet-support`.

use anyhow::{Result, ensure};
use projections_extractor_dotnet_support::Contract;
use projections_extractor_sdk::{Context, Descriptor, Trust, array};
use serde_json::{Value, json};

pub const ID: &str = "efcore-schema";

const CONTRACT: Contract = Contract {
    id: ID,
    schema: "database/v0",
    composition: true,
    validate,
};

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "EF Core schema",
        description: "Effective EF Core model",
        schema: "database/v0",
        renderer: "database",
        trust: Trust::WhenExecutingTools,
        access: projections_extractor_sdk::Access::Checkout,
        determinism: projections_extractor_sdk::Determinism::Environmental,
        inputs: json!({
            "project": "Application project path",
            "assembly": "Assembly path; default the project's build output",
            "context": "DbContext type when there are several",
            "factoryType": "Optional factory type; default design-time factories or the application's host",
            "factoryMethod": "Optional static factory method",
            "environment": "Context environment; default Development",
            "dotnet": "The dotnet executable path, not a shell command; default dotnet on PATH",
            "snapshot": "Pre-exported effective schema",
        }),
        template_inputs: Some(json!({"project":"src/App/App.csproj"})),
        template_execution: Some(json!({"environment": ["HOME", "USERPROFILE", "DOTNET_ROOT", "NUGET_PACKAGES"]})),
        detects: &["**/*.cs"],
    }
}

pub fn requires_trust(inputs: &Value) -> bool {
    projections_extractor_dotnet_support::requires_trust(inputs)
}

/// What its tools reach over the network with `inputs`: NuGet feeds, and whatever services creating the application's
/// `DbContext` reaches; a snapshot reaches nothing.
pub fn network(inputs: &Value) -> Option<projections_extractor_sdk::Network> {
    use projections_extractor_sdk::{Network, NetworkKind, Offline};
    requires_trust(inputs).then_some(Network {
        reaches: "NuGet feeds, and the services the application's startup names (it creates the application's DbContext)",
        kind: NetworkKind::Application,
        offline: Offline::Unavailable(Some(projections_extractor_sdk::OFFLINE_FROM_SNAPSHOT)),
        remote_only: false,
    })
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let snapshot = named(inputs, &["snapshot"]);
    if !snapshot.is_empty() {
        return snapshot;
    }
    // Without a project to build, it reads the assembly the inputs name.
    if inputs.get("project").is_none() {
        let assembly = named(inputs, &["assembly"]);
        if !assembly.is_empty() {
            return assembly;
        }
    }
    // Its model is the context's, built from entities that often live in other projects than the application's, so
    // the hints follow EF Core's conventions across the project rather than the application's directory.
    under(
        ".",
        &[
            "**/Migrations/**",
            "**/*DbContext*.cs",
            "**/*Context.cs",
            "**/*Configuration.cs",
            "**/*Configurations/**",
            "**/Entities/**",
            "**/Models/**",
            "**/Domain/**",
            "**/Data/**",
            "**/*.csproj",
            "**/Directory.Build.props",
            "**/Directory.Packages.props",
        ],
    )
}

/// The built-in's program (`packages/extractors/sdk-dotnet/cmd/efcore-schema`), which composes
/// `GitHubNext.Projections.Extractors.EfCore`'s `EfCoreSchema.Defaults()`. Interim, as the bridge that runs it is
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: &str = "Projections.EfCoreSchema.dll";

pub fn collect(cx: &Context) -> Result<Value> {
    projections_extractor_dotnet_support::program(cx, &CONTRACT, PROGRAM)
}

fn validate(value: &Value) -> Result<()> {
    for node in array(&value["entities"], "entities")? {
        if node["kind"] == "column" {
            ensure!(node["data"]["type"].is_string(), "Every EF Core column must have data.type");
        }
    }
    Ok(())
}
