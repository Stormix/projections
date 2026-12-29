//! What the tests that run the built-in's program share: its fixtures, and a context that runs it as an extraction
//! does, on this machine's .NET runtime.

#![allow(dead_code)]

use projections_extractor_sdk::{Context, spawn_bounded, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The files under `directory`, relative to `root`, `/`-separated.
pub fn listed(root: &Path, directory: &Path, files: &mut Vec<String>) {
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            listed(root, &path, files);
        } else {
            files.push(path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"));
        }
    }
}

/// Whether the built-in's program can run here: it is published (`node packages/extractors/dotnet-support/scripts/publish.mjs`)
/// and `dotnet` on PATH has the .NET 10 runtime. Where it can't, the tests that run it are skipped, unless the native
/// .NET suites are selected (`PROJECTIONS_NATIVE_DOTNET=1` or `PROJECTIONS_NATIVE_TESTS=1`), which require it.
pub fn ready() -> bool {
    let published = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../sdk-dotnet/cmd/publish/Projections.AspireAppModel.dll")
        .is_file();
    let runtime = std::process::Command::new("dotnet")
        .arg("--list-runtimes")
        .output()
        .ok()
        .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
        .is_some_and(|runtimes| {
            runtimes.lines().any(|line| {
                line.strip_prefix("Microsoft.NETCore.App ")
                    .and_then(|version| version.split('.').next()?.parse::<u32>().ok())
                    .is_some_and(|major| major >= 10)
            })
        });
    let required = ["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]
        .iter()
        .any(|name| std::env::var(name).as_deref() == Ok("1"));
    assert!(
        !required || (published && runtime),
        "the native .NET suites need aspire-app-model's published program ({published}) and a .NET 10 runtime ({runtime})"
    );
    if !(published && runtime) {
        eprintln!("skipped: aspire-app-model's program needs publishing and a .NET 10 runtime on PATH");
    }
    published && runtime
}

/// What this process's PATH gives an extraction: `dotnet`, and Git.
pub fn path() -> BTreeMap<String, String> {
    BTreeMap::from([("PATH".to_owned(), std::env::var("PATH").unwrap_or_default())])
}

/// A context examining `root` with `inputs`, listing its files, that runs the built-in's program.
pub fn context(root: &Path, inputs: Value) -> Context {
    let mut files = vec![];
    if root.is_dir() {
        listed(root, root, &mut files);
    }
    files.sort();
    let definition = json!({"id": "app-model", "extractor": "aspire-app-model", "inputs": inputs});
    testing::Process::new(root)
        .context(root, definition)
        .with_files(files)
        .with_environment(path())
        .with_tools(|call| spawn_bounded(call.argv, call.cwd, call.stdin, call.environment, call.max_stdout))
}
