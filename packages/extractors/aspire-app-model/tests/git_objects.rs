//! aspire-app-model reads a commit from Git objects, with nothing on disk, as the runner gives a built-in that declares
//! `access: files` a commit (`repository.mode` `git-objects`), such as a comparison's base revision or one a proposal's
//! scope reads an AppHost in: its extraction is the one it writes for the same files in a directory, pinned in
//! `tests/fixtures/goldens`. It runs the built-in's program, so it runs where the program is published and a .NET 10
//! runtime is on PATH, and always with the native .NET suites.

mod common;

use common::{fixtures, ready};
use projections_extractor_aspire_app_model::{ID, collect};
use projections_extractor_sdk::{Context, spawn_bounded, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(root)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

/// A fresh directory under the workspace's target directory.
fn scratch(name: &str) -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/aspire-app-model-git-objects")
        .join(format!("{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    projections_extractor_sdk::canonical(&root).unwrap()
}

/// A repository whose one commit holds `fixture`, and its tree. Its working tree is then emptied, so nothing could be
/// read from disk.
fn committed(name: &str, fixture: &Path) -> (PathBuf, String) {
    let root = scratch(name);
    git(&root, &["init", "-q"]);
    copy(fixture, &root);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "fixture"]);
    let tree = git(&root, &["rev-parse", "HEAD^{tree}"]);
    for entry in fs::read_dir(&root).unwrap() {
        let entry = entry.unwrap();
        if entry.file_name() != ".git" {
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                fs::remove_dir_all(path).unwrap();
            } else {
                fs::remove_file(path).unwrap();
            }
        }
    }
    (root, tree)
}

/// What the runner gives the built-in for the commit `tree` of the repository at `root`, read from Git objects, with
/// `path` as its PATH.
fn objects(root: &Path, tree: &str, inputs: Value, path: String) -> Context {
    let request = json!({
        "protocolVersion": 0,
        "projection": {"id": "app-model", "definition": {"id": "app-model", "extractor": ID, "inputs": inputs}},
        "repository": {
            "mode": "git-objects",
            "git": {"directory": root.join(".git"), "tree": tree},
            "revision": {"kind": "commit", "ref": "0".repeat(40), "commit": "0".repeat(40), "dirty": false},
        },
        "capabilities": {"trusted": false, "network": false},
    });
    Context::new(ID, request)
        .unwrap()
        .with_environment(BTreeMap::from([("PATH".to_owned(), path)]))
        .with_tools(|call| spawn_bounded(call.argv, call.cwd, call.stdin, call.environment, call.max_stdout))
}

fn golden(name: &str) -> Value {
    let text = fs::read_to_string(fixtures().join("goldens").join(format!("{name}.json"))).unwrap();
    serde_json::from_str(&text).unwrap()
}

#[test]
fn a_commit_read_from_git_objects_extracts_as_its_files_on_disk_do() {
    if !ready() {
        return;
    }
    let path = std::env::var("PATH").unwrap();
    for (fixture, name) in [
        ("shop/after", "shop-after"),
        ("file-based", "file-based"),
        ("branches/before", "branches-before"),
    ] {
        let (root, tree) = committed(name, &fixtures().join(fixture));
        let cx = objects(&root, &tree, json!({}), path.clone());
        assert!(cx.directory().is_none());
        assert_eq!(testing::extract(&cx, collect).unwrap(), golden(name), "{fixture}");
        fs::remove_dir_all(&root).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn a_dotnet_in_the_working_tree_of_the_git_directory_never_runs() {
    use std::os::unix::fs::PermissionsExt;

    if !ready() {
        return;
    }
    let (root, tree) = committed("working-tree", &fixtures().join("shop/after"));
    // The working tree that holds the Git directory puts a dotnet on PATH, which leaves a mark if it runs.
    fs::create_dir_all(root.join("bin")).unwrap();
    let script = root.join("bin/dotnet");
    fs::write(&script, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", root.join("ran").display())).unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    // Before the machine's PATH, which has the dotnet and Git the run needs.
    let machine = std::env::var_os("PATH").unwrap();
    let path = std::env::join_paths(std::iter::once(root.join("bin")).chain(std::env::split_paths(&machine))).unwrap();
    let cx = objects(&root, &tree, json!({}), path.to_string_lossy().into_owned());
    assert_eq!(testing::extract(&cx, collect).unwrap(), golden("shop-after"));
    assert!(!root.join("ran").exists());
    fs::remove_dir_all(&root).unwrap();
}
