//! aspire-app-model's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and
//! input, byte for byte, so a change to how it is built can prove its output unchanged. The
//! `GitHubNext.Projections.Extractors.Aspire` library's tests hold its own drawing to the same files.
//!
//! It runs the built-in's program, so it runs where the program is published and a .NET 10 runtime is on PATH, and
//! always with the native .NET suites (`PROJECTIONS_NATIVE_DOTNET=1`).

mod common;

use common::{fixtures, ready};
use projections_extractor_aspire_app_model::collect;
use projections_extractor_sdk::testing;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// Compares `actual` with the file at `path`, byte for byte, or writes it there with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn golden(path: &Path, actual: &str) {
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        fs::write(path, actual).unwrap();
        return;
    }
    let expected =
        fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}; set PROJECTIONS_UPDATE_GOLDEN=1 to write it", path.display()));
    assert!(
        expected == actual,
        "{} differs from the output; set PROJECTIONS_UPDATE_GOLDEN=1 to accept:\n{actual}",
        path.display()
    );
}

/// Pins what collecting the fixture revision `revision` with `inputs` writes: the extraction as `<name>.json` (or the
/// failure as `<name>.txt`), and its diagnostics as `<name>.diagnostics.txt` when it has any.
fn check(name: &str, root: &Path, inputs: Value) {
    let goldens = fixtures().join("goldens");
    fs::create_dir_all(&goldens).unwrap();
    let cx = common::context(root, inputs);
    match testing::extract(&cx, collect) {
        Ok(extraction) => golden(
            &goldens.join(format!("{name}.json")),
            &format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap()),
        ),
        // A failure's log is the program's own account of where it failed, its stack included: the failure is pinned.
        Err(error) => return golden(&goldens.join(format!("{name}.txt")), &format!("{error:#}\n")),
    }
    let diagnostics = cx.diagnostics();
    let file = goldens.join(format!("{name}.diagnostics.txt"));
    if !diagnostics.is_empty() || file.exists() {
        golden(&file, &diagnostics);
    }
}

#[test]
fn every_fixture_and_input_writes_its_golden_output() {
    if !ready() {
        return;
    }
    let revisions = [
        "branches/before",
        "branches/after",
        "catalogs/before",
        "catalogs/after",
        "file-based",
        "frontend/before",
        "frontend/after",
        "layered",
        "null-conditional",
        "resource-helpers",
        "shared-names",
        "shop/before",
        "shop/after",
        "templated/before",
        "templated/after",
    ];
    for revision in revisions {
        check(&revision.replace('/', "-"), &fixtures().join(revision), json!({}));
    }
    check("layered-tests", &fixtures().join("layered"), json!({"includeTests": true}));
    check(
        "shared-names-tests",
        &fixtures().join("shared-names"),
        json!({"includeTests": true}),
    );
    check("shop-include", &fixtures().join("shop/after"), json!({"include": ["src/**"]}));
    check(
        "shop-exclude",
        &fixtures().join("shop/after"),
        json!({"exclude": ["**/Shop.AppHost/**"]}),
    );
    check(
        "shop-null-inputs",
        &fixtures().join("shop/after"),
        json!({"include": null, "exclude": null, "includeTests": null}),
    );
    check("absent", &fixtures().join("branches"), json!({"include": ["nothing/**"]}));
    check(
        "invalid-include-tests",
        &fixtures().join("shop/after"),
        json!({"includeTests": "yes"}),
    );
    check("invalid-include", &fixtures().join("shop/after"), json!({"include": "src/**"}));
    check("invalid-exclude", &fixtures().join("shop/after"), json!({"exclude": [1]}));
}

/// A revision without C# is absent without running the program: as the program draws one whose C# declares no AppHost.
#[test]
fn a_revision_without_csharp_is_absent_as_the_program_draws_it() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    fs::write(root.join("NOTES.txt"), "nothing to describe\n").unwrap();
    let cx = common::context(&root, json!({})).with_tools(|call| panic!("{} ran", call.argv[0]));
    let without = testing::extract(&cx, collect).unwrap();
    assert_eq!(without["presence"], "absent");
    if !ready() {
        return;
    }
    fs::write(root.join("Notes.cs"), "namespace Notes;\n").unwrap();
    let drawn = testing::extract(&common::context(&root, json!({})), collect).unwrap();
    assert_eq!(without, drawn);
}
