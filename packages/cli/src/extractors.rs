//! Built-in extractors. Each runs as its own process, `projections __extract
//! <id>`, through the same path as a custom extractor's command.

use crate::runtime::Runner;
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::path::Path;

pub use projections_extractor_catalog::{
    Ecosystem, IDS, Packages, Program, catalog, configuration, default_definitions, default_timeout_ms, determinism, field_phrases,
    link_free, network, noun, packages, per_file_input, programs, reads_files_only, reads_node_packages, relevance, requires_trust, scope,
    script_module, scripted, unsupported_lockfile,
};

/// When the built-in extractor a catalog entry describes needs `--trust`, in the reference docs' words
/// (`trustText` in tools/scripts/reference-docs/shared.mjs). `when-executing-tools` is conditional: whether
/// a definition runs tools depends on its inputs, so it never reads as always.
pub fn trust_requirement(descriptor: &Value) -> &'static str {
    if descriptor["trust"] == "none" {
        "no"
    } else {
        "when it runs ecosystem tools or repository code"
    }
}

/// Whether a catalog entry's definition template runs tools or repository code, and so needs `--trust`,
/// as `explore` and a sweep decide it: `does` or `doesn't` for a conditional extractor, nothing for one
/// that never needs trust.
pub fn template_trust(descriptor: &Value) -> Option<&'static str> {
    if descriptor["trust"] == "none" {
        None
    } else if requires_trust(&descriptor["template"]) {
        Some("does")
    } else {
        Some("doesn't")
    }
}

/// The hidden subcommand that runs one built-in extractor.
pub const ENTRYPOINT: &str = "__extract";

/// The argv that runs the built-in extractor `id`: this executable's extractor
/// entrypoint, given this executable's own helper configuration.
pub fn command(runner: &Runner, id: &str) -> Result<Vec<String>> {
    ensure!(
        projections_extractor_catalog::exists(id),
        "No built-in extractor is registered for {id}"
    );
    let mut argv = vec![runner.executable()?.to_string_lossy().into_owned(), ENTRYPOINT.into(), id.into()];
    // The extractor process receives only the declared environment, so this
    // executable tells its own entrypoint where its helpers are.
    if let Some(directory) = crate::assets::collector_override()? {
        argv.extend(["--helpers".into(), directory.to_string_lossy().into_owned()]);
    } else if crate::assets::embedded_helpers()
        && let Ok(cache) = crate::cache::base()
    {
        argv.extend(["--cache-dir".into(), cache.to_string_lossy().into_owned()]);
    }
    Ok(argv)
}

/// The built-in extractor a definition runs: the one it names, or the one its Starlark script composes (experimental).
pub fn builtin(definition: &Value) -> Option<&str> {
    definition["extractor"]
        .as_str()
        .or_else(|| definition["extractor"]["builtin"].as_str())
}

/// The Starlark script that composes a definition's built-in extractor, as the definition names it (experimental).
pub fn script(definition: &Value) -> Option<&str> {
    definition["extractor"]["script"].as_str()
}

/// Runs a built-in extractor on `root` and returns its normalized extraction.
pub fn collect(root: &Path, definition: &Value, runner: &Runner) -> Result<Value> {
    let id = definition["extractor"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("extractor must name a built-in extractor"))?;
    let argv = command(runner, id)?;
    let extraction = runner.run_extractor(definition, &argv, root, root)?;
    crate::engine("normalize", json!({"extraction":extraction}))
}
