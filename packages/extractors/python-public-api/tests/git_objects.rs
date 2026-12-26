//! python-public-api reads a commit from Git objects, with nothing on disk, as the runner gives a built-in that declares
//! `access: files` a commit (`repository.mode` `git-objects`): its extraction is the one it writes for the same files in a
//! directory, pinned in `tests/fixtures/goldens`.

use projections_extractor_python_public_api::{ID, collect};
use projections_extractor_sdk::{Context, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures")
}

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
        .join("../../../target/python-public-api-git-objects")
        .join(format!("{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    projections_extractor_sdk::canonical(&root).unwrap()
}

/// A repository whose one commit holds `fixture` at `directory`, and its tree. Its working tree is then emptied, so
/// nothing could be read from disk.
fn committed(name: &str, fixture: &Path, directory: &str) -> (PathBuf, String) {
    let root = scratch(name);
    git(&root, &["init", "-q"]);
    copy(fixture, &root.join(directory));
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

/// What the runner gives the built-in for the commit `tree` of the repository at `root`, read from Git objects.
fn objects(root: &Path, tree: &str, inputs: Value) -> Context {
    let request = json!({
        "protocolVersion": 0,
        "projection": {"id": "api", "definition": {"id": "api", "extractor": ID, "inputs": inputs}},
        "repository": {
            "mode": "git-objects",
            "git": {"directory": root.join(".git"), "tree": tree},
            "revision": {"kind": "commit", "ref": "0".repeat(40), "commit": "0".repeat(40), "dirty": false},
        },
        "capabilities": {"trusted": false, "network": false},
    });
    Context::new(ID, request).unwrap()
}

fn golden(name: &str) -> Value {
    let text = fs::read_to_string(fixtures().join("goldens").join(format!("{name}.json"))).unwrap();
    serde_json::from_str(&text).unwrap()
}

#[test]
fn a_commit_read_from_git_objects_extracts_as_its_files_on_disk_do() {
    let (root, tree) = committed("ledgerkit", &fixtures().join("ledgerkit").join("v2"), ".");
    let cx = objects(&root, &tree, json!({}));
    assert!(cx.directory().is_none());
    assert_eq!(testing::extract(&cx, collect).unwrap(), golden("ledgerkit-v2"));
    fs::remove_dir_all(&root).unwrap();

    let (root, tree) = committed("tinyconf", &fixtures().join("tinyconf"), "python-api");
    let cx = objects(&root, &tree, json!({"root": "python-api"}));
    assert_eq!(testing::extract(&cx, collect).unwrap(), golden("tinyconf-root"));
    // A commit without the project has no API.
    let cx = objects(&root, &tree, json!({"root": "lib"}));
    assert_eq!(testing::extract(&cx, collect).unwrap(), golden("no-manifest"));
    fs::remove_dir_all(&root).unwrap();
}

/// The directory of the machine's `python3` on this process's PATH.
#[cfg(unix)]
fn machine_python() -> PathBuf {
    std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .find(|directory| directory.join("python3").is_file())
        .expect("Python 3 is on PATH")
}

#[cfg(unix)]
#[test]
fn an_interpreter_in_the_working_tree_of_the_git_directory_never_runs() {
    use std::os::unix::fs::PermissionsExt;

    let (root, tree) = committed("working-tree", &fixtures().join("ledgerkit").join("v2"), ".");
    // The working tree that holds the Git directory puts a python3 on PATH, which leaves a mark if it runs.
    fs::create_dir_all(root.join("bin")).unwrap();
    let script = root.join("bin/python3");
    fs::write(&script, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", root.join("ran").display())).unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    // Before the machine's PATH, which has the Python and Git the run needs.
    let machine = std::env::var_os("PATH").unwrap();
    let path = std::env::join_paths(std::iter::once(root.join("bin")).chain(std::env::split_paths(&machine))).unwrap();
    let python = machine_python().join("python3").display().to_string();
    for inputs in [json!({}), json!({"python": python})] {
        let cx = objects(&root, &tree, inputs.clone())
            .with_environment(BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]));
        assert_eq!(testing::extract(&cx, collect).unwrap(), golden("ledgerkit-v2"), "{inputs}");
        assert!(!root.join("ran").exists(), "{inputs}");
    }
    fs::remove_dir_all(&root).unwrap();
}

#[cfg(unix)]
#[test]
fn an_interpreter_in_a_linked_worktree_of_the_git_directory_never_runs() {
    use std::os::unix::fs::PermissionsExt;

    let (root, tree) = committed("linked-worktree", &fixtures().join("ledgerkit").join("v2"), ".");
    // The run may start in a linked worktree, whose Git directory is the common one the request names.
    let linked = root
        .parent()
        .unwrap()
        .join(format!("{}-linked", root.file_name().unwrap().to_string_lossy()));
    let _ = fs::remove_dir_all(&linked);
    git(&root, &["worktree", "add", "-q", "--detach", &linked.display().to_string()]);
    fs::create_dir_all(linked.join("bin")).unwrap();
    let script = linked.join("bin/python3");
    fs::write(&script, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", root.join("ran").display())).unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    let machine = std::env::var_os("PATH").unwrap();
    let path = std::env::join_paths(std::iter::once(linked.join("bin")).chain(std::env::split_paths(&machine))).unwrap();
    let cx = objects(&root, &tree, json!({})).with_environment(BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]));
    assert_eq!(testing::extract(&cx, collect).unwrap(), golden("ledgerkit-v2"));
    assert!(!root.join("ran").exists());
    fs::remove_dir_all(&linked).unwrap();
    fs::remove_dir_all(&root).unwrap();
}
