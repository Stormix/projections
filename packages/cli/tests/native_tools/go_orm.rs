//! Go ORM schema: the built-in, run by the CLI as it runs any extractor, untrusted, with the machine's Go, gives the
//! pinned extraction of each fixture (the Go SDK's `goorm` tests pin them offline; this proves the program the CLI
//! starts is that library's, unchanged), from the working tree and from a commit's Git objects alike.

use std::fs;
use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};

use crate::common::{Scratch, canonical, collect, copy, definition, fixtures, selected};

fn enabled() -> bool {
    selected(&["PROJECTIONS_NATIVE_ECOSYSTEMS", "PROJECTIONS_NATIVE_GO"])
}

/// What the built-in gives for `root` and `inputs`, untrusted, with the machine's Go.
fn extract(root: &Path, inputs: Value) -> anyhow::Result<Value> {
    let execution = json!({"timeoutMs": 300000, "network": false});
    collect(root, &definition("go-orm-schema", inputs, execution), false)
}

/// The pinned extraction `name`.
fn golden(name: &str) -> Value {
    let text = fs::read_to_string(fixtures("go-orm-schema").join("goldens").join(format!("{name}.json"))).unwrap();
    serde_json::from_str(&text).unwrap()
}

/// Git in `root`, without the user's configuration, and what it wrote.
fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"])
        .args(["-c", "user.name=Native", "-c", "user.email=native@example.invalid"])
        .args(args)
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// The commit of everything in `root`.
fn commit(root: &Path) -> String {
    git(root, &["add", "--all"]);
    git(root, &["commit", "--quiet", "-m", "change"]);
    git(root, &["rev-parse", "HEAD"])
}

#[test]
fn native_go_orm_schema_gives_the_pinned_extractions() {
    if !enabled() {
        return;
    }
    for (name, fixture, inputs) in [
        ("forge-v1", "forge/v1", json!({})),
        ("forge-v2", "forge/v2", json!({})),
        ("shop", "shop", json!({})),
        ("forge-v2-declared-keys", "forge/v2", json!({"inferForeignKeys": false})),
        ("forge-v2-models", "forge/v2", json!({"paths": ["models"]})),
    ] {
        let scratch = Scratch::new();
        copy(&fixtures("go-orm-schema").join(fixture), &scratch.0, &[]);
        let extraction = extract(&scratch.0, inputs).unwrap();
        assert_eq!(canonical(&extraction), canonical(&golden(name)), "{name}");
    }
}

#[test]
fn native_go_orm_schema_fails_and_is_absent_as_pinned() {
    if !enabled() {
        return;
    }
    let scratch = Scratch::new();
    copy(&fixtures("go-orm-schema").join("forge/v2"), &scratch.0, &[]);
    let failure = format!("{:#}", extract(&scratch.0, json!({"inferForeignKeys": "yes"})).unwrap_err());
    let pinned = fs::read_to_string(fixtures("go-orm-schema").join("goldens/forge-v2-invalid-infer.txt")).unwrap();
    assert!(failure.contains(pinned.trim_end()), "{failure}");

    let empty = Scratch::new();
    fs::write(empty.0.join("main.go"), "package main\n\nfunc main() {}\n").unwrap();
    assert_eq!(canonical(&extract(&empty.0, json!({})).unwrap()), canonical(&golden("absent")));
}

/// An earlier commit is read from Git's objects, with nothing of it on disk, untrusted: its extraction is the pinned one
/// of that revision, not the working tree's.
#[test]
fn native_go_orm_schema_reads_a_commit_from_git_objects() {
    if !enabled() {
        return;
    }
    let scratch = Scratch::new();
    git(&scratch.0, &["init", "--template=", "--quiet"]);
    copy(&fixtures("go-orm-schema").join("forge/v1"), &scratch.0, &[]);
    fs::create_dir_all(scratch.0.join(".projections")).unwrap();
    let definition = json!({"id": "schema", "extractor": "go-orm-schema", "renderer": "database",
        "execution": {"timeoutMs": 300000}});
    fs::write(scratch.0.join(".projections/schema.json"), serde_json::to_vec(&definition).unwrap()).unwrap();
    let first = commit(&scratch.0);
    for entry in fs::read_dir(&scratch.0).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() && !path.ends_with(".git") && !path.ends_with(".projections") {
            fs::remove_dir_all(&path).unwrap();
        }
    }
    copy(&fixtures("go-orm-schema").join("forge/v2"), &scratch.0, &[]);
    commit(&scratch.0);
    let runner = crate::support::runner(scratch.0.clone(), false).with_executable(env!("CARGO_BIN_EXE_projections"));
    let document = runner.show("schema", &first, None).unwrap();
    assert_eq!(document["provenance"]["execution"]["source"], "local-git-objects");
    let (read, pinned) = (canonical(&document["extraction"]), canonical(&golden("forge-v1")));
    for collection in ["entities", "relationships"] {
        assert_eq!(read[collection], pinned[collection], "{collection}");
    }
}
