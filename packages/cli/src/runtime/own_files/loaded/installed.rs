//! Where Node finds the packages the extractor's code imports, and those they depend on.

use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

use serde_json::Value;

use crate::runtime::constants::MOST_READ_MANIFESTS;

/// The fields of a package's manifest naming the packages it may import.
const DEPENDENCY_FIELDS: [&str; 3] = ["dependencies", "optionalDependencies", "peerDependencies"];

/// Where `imported`, the packages imported by name from a directory, and every package they depend on, are installed,
/// as Node finds each, followed through any link. `None` when there are more manifests than are read.
pub(super) fn dependencies(imported: Vec<(PathBuf, String)>) -> Option<BTreeSet<PathBuf>> {
    let mut packages = BTreeSet::new();
    let mut pending = imported;
    while let Some((from, name)) = pending.pop() {
        let Some(package) = installed(&from, &name) else {
            continue;
        };
        if !packages.insert(package.clone()) {
            continue;
        }
        if packages.len() > MOST_READ_MANIFESTS {
            return None;
        }
        let Some(manifest) = fs::read(package.join("package.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            continue;
        };
        let depended = DEPENDENCY_FIELDS
            .iter()
            .filter_map(|field| manifest[*field].as_object())
            .flat_map(|dependencies| dependencies.keys());
        pending.extend(depended.map(|dependency| (package.clone(), dependency.clone())));
    }
    Some(packages)
}

/// Where Node finds the package `name` imported from the directory `from`: the first `node_modules` holding it, in
/// that directory or above it, followed through any link.
fn installed(from: &Path, name: &str) -> Option<PathBuf> {
    from.ancestors()
        .map(|directory| directory.join("node_modules").join(name))
        .find(|package| package.join("package.json").is_file())
        .and_then(|package| fs::canonicalize(package).ok())
}
