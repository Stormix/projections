//! The scenarios document `check` renders.

use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Writes the scenarios `check` renders into `directory`: the working tree's
/// extraction and, when there is one, the comparison with HEAD under the
/// definition's comparator. Scenario paths are relative to the scenarios file,
/// so a custom comparator's file is copied beside it under its repository path,
/// and the scenario names it as `show` and `compare` do; a built-in comparator's
/// embedded file is written beside it under [`BUILTIN_DIRECTORY`]. Both scenarios present
/// as the definition does (its `presentation`: renderer options and mode), so
/// the renderer is checked as people see it. Each extraction is its own file
/// under [`EXTRACTIONS_DIRECTORY`], written once however many sides name it, so
/// the scenarios file stays small and each extraction is held to the extraction
/// file limit, never one document's share of it.
pub(super) fn write_scenarios(
    directory: &Path,
    root: &Path,
    definition: &Value,
    title: &str,
    renderer: Value,
    document: &Value,
    comparison: Option<&Value>,
) -> Result<PathBuf> {
    let working_tree = &document["extraction"];
    let working_tree_file = write_extraction(directory, WORKING_TREE_FILE, working_tree)?;
    let mut scenarios = vec![json!({"id": "working-tree", "title": "Working tree", "extraction": working_tree_file})];
    if let Some(compared) = comparison {
        let (before, after) = (&compared["before"]["extraction"], &compared["after"]["extraction"]);
        // The comparison's after side is usually the working tree's extraction itself: name its file again.
        let after_file = if after == working_tree {
            working_tree_file
        } else {
            write_extraction(directory, HEAD_AFTER_FILE, after)?
        };
        let mut scenario = json!({
            "id": "head", "title": "HEAD → working tree",
            "before": write_extraction(directory, HEAD_BEFORE_FILE, before)?, "after": after_file,
        });
        match &definition["comparator"] {
            Value::Null => {}
            declared if let Some(builtin) = crate::artifact::definition_builtin(definition) => {
                scenario["comparator"] = builtin_scenario_comparator(directory, builtin, declared)?;
            }
            declared if let Some(file) = crate::project::comparator_file(definition) => {
                let file = file.as_str();
                let copy = directory.join(file);
                if let Some(parent) = copy.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::copy(root.join(file), &copy).with_context(|| format!("The comparator file {file} is unavailable"))?;
                let mut comparator = json!({"file": file});
                if !declared["options"].is_null() {
                    comparator["options"] = declared["options"].clone();
                }
                scenario["comparator"] = comparator;
            }
            declared => scenario["comparator"] = json!({"options": declared["options"]}),
        }
        scenarios.push(scenario);
    }
    if !definition["presentation"].is_null() {
        for scenario in &mut scenarios {
            scenario["presentation"] = definition["presentation"].clone();
        }
    }
    let path = directory.join(SCENARIOS_FILE);
    fs::write(
        &path,
        serde_json::to_vec(&json!({
            "format": "projections.scenarios", "version": 0,
            "title": title, "renderer": renderer, "scenarios": scenarios,
        }))?,
    )?;
    Ok(path)
}

/// The scenarios file `check` writes.
const SCENARIOS_FILE: &str = "check.json";

/// Where, beside the scenarios file, the extractions its scenarios name are written. Comparator files end in
/// `.comparator.yaml`, so a custom comparator's copy never collides with one.
const EXTRACTIONS_DIRECTORY: &str = ".extractions";
/// The working tree's extraction, the `working-tree` scenario's and usually the `head` scenario's after side too.
const WORKING_TREE_FILE: &str = "working-tree.json";
/// HEAD's extraction, the `head` scenario's before side.
const HEAD_BEFORE_FILE: &str = "head-before.json";
/// The `head` scenario's after side, when it isn't the working tree's extraction.
const HEAD_AFTER_FILE: &str = "head-after.json";

/// Writes `extraction` to `name` under [`EXTRACTIONS_DIRECTORY`] and returns the path a scenario names it by.
fn write_extraction(directory: &Path, name: &str, extraction: &Value) -> Result<String> {
    let file = format!("{EXTRACTIONS_DIRECTORY}/{name}");
    let path = directory.join(&file);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, serde_json::to_vec(extraction)?)?;
    Ok(file)
}

/// Where, beside the scenarios file, a built-in comparator's embedded file is written: a directory no repository path
/// starts with, so it never collides with a custom comparator's copy.
const BUILTIN_DIRECTORY: &str = ".builtin-comparators";

/// A scenario's comparator for a built-in comparator: scenarios name comparator files, so its embedded file is
/// written beside the scenarios and named, with the definition's options.
fn builtin_scenario_comparator(directory: &Path, builtin: &crate::artifact::BuiltinComparator, declared: &Value) -> Result<Value> {
    let file = format!("{BUILTIN_DIRECTORY}/{}.comparator.yaml", builtin.id);
    let copy = directory.join(&file);
    if let Some(parent) = copy.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&copy, builtin.rules)?;
    let mut comparator = json!({"file": file});
    if !declared["options"].is_null() {
        comparator["options"] = declared["options"].clone();
    }
    Ok(comparator)
}
