//! How the text names a comparison's sides.

use super::printable;
use crate::runtime::short;
use serde_json::Value;

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

/// Describes a saved extraction's revision, such as "commit 1a2b3c4d5e6f", [`printable`].
pub fn revision(document: &Value) -> String {
    let revision = &document["provenance"]["revision"];
    let commit = printable(&short(text(&revision["commit"]))).into_owned();
    if revision["kind"] == "working-tree" {
        if revision["dirty"] == true {
            format!("the working tree (uncommitted changes on {commit})")
        } else {
            format!("the working tree (no changes from {commit})")
        }
    } else {
        format!("commit {commit}")
    }
}

/// [`revision`], and the CI run whose artifact it is when it was imported rather than extracted here:
/// `commit 1a2b3c4d5e6f (CI run 42)`.
pub(super) fn sourced(document: &Value) -> String {
    match document["provenance"]["execution"]["ci"]["run"].as_u64() {
        Some(run) => format!("{} (CI run {run})", revision(document)),
        None => revision(document),
    }
}

/// A side of a comparison read from a file (`compare --before-extraction`):
/// the file as given, and the commit it was extracted from when the extraction
/// records one, such as "before.json (extracted from commit 1a2b3c4d5e6f)",
/// [`printable`]. Extractor output supplied with `-p` records only the
/// definition's revision, so it is named by its file alone.
pub fn saved_side(file: &str, document: &Value) -> String {
    printable(&named_side(file, document)).into_owned()
}

/// [`saved_side`], as the file and the document name it.
fn named_side(file: &str, document: &Value) -> String {
    let provenance = &document["provenance"];
    let supplied = provenance["limitations"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|limitation| text(limitation).starts_with("Supplied as extractor output"));
    let revision = &provenance["revision"];
    let commit = short(text(&revision["commit"]));
    if supplied {
        format!("{file} (extractor output)")
    } else if commit.is_empty() {
        file.to_owned()
    } else if revision["kind"] != "working-tree" {
        format!("{file} (extracted from commit {commit})")
    } else if revision["dirty"] == true {
        format!("{file} (extracted from uncommitted changes on {commit})")
    } else {
        format!("{file} (extracted from the working tree at {commit})")
    }
}
