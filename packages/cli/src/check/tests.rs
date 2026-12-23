use super::scenarios::write_scenarios;
use crate::fixtures;
use serde_json::json;
use std::fs;

#[test]
fn a_custom_comparator_scenario_names_its_file_by_its_repository_path() {
    let root = tempfile::tempdir().unwrap();
    let rules = "format: projections.comparator\nversion: 0\n";
    fs::create_dir_all(root.path().join("tools/order")).unwrap();
    fs::write(root.path().join("tools/order/order.comparator.yaml"), rules).unwrap();
    let extraction = json!({"protocolVersion": 0, "schema": "graph/v0",
            "entities": [{"id": "a", "kind": "item", "label": "A"}], "relationships": []});
    let definition = json!({"id": "deps", "renderer": "graph",
            "comparator": {"file": "tools/order/order.comparator.yaml", "options": {"x": 1}}});
    let directory = tempfile::tempdir().unwrap();
    let path = write_scenarios(
        directory.path(),
        root.path(),
        &definition,
        "Deps",
        json!("graph"),
        &json!({"extraction": extraction}),
        Some(&json!({"before": {"extraction": extraction}, "after": {"extraction": extraction}})),
    )
    .unwrap();
    let loaded = fixtures::load(&[path], &[], "", true, false);
    assert_eq!(loaded.errors(), Vec::<String>::new());
    let head = loaded.value["scenarios"]
        .as_array()
        .unwrap()
        .iter()
        .find(|scenario| scenario["id"] == "head")
        .unwrap();
    assert_eq!(head["comparator"]["id"], "tools/order/order.comparator.yaml");
    assert_eq!(head["comparator"]["options"], json!({"x": 1}));
}

#[test]
fn a_built_in_comparator_scenario_runs_its_embedded_file_with_the_definition_options() {
    let fixture = |name: &str| -> serde_json::Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../renderers/api/fixtures")
            .join(name);
        serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
    };
    let (before, after) = (fixture("go-before.json"), fixture("go-after.json"));
    for comparator in [
        json!("api-compatibility"),
        json!({"builtin": "api-compatibility", "options": {"ecosystem": "go"}}),
    ] {
        let definition = json!({"id": "api", "renderer": "api", "comparator": comparator});
        let directory = tempfile::tempdir().unwrap();
        let path = write_scenarios(
            directory.path(),
            directory.path(),
            &definition,
            "API",
            json!("api"),
            &json!({"extraction": after}),
            Some(&json!({"before": {"extraction": before}, "after": {"extraction": after}})),
        )
        .unwrap();
        let loaded = fixtures::load(&[path], &[], "", true, false);
        assert_eq!(loaded.errors(), Vec::<String>::new(), "{comparator}");
        let head = loaded.value["scenarios"]
            .as_array()
            .unwrap()
            .iter()
            .find(|scenario| scenario["id"] == "head")
            .unwrap();
        assert_eq!(
            head["comparator"]["options"],
            comparator.get("options").cloned().unwrap_or_else(|| json!({})),
            "{comparator}"
        );
        // The loader ran it (no errors above): the CLI's embedded file, written beside the scenarios.
        assert_eq!(head["comparator"]["id"], ".builtin-comparators/api-compatibility.comparator.yaml");
    }
}

#[test]
fn scenarios_present_as_the_definition_does() {
    let root = tempfile::tempdir().unwrap();
    let extraction = json!({"protocolVersion": 0, "schema": "graph/v0",
            "entities": [{"id": "a", "kind": "item", "label": "A", "data": {"size": 3}}], "relationships": []});
    let presentation = json!({"rendererOptions": {"sizeBy": "/data/size"}});
    let definition = json!({"id": "deps", "renderer": "graph", "presentation": presentation});
    let directory = tempfile::tempdir().unwrap();
    let path = write_scenarios(
        directory.path(),
        root.path(),
        &definition,
        "Deps",
        json!("graph"),
        &json!({"extraction": extraction}),
        Some(&json!({"before": {"extraction": extraction}, "after": {"extraction": extraction}})),
    )
    .unwrap();
    let loaded = fixtures::load(&[path], &[], "", true, false);
    assert_eq!(loaded.errors(), Vec::<String>::new());
    for scenario in loaded.value["scenarios"].as_array().unwrap() {
        assert_eq!(scenario["presentation"], presentation, "{}", scenario["id"]);
    }
}

#[test]
fn an_extraction_over_a_third_of_the_scenarios_document_limit_loads_for_every_scenario() {
    // The working-tree and HEAD scenarios name it three times: as one document, that was past its 32 MiB.
    let entity = |index: usize| {
        json!({"id": format!("e{index}"), "kind": "item", "label": format!("E{index}"),
            "data": {"note": "x".repeat(700)}})
    };
    let extraction = |count: usize| {
        json!({"protocolVersion": 0, "schema": "graph/v0",
            "entities": (0..count).map(entity).collect::<Vec<_>>(), "relationships": []})
    };
    let (before, after) = (extraction(15_999), extraction(16_000));
    assert!(serde_json::to_vec(&after).unwrap().len() > fixtures::MAX_SCENARIOS_BYTES / 3);
    let directory = tempfile::tempdir().unwrap();
    let path = write_scenarios(
        directory.path(),
        directory.path(),
        &json!({"id": "items", "renderer": "graph"}),
        "Items",
        json!("graph"),
        &json!({"extraction": after}),
        Some(&json!({"before": {"extraction": before}, "after": {"extraction": after}})),
    )
    .unwrap();
    let loaded = fixtures::load(&[path], &[], "", true, false);
    assert_eq!(loaded.errors(), Vec::<String>::new());
    let ids: Vec<&str> = loaded.value["scenarios"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|scenario| scenario["id"].as_str())
        .collect();
    assert_eq!(ids, ["working-tree", "head"]);
}

#[test]
fn naming_only_renderer_scenarios_skips_extracting() {
    let options = |scenarios: &[&str]| super::Options {
        ids: Vec::new(),
        render: true,
        scenarios: scenarios.iter().map(|id| (*id).to_owned()).collect(),
        only: Vec::new(),
        browser: None,
        sandbox: Default::default(),
        png: None,
        from: None,
        timeout: Some(std::time::Duration::from_secs(1)),
        cancel: std::sync::Arc::default(),
        update: false,
        coverage: false,
        parity: None,
        strict_determinism: false,
    };
    assert!(!options(&[]).renderer_only());
    assert!(options(&["core-edit"]).renderer_only());
    assert!(!options(&["core-edit", "head"]).renderer_only());
    assert!(!options(&["working-tree"]).renderer_only());
}
