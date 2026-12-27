//! `@githubnext/projections-sdk/extractor` for custom extractors run with a bare `node`: the SDK the project installed
//! (the version its lockfile pins) runs, and the copy bundled with the CLI only when the project has none, which the
//! extraction's limitations then say.

mod support;

use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

fn git(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

/// A repository holding `files`, committed, with `node_modules` ignored as a project's install is.
fn repository(files: &[(&str, &str)]) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    git(root.path(), &["init", "--template=", "--quiet"]);
    git(root.path(), &["config", "user.name", "Node fixture"]);
    git(root.path(), &["config", "user.email", "node@example.invalid"]);
    for (path, text) in files {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    fs::write(root.path().join(".gitignore"), "node_modules/\n").unwrap();
    git(root.path(), &["add", "."]);
    git(root.path(), &["commit", "--quiet", "-m", "Start"]);
    root
}

/// The saved extraction `projections show` makes of the `sdk-probe` projection in `root`.
fn show(root: &Path) -> Value {
    let cache = tempfile::tempdir().unwrap();
    let output: Output = support::projections()
        .args(["show", "-p", "sdk-probe", "--trust", "--json"])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("PROJECTIONS_CACHE_DIR", cache.path())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

fn node_on_path() -> bool {
    projections_cli::runtime::which_in("node", &std::env::var_os("PATH").unwrap_or_default()).is_some()
}

const DEFINITION: &str =
    r#"{"id": "sdk-probe", "renderer": "graph", "extractor": {"command": ["node", "extract.mjs"], "sources": ["extract.mjs"]}}"#;

/// An extractor that labels its one entity with which SDK it imported: the stand-in's `pinned`, or the real SDK's.
const PROBE: &str = r#"import * as sdk from '@githubnext/projections-sdk/extractor'
const label = sdk.pinned ?? 'the CLI-bundled SDK'
sdk.result?.({entities: {'probe:sdk': {kind: 'component', label}}})
if (!sdk.result) {
  process.stdout.write(JSON.stringify({protocolVersion: 0, schema: 'graph/v0', entities: [{id: 'probe:sdk', kind: 'component', label}], relationships: []}))
}
"#;

fn labels(saved: &Value) -> Vec<&str> {
    saved["extraction"]["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| entity["label"].as_str().unwrap())
        .collect()
}

fn limitations(saved: &Value) -> Vec<&str> {
    saved["provenance"]["limitations"]
        .as_array()
        .unwrap_or_else(|| panic!("no limitations in {saved}"))
        .iter()
        .map(|limitation| limitation.as_str().unwrap())
        .collect()
}

#[test]
fn the_sdk_the_project_pins_runs_rather_than_the_bundled_one() {
    if !node_on_path() {
        return;
    }
    // A stand-in for an older SDK release than the CLI bundles, as a project's lockfile might pin.
    let repo = repository(&[
        (".github/projections/sdk-probe/projection.json", DEFINITION),
        ("extract.mjs", PROBE),
        (
            "node_modules/@githubnext/projections-sdk/package.json",
            r#"{"name":"@githubnext/projections-sdk","version":"0.1.0","type":"module","exports":{"./extractor":"./extractor.mjs"}}"#,
        ),
        (
            "node_modules/@githubnext/projections-sdk/extractor.mjs",
            "export const pinned = \"the project's installed 0.1.0\"\n",
        ),
    ]);
    let saved = show(repo.path());
    assert_eq!(labels(&saved), ["the project's installed 0.1.0"]);
    assert!(
        limitations(&saved).iter().all(|limitation| !limitation.contains("bundled")),
        "{saved}"
    );
}

/// The same probe writing the extraction `extraction()` builds itself, rather than with `result()`.
const WRITTEN_BY_HAND: &str = r#"import {extraction} from '@githubnext/projections-sdk/extractor'
const written = extraction({entities: {'probe:sdk': {kind: 'component', label: 'written by hand'}}})
process.stdout.write(JSON.stringify(written))
"#;

#[test]
fn with_no_sdk_installed_the_bundled_one_runs_and_the_extraction_says_so() {
    if !node_on_path() {
        return;
    }
    for (probe, label) in [(PROBE, "the CLI-bundled SDK"), (WRITTEN_BY_HAND, "written by hand")] {
        let repo = repository(&[
            (".github/projections/sdk-probe/projection.json", DEFINITION),
            ("extract.mjs", probe),
        ]);
        let saved = show(repo.path());
        assert_eq!(labels(&saved), [label]);
        let about_the_sdk: Vec<&str> = limitations(&saved)
            .into_iter()
            .filter(|limitation| limitation.contains("@githubnext/projections-sdk"))
            .collect();
        assert_eq!(
            about_the_sdk,
            [
                "The extractor warned: No @githubnext/projections-sdk is installed for this extractor, so it ran with the \
                 copy bundled with the Projections CLI. Install the SDK in its project to pin the version it runs with."
            ],
            "{label}: {}",
            json!(limitations(&saved))
        );
    }
}

/// What `projections show` says when the `sdk-probe` projection in `root` fails.
fn show_failing(root: &Path) -> String {
    let cache = tempfile::tempdir().unwrap();
    let output: Output = support::projections()
        .args(["show", "-p", "sdk-probe", "--trust", "--json"])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("PROJECTIONS_CACHE_DIR", cache.path())
        .output()
        .unwrap();
    let said = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(!output.status.success(), "{said}");
    said
}

#[test]
fn the_sdk_publishes_its_result_beside_what_the_extractor_prints_and_within_its_bound() {
    if !node_on_path() {
        return;
    }
    // Printed to stdout around publishing, it is only log (`.decisions/0070-extractor-result-file.md`): the SDK
    // publishes to the file the request names once it has read the request.
    let printing = r#"import {request, result} from '@githubnext/projections-sdk/extractor'
console.log('Loading the schema from', request.root)
result({entities: {'probe:sdk': {kind: 'component', label: 'published beside the log'}}})
console.log('Published')
"#;
    let repo = repository(&[
        (".github/projections/sdk-probe/projection.json", DEFINITION),
        ("extract.mjs", printing),
    ]);
    assert_eq!(labels(&show(repo.path())), ["published beside the log"]);
    // An extraction larger than the runner reads fails saying so, in the SDKs' shared words: its failure report is
    // larger than that bound too, and is read.
    let bounded = r#"{"id": "sdk-probe", "renderer": "graph", "execution": {"maxOutputBytes": 20},
        "extractor": {"command": ["node", "extract.mjs"], "sources": ["extract.mjs"]}}"#;
    let repo = repository(&[
        (".github/projections/sdk-probe/projection.json", bounded),
        ("extract.mjs", printing),
    ]);
    let said = show_failing(repo.path());
    assert!(said.contains("bytes, more than the 20 the runner reads"), "{said}");
}
