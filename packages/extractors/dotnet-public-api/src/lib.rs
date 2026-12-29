//! Roslyn/.NET effective public API, compiled with the project's own SDK.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md):
//! everything it extracts is the public `GitHubNext.Projections.Extractors.PublicApi`
//! library (`packages/extractors/sdk-dotnet`), and its extraction is that library's
//! default composition, `DotnetPublicApi.Run()`, as a custom extractor that composes its
//! own conventions on top runs it. This crate only describes it and runs its prebuilt
//! program. Shares the .NET helper in `../dotnet-support`.

use anyhow::{Result, ensure};
use projections_extractor_dotnet_support::Contract;
use projections_extractor_sdk::{Context, Descriptor, Trust, array};
use serde_json::{Value, json};

pub const ID: &str = "dotnet-public-api";

const CONTRACT: Contract = Contract {
    id: ID,
    schema: "api/v0",
    composition: false,
    validate,
};

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: ".NET public API",
        description: "Roslyn/.NET effective public API",
        schema: "api/v0",
        renderer: "api",
        trust: Trust::WhenExecutingTools,
        access: projections_extractor_sdk::Access::Checkout,
        determinism: projections_extractor_sdk::Determinism::Environmental,
        inputs: json!({"project":"Project path to compile","dotnet":"The dotnet executable path, not a shell command; default dotnet on PATH","snapshot":"Pre-exported graph-backed API state","framework":"Target framework","configuration":"Build configuration; default Release"}),
        template_inputs: Some(json!({"project":"src/App/App.csproj"})),
        template_execution: Some(json!({"environment": ["HOME", "USERPROFILE", "DOTNET_ROOT", "NUGET_PACKAGES"]})),
        detects: &["**/*.csproj"],
    }
}

pub fn requires_trust(inputs: &Value) -> bool {
    projections_extractor_dotnet_support::requires_trust(inputs)
}

/// What its tools reach over the network with `inputs`: NuGet feeds, which `dotnet build` (and the helper's own
/// build) restores from, unless it reads a snapshot.
pub fn network(inputs: &Value) -> Option<projections_extractor_sdk::Network> {
    requires_trust(inputs).then_some(
        projections_extractor_sdk::Network::registry("NuGet feeds (dotnet build)")
            .without_offline_mode(Some(projections_extractor_sdk::OFFLINE_FROM_SNAPSHOT)),
    )
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let snapshot = named(inputs, &["snapshot"]);
    if !snapshot.is_empty() {
        return snapshot;
    }
    let directory = path(inputs, "project").map_or_else(|| ".".to_owned(), |project| parent(&project));
    let mut hints = under(&directory, &["**/*.cs", "**/*.csproj"]);
    hints.extend(under(".", &["**/Directory.Build.props", "**/Directory.Packages.props"]));
    hints
}

/// The built-in's program (`packages/extractors/sdk-dotnet/cmd/dotnet-public-api`), which composes
/// `GitHubNext.Projections.Extractors.PublicApi`'s `DotnetPublicApi.Defaults()`. Interim, as the bridge that runs it is
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: &str = "Projections.DotnetPublicApi.dll";

/// The extraction its program draws, or a pre-exported snapshot as it is.
pub fn collect(cx: &Context) -> Result<Value> {
    projections_extractor_dotnet_support::program(cx, &CONTRACT, PROGRAM)
}

fn validate(value: &Value) -> Result<()> {
    for node in array(&value["entities"], "entities")? {
        ensure!(
            node["data"]["signature"].is_string(),
            "Every .NET API node must have `data.signature`"
        );
    }
    Ok(())
}
