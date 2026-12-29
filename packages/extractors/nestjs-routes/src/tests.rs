use super::*;
use projections_extractor_sdk::testing;
use std::path::Path;

#[test]
fn it_reads_files_alone_with_the_machine_s_node() {
    let described = descriptor();
    assert!(matches!(described.access, projections_extractor_sdk::Access::Files));
    assert!(matches!(described.trust, Trust::None));
    assert!(!requires_trust(&json!({})));
    assert_eq!(programs(&json!({}))[0].program, "node");
}

#[test]
fn discovery_reads_application_source_only() {
    assert!(discovered_source("src/orders/orders.controller.ts"));
    assert!(discovered_source("apps/api/src/main.mts"));
    assert!(!discovered_source("src/orders/orders.controller.spec.ts"));
    assert!(!discovered_source("test/app.e2e-spec.ts"));
    assert!(!discovered_source("node_modules/@nestjs/common/index.d.ts"));
    assert!(!discovered_source("dist/orders/orders.controller.js"));
    assert!(!discovered_source("src/types.d.ts"));
    assert!(!discovered_source("src/__tests__/orders.ts"));
}

fn goldens() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/goldens")
}

#[test]
fn a_revision_without_typescript_source_is_absent_as_the_library_writes_it() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("README.md"), "No application yet\n").unwrap();
    let files = projections_extractor_sdk::repository_files(root.path()).unwrap();
    let cx = testing::context(root.path(), json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}})).with_files(files);
    let extraction = testing::extract(&cx, |cx| Ok(without_source(cx)?.unwrap())).unwrap();
    let golden: Value = serde_json::from_str(&std::fs::read_to_string(goldens().join("absent.json")).unwrap()).unwrap();
    assert_eq!(extraction, golden);
    // The prefix inputs.globalPrefix sets is the application's, as given, or none for slashes alone.
    for (prefix, written) in [
        (json!("/api/"), json!({"prefix": "/api/", "exclude": []})),
        (json!("//"), Value::Null),
        (Value::Null, Value::Null),
    ] {
        let inputs = json!({"globalPrefix": prefix});
        let cx = testing::context(root.path(), json!({"id": "routes", "extractor": "nestjs-routes", "inputs": inputs}))
            .with_files(projections_extractor_sdk::repository_files(root.path()).unwrap());
        let extraction = testing::extract(&cx, |cx| Ok(without_source(cx)?.unwrap())).unwrap();
        assert_eq!(extraction["metadata"]["applications"][0]["globalPrefix"], written, "{prefix}");
    }
    // A controller in a language the library doesn't read is warned about, so the library reads that revision.
    std::fs::write(root.path().join("page.controller.tsx"), "").unwrap();
    let files = projections_extractor_sdk::repository_files(root.path()).unwrap();
    let cx = testing::context(root.path(), json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}})).with_files(files);
    assert!(without_source(&cx).unwrap().is_none());
}

#[test]
fn a_revision_without_what_the_sources_name_is_absent_as_the_library_writes_it() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("src")).unwrap();
    std::fs::write(root.path().join("src/index.ts"), "export const x = 1;\n").unwrap();
    let files = projections_extractor_sdk::repository_files(root.path()).unwrap();
    let context = |inputs: Value| {
        testing::context(root.path(), json!({"id": "routes", "extractor": "nestjs-routes", "inputs": inputs})).with_files(files.clone())
    };
    let cx = context(json!({"sources": ["./api/src/", "libs/**/*.controller.ts"]}));
    let extraction = testing::extract(&cx, |cx| Ok(without_selection(cx)?.unwrap())).unwrap();
    let golden: Value = serde_json::from_str(&std::fs::read_to_string(goldens().join("absent.json")).unwrap()).unwrap();
    assert_eq!(extraction["metadata"], golden["metadata"]);
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["api/src", "libs/**/*.controller.ts"]));
    // The library reads a revision with any of them, discovers the sources without them, and reports a selection
    // outside the project.
    for inputs in [
        json!({"sources": ["api", "src"]}),
        json!({}),
        json!({"sources": ["../elsewhere"]}),
        json!({"sources": "./"}),
    ] {
        assert!(without_selection(&context(inputs.clone())).unwrap().is_none(), "{inputs}");
    }
}

#[test]
fn a_missing_selection_the_declared_scope_covers_is_absent_without_node() {
    // The scope this revision expands to lacks the controller the declared glob covers: one before it was added.
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("src")).unwrap();
    std::fs::write(root.path().join("src/main.ts"), "export const port = 3000;\n").unwrap();
    for selection in ["src/orders.controller.ts", "src/./orders.controller.ts"] {
        let request = json!({
            "protocolVersion": 0,
            "projection": {"id": "routes", "definition": {"id": "routes", "extractor": "nestjs-routes", "inputs": {"sources": selection}}},
            "repository": {
                "mode": "materialized",
                "root": root.path(),
                "scope": ["src/main.ts"],
                "declaredScope": ["src/**/*.ts"],
                "revision": {"kind": "commit", "ref": "HEAD", "commit": "c", "dirty": false},
            },
            "capabilities": {"trusted": false, "network": false},
        });
        let cx = Context::new(ID, request).unwrap();
        let extraction = testing::extract(&cx, |cx| Ok(without_selection(cx)?.unwrap())).unwrap();
        assert_eq!(extraction["presence"], "absent", "{selection}");
        assert_eq!(extraction["missingInputs"], json!([selection]), "{selection}");
    }
}

#[test]
fn invalid_inputs_fail_as_the_library_fails_them() {
    for (inputs, golden) in [
        (json!({"globalPrefix": 7}), "prefix-not-text.txt"),
        (json!({"sources": []}), "selected-none.txt"),
    ] {
        let error = check_inputs(&inputs).unwrap_err();
        let pinned = std::fs::read_to_string(goldens().join(golden)).unwrap();
        assert_eq!(format!("{error:#}\n"), pinned, "{inputs}");
    }
    for inputs in [
        json!({"sources": ""}),
        json!({"sources": [" "]}),
        json!({"sources": ["src", 7]}),
        json!({"sources": {}}),
    ] {
        let failed =
            projections_extractor_sdk::Failed::summarized(&check_inputs(&inputs).unwrap_err(), projections_extractor_sdk::Summaries::Sdk);
        assert!(failed.summary.starts_with("inputs.sources isn't a list of sources"), "{inputs}");
    }
    assert!(check_inputs(&json!({"sources": "src", "globalPrefix": null})).is_ok());
}
