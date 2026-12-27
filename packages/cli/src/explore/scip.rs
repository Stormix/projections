//! `scip-file-references` proposals read a committed index (`inputs.index`), one per `.scip` file the repository
//! tracks, and the index's document paths are relative to `inputs.root`. Explore reads the index for it: the index's
//! own directory, or the nearest one above it, under which its documents are. When none is, or the index can't be
//! read, the proposal needs `inputs.root` set.

use super::policies::{Outcome, Policy, each_file};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;

const EXTRACTOR: &str = "scip-file-references";

/// Proposed per committed index, each read from where its documents are.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).propose(|scan, matched| {
    let mut found = each_file(scan, &matched);
    locate_roots(scan.root, scan.id, &mut found, scan.listing.subjects, |file| {
        !scan.vendored.contains(file)
    });
    Outcome::of(found)
})];

/// Bytes of an index read at most: a larger one is the user's to locate.
const MAX_INDEX: u64 = 64 * 1024 * 1024;

/// Sets each of `candidates`' `inputs.root`, when `extractor` is `scip-file-references`, to the directory its index's
/// documents are relative to in the project at `root`, whose files are `files`; `listed` says whether explore lists a
/// file (documents it doesn't, such as tests, aren't looked for).
pub(super) fn locate_roots(root: &Path, extractor: &str, candidates: &mut [Value], files: &[String], listed: impl Fn(&str) -> bool) {
    if extractor != EXTRACTOR {
        return;
    }
    let project = crate::project::directory(root);
    let files: BTreeSet<&str> = files.iter().map(String::as_str).collect();
    for candidate in candidates {
        let Some(index) = candidate["definition"]["inputs"]["index"].as_str().map(str::to_owned) else {
            continue;
        };
        // The index's directory first, then each one above it, to the project's root.
        let mut directories = Vec::new();
        let mut directory = index.as_str();
        while let Some((parent, _)) = directory.rsplit_once('/') {
            directories.push(parent);
            directory = parent;
        }
        directories.push("");
        let message = match super::files::bytes(&project, &index, MAX_INDEX) {
            None => format!(
                "{index} can't be read here: set inputs.root to the directory its document paths are relative to, unless that is the repository's root"
            ),
            Some(bytes) => match projections_extractor_catalog::scip_document_root(&bytes, &directories, &files, &listed) {
                Some("") => continue,
                Some(found) => {
                    candidate["definition"]["inputs"]["root"] = json!(found);
                    continue;
                }
                None => format!(
                    "the files {index} indexes aren't under its directory or any above it: set inputs.root to the directory its document paths are relative to, or regenerate it"
                ),
            },
        };
        candidate["needs"] = json!([{"kind": "configuration", "message": message}]);
    }
}
