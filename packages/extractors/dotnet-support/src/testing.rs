//! Support for the .NET built-ins' native suites (the `testing` feature): the facts the helper gathers for a built-in,
//! read through the orchestration its C# program compiles in, so a suite can pin the facts fixtures its library's tests
//! read. Never shipped.

use crate::{Contract, Dotnet, helper, run_assembly};
use anyhow::{Result, anyhow, ensure};
use projections_extractor_sdk::{Context, parse_json};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// The tool that writes the facts, in `sdk-dotnet`, whose `global.json` selects the SDK that builds it.
const FACTS_TOOL: &str = "test/GitHubNext.Projections.Extractors.Dotnet.Facts/GitHubNext.Projections.Extractors.Dotnet.Facts.csproj";

/// The tool's entry assembly.
const FACTS_ASSEMBLY: &str = "GitHubNext.Projections.Extractors.Dotnet.Facts.dll";

/// The facts the helper gathers for `contract`'s built-in from what `cx`'s definition names, unchecked: what its
/// program's `ReadModel` reads, before its stages draw the extraction. It builds the facts tool once per process, with
/// the `dotnet` the definition names, and runs it as [`crate::program`] runs a program.
pub fn facts(cx: &Context, contract: &Contract) -> Result<Value> {
    let executable = Dotnet::executable(cx)?;
    let tool = built(&executable)?;
    let helper = helper(cx)?;
    let kind = if contract.composition { "composition" } else { "compiler" };
    let output = run_assembly(cx, contract.id, &executable, &helper, &tool, &[contract.id, contract.schema, kind])?;
    parse_json(&output)
}

/// The facts tool's entry assembly, built once per process with `executable` into the workspace's `target`.
fn built(executable: &str) -> Result<PathBuf> {
    static BUILT: OnceLock<Result<PathBuf, String>> = OnceLock::new();
    BUILT
        .get_or_init(|| build(executable).map_err(|error| format!("{error:#}")))
        .clone()
        .map_err(|error| anyhow!(error))
}

fn build(executable: &str) -> Result<PathBuf> {
    let crate_directory = Path::new(env!("CARGO_MANIFEST_DIR"));
    let workspace = crate_directory.join("..").join("..").join("..");
    let output = workspace.join("target").join("dotnet-support-facts");
    let status = Command::new(executable)
        .current_dir(crate_directory.join("..").join("sdk-dotnet"))
        .args([
            "build",
            FACTS_TOOL,
            "--configuration",
            "Release",
            "--nologo",
            "--verbosity",
            "quiet",
            "--output",
        ])
        .arg(&output)
        .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
        .env("DOTNET_NOLOGO", "1")
        .status()?;
    ensure!(status.success(), "Building the .NET facts tool ({FACTS_TOOL}) failed: {status}");
    Ok(output.join(FACTS_ASSEMBLY))
}
