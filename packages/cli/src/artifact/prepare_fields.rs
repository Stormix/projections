//! A definition's fields that choose what the runner prepares for it: `extractor.access`, `extractor.linkFree` and
//! `execution.prepare`.

use anyhow::{Context, Result, ensure};
use serde_json::Value;

use super::values::text;

/// Copies a command extractor's `access`, when it declares one, into its normalized form.
pub(super) fn copy_access(extractor: &Value, normalized: &mut Value) -> Result<()> {
    if let Some(value) = extractor.get("access") {
        normalized["access"] = access(value)?;
    }
    Ok(())
}

/// The operating systems `extractor.linkFree` may name.
const LINK_FREE_SYSTEMS: [&str; 3] = ["linux", "macos", "windows"];

/// Copies a command extractor's `linkFree`, when it declares it: the distinct operating systems on which the runner
/// gives it a copy of its files with no links in it.
pub(super) fn copy_link_free(extractor: &Value, normalized: &mut Value) -> Result<()> {
    let Some(value) = extractor.get("linkFree") else {
        return Ok(());
    };
    let systems = value
        .as_array()
        .context("extractor.linkFree must be an array of operating systems: linux, macos or windows")?;
    let mut seen = std::collections::BTreeSet::new();
    for system in systems {
        let system = text(system, "extractor.linkFree[]")?;
        ensure!(
            LINK_FREE_SYSTEMS.contains(&system),
            "extractor.linkFree names operating systems: linux, macos or windows, not {system}"
        );
        ensure!(seen.insert(system), "extractor.linkFree lists {system} twice");
    }
    normalized["linkFree"] = value.clone();
    Ok(())
}

/// Copies `execution.prepare`, when the definition declares it, into the normalized `execution`.
pub(super) fn copy_prepare(execution: &Value, normalized: &mut Value) -> Result<()> {
    if let Some(value) = execution.get("prepare") {
        normalized["prepare"] = prepare(value)?;
    }
    Ok(())
}

/// `extractor.access`: `files` (the command only reads the revision's files) or `checkout`.
fn access(value: &Value) -> Result<Value> {
    ensure!(
        matches!(value.as_str(), Some("files" | "checkout")),
        "extractor.access must be files (it only reads the revision's files) or checkout"
    );
    Ok(value.clone())
}

/// `execution.prepare`: the IDs of the environment's prepare steps the definition runs, at most 50 and distinct, or
/// none (`[]`). Omitted, it runs them all.
fn prepare(value: &Value) -> Result<Value> {
    let ids = value.as_array().context("execution.prepare must be an array of prepare step IDs")?;
    ensure!(ids.len() <= 50, "execution.prepare lists at most 50 prepare steps");
    let mut seen = std::collections::BTreeSet::new();
    for id in ids {
        let id = text(id, "execution.prepare[]")?;
        ensure!(
            !id.is_empty()
                && id.len() <= 100
                && id.starts_with(|first: char| first.is_ascii_alphanumeric())
                && id
                    .chars()
                    .all(|character| character.is_ascii_alphanumeric() || "._-".contains(character)),
            "execution.prepare names prepare step IDs, as environment.json declares them: {id}"
        );
        ensure!(seen.insert(id), "execution.prepare lists {id} twice");
    }
    Ok(value.clone())
}
