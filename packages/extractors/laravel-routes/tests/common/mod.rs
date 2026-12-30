//! What the tests share: a context that runs the built-in's program with the machine's PHP, and an extraction with its
//! entities and relationships in one order.

use projections_extractor_laravel_routes::ID;
use projections_extractor_sdk::{Context, repository_files, spawn_bounded, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;

#[allow(dead_code)]
/// A context for the extractor examining `root` with `inputs`, which runs its program with the PHP on `PATH`. Where PHP
/// can't read a checkout without following a link (macOS and Windows), the runner gives the built-in a copy with no
/// links in it; a fixture holds none, so it is its own.
pub fn context(root: &Path, inputs: Value) -> Context {
    let definition = json!({"id": "routes", "extractor": ID, "inputs": inputs});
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

/// `extraction` with its entities and relationships in order of ID, as the Engine orders them: the order its program
/// writes them in, which the Rust built-in it replaced wrote in the order it drew them.
#[allow(dead_code)]
pub fn sorted(mut extraction: Value) -> Value {
    for collection in ["entities", "relationships"] {
        if let Some(items) = extraction[collection].as_array_mut() {
            items.sort_by(|a, b| {
                let key = |item: &Value| item["id"].as_str().unwrap_or_default().encode_utf16().collect::<Vec<_>>();
                key(a).cmp(&key(b))
            });
        }
    }
    extraction
}
