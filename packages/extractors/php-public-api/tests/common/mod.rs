//! What the tests share: a context that runs the built-in's program with the machine's PHP.

use projections_extractor_php_public_api::ID;
use projections_extractor_sdk::{Context, repository_files, spawn_bounded, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;

/// A context for the extractor examining `root` with `inputs`, which runs its program with the PHP on `PATH`. Where PHP
/// can't read a checkout without following a link (macOS and Windows), the runner gives the built-in a copy with no
/// links in it; a fixture holds none, so it is its own.
pub fn context(root: &Path, inputs: Value) -> Context {
    let definition = json!({"id": "api", "extractor": ID, "inputs": inputs});
    let mut request = testing::request(root, definition, false);
    if !cfg!(target_os = "linux") {
        request["repository"]["linkFree"] = json!({"root": root});
    }
    let files: Vec<String> = repository_files(root)
        .unwrap()
        .into_iter()
        .filter(|file| !file.starts_with("goldens/"))
        .collect();
    let path = std::env::var("PATH").unwrap_or_default();
    Context::new(ID, request)
        .unwrap()
        .with_files(files)
        .with_environment(BTreeMap::from([("PATH".to_owned(), path)]))
        .with_tools(|call| spawn_bounded(call.argv, call.cwd, call.stdin, call.environment, call.max_stdout))
}
