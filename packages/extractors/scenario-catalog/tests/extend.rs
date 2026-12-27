//! The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's conventions composed on top of the
//! built-in's default composition, through the public library alone, without changing the built-in. Its stages are the
//! example the README's "Extending" section shows.

use projections_extractor_scenario_catalog::{Options, Pipeline, STAGE_DOCUMENTS, Stage, defaults, extract};
use projections_extractor_sdk::{repository_files, testing};
use serde_json::{Map, Value, json};
use std::fs;

/// The team's draft scenarios have IDs starting with this; they aren't shown until they're done.
const DRAFT: &str = "draft-";

/// Each renderer directory names the team that owns it in this file.
const OWNERS: &str = "OWNERS";

fn graph(ids: &[&str]) -> String {
    json!({"protocolVersion": 0, "schema": "graph/v0",
        "entities": ids.iter().map(|id| json!({"id": id, "kind": "service", "label": id})).collect::<Vec<_>>(),
        "relationships": []})
    .to_string()
}

/// The team's repository: two renderers, each with its scenarios and an `OWNERS` file, one with a draft scenario, and
/// the project's own scenarios at its root, owned by the `OWNERS` file there.
fn files() -> Vec<(&'static str, String)> {
    let map = json!({"format": "projections.scenarios", "version": 0, "title": "Map", "renderer": "graph", "scenarios": [
        {"id": "regions", "title": "Regions", "extraction": "fixtures/regions.json"},
        {"id": "split", "title": "Region split", "before": "fixtures/regions.json", "after": "fixtures/split.json"},
        {"id": "draft-heatmap", "title": "Heat map", "extraction": "fixtures/regions.json"}
    ]});
    let timeline = json!({"format": "projections.scenarios", "version": 0, "title": "Timeline", "renderer": "graph",
        "scenarios": [{"id": "releases", "title": "Releases", "extraction": "releases.json"}]});
    let root = json!({"format": "projections.scenarios", "version": 0, "title": "Overview", "renderer": "graph",
        "scenarios": [{"id": "overview", "title": "Overview", "extraction": "overview.json"}]});
    vec![
        ("scenarios.json", root.to_string()),
        ("OWNERS", "platform\n".to_owned()),
        ("overview.json", graph(&["web", "api"])),
        ("renderers/map/scenarios.json", map.to_string()),
        ("renderers/map/OWNERS", "maps-team\n".to_owned()),
        ("renderers/map/fixtures/regions.json", graph(&["north", "south"])),
        ("renderers/map/fixtures/split.json", graph(&["north", "south", "east"])),
        ("renderers/timeline/scenarios.json", timeline.to_string()),
        ("renderers/timeline/OWNERS", "release-tools\n".to_owned()),
        ("renderers/timeline/releases.json", graph(&["v1", "v2"])),
    ]
}

/// The team's draft scenarios aren't shown: they're left out of their documents, so nothing draws them.
fn without_drafts() -> Stage {
    Stage::new("without-drafts", |catalog| {
        for document in &mut catalog.documents {
            document.scenarios.retain(|scenario| !scenario.id.starts_with(DRAFT));
        }
        Ok(())
    })
}

/// Each document and scenario shows the team that owns it: the `OWNERS` file beside its document.
fn owners() -> Stage {
    Stage::new("owners", |catalog| {
        for document in &mut catalog.documents {
            // Beside the document: in its directory, or the project's root for one there.
            let file = match document.path.rsplit_once('/') {
                Some((directory, _)) => format!("{directory}/{OWNERS}"),
                None => OWNERS.to_owned(),
            };
            if !catalog.cx.exists(&file)? {
                continue;
            }
            let owner = catalog.cx.read_source(&file)?.trim().to_owned();
            document.data.insert("owner".into(), owner.clone().into());
            for scenario in &mut document.scenarios {
                scenario.data.insert("owner".into(), owner.clone().into());
            }
        }
        Ok(())
    })
}

/// The conventions on top of the built-in.
fn compose(options: &Options) -> Pipeline {
    defaults(options).after(STAGE_DOCUMENTS, [without_drafts(), owners()])
}

/// The extraction `pipeline` make of the team's repository, its comparisons by a stand-in for the runner's service.
fn collect(compose: impl FnOnce(&Options) -> Pipeline) -> anyhow::Result<Value> {
    collect_with(compose, true)
}

/// The extraction `pipeline` make of the team's repository, with or without a comparison service.
fn collect_with(compose: impl FnOnce(&Options) -> Pipeline, comparisons: bool) -> anyhow::Result<Value> {
    let root = tempfile::tempdir().unwrap();
    for (path, text) in files() {
        let full = root.path().join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, text).unwrap();
    }
    let definition = json!({"id": "gallery", "extractor": "renderer-scenarios", "renderer": "gallery", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let cx = match comparisons {
        true => cx.with_comparisons(|_| Ok(json!({"protocolVersion": 0, "changes": [], "steps": []}))),
        false => cx,
    };
    testing::extract(&cx, |cx| extract(cx, compose))
}

#[test]
fn an_embedded_documents_exact_numbers_stay_exact_numbers() {
    let root = tempfile::tempdir().unwrap();
    let document = |bound: Value| {
        json!({"protocolVersion": 0, "schema": "graph/v0", "relationships": [], "entities": [
            {"id": "crd", "kind": "crd", "label": "crd", "data": {"maximum": bound, "note": {"~exactNumber": "12"}}}
        ]})
        .to_string()
    };
    let scenarios = json!({"format": "projections.scenarios", "version": 0, "title": "Bounds", "renderer": "graph", "scenarios": [
        {"id": "bound", "title": "Bound", "extraction": "after.json"},
        {"id": "raised", "title": "Raised", "before": "before.json", "after": "after.json"}
    ]});
    for (path, text) in [
        ("scenarios.json", scenarios.to_string()),
        ("before.json", document(json!(1000))),
        ("after.json", document(json!({"exactNumber": "9223372036854775807"}))),
    ] {
        fs::write(root.path().join(path), text).unwrap();
    }
    let definition = json!({"id": "gallery", "extractor": "renderer-scenarios", "renderer": "gallery", "inputs": {}});
    let cx = testing::context(root.path(), definition)
        .with_files(repository_files(root.path()).unwrap())
        .with_comparisons(|_| Ok(json!({"protocolVersion": 0, "changes": [], "steps": []})));
    let extraction = testing::extract(&cx, |cx| extract(cx, defaults)).unwrap();
    let data: Vec<Value> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["data"].get("mode").is_some())
        .map(|entity| entity["data"].clone())
        .collect();
    assert_eq!(data.len(), 2);
    for data in data {
        let document = data.get("extraction").unwrap_or(&data["after"]);
        let written = &document["entities"][0]["data"];
        assert_eq!(written["maximum"], json!({"exactNumber": "9223372036854775807"}));
        assert_eq!(written["note"], json!({"~exactNumber": "12"}));
    }
}

fn by_id(extraction: &Value) -> Map<String, Value> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| (entity["id"].as_str().unwrap().to_owned(), entity.clone()))
        .collect()
}

#[test]
fn a_teams_conventions_compose_on_the_built_in() {
    let built_in = collect(defaults).unwrap();
    let extended = collect(compose).unwrap();
    // The Engine accepts it, its owners beside the vocabulary's typed data.
    projections_engine::normalize(&extended, "").unwrap();
    let (before, after) = (by_id(&built_in), by_id(&extended));

    // Each document and scenario shows its owner.
    let map = "scenarios:renderers%2Fmap%2Fscenarios.json";
    let draft = "scenario:renderers%2Fmap%2Fscenarios.json:draft-heatmap";
    assert_eq!(after[map]["data"]["owner"], "maps-team");
    assert_eq!(
        after["scenario:renderers%2Fmap%2Fscenarios.json:split"]["data"]["owner"],
        "maps-team"
    );
    assert_eq!(
        after["scenario:renderers%2Ftimeline%2Fscenarios.json:releases"]["data"]["owner"],
        "release-tools"
    );
    // A document at the project's root reads the root's `OWNERS`.
    assert_eq!(after["scenario:scenarios.json:overview"]["data"]["owner"], "platform");
    // The draft is left out: no entity, no relationship to it, and its document doesn't list it.
    assert!(before.contains_key(draft), "{:?}", before.keys());
    assert!(!after.contains_key(draft), "{:?}", after.keys());
    assert!(extended["relationships"].as_array().unwrap().iter().all(|edge| edge["to"] != draft));
    assert_eq!(
        after[map]["data"]["scenarios"],
        json!([
            "scenario:renderers%2Fmap%2Fscenarios.json:regions",
            "scenario:renderers%2Fmap%2Fscenarios.json:split"
        ])
    );

    // Everything else is the built-in's, as it draws it, but for the owners and the draft.
    assert_eq!(after.len(), before.len() - 1);
    for (id, entity) in after {
        let mut drawn = entity.clone();
        drawn["data"].as_object_mut().unwrap().remove("owner").unwrap();
        let mut expected = before[&id].clone();
        if let Some(listed) = expected["data"].get_mut("scenarios") {
            listed.as_array_mut().unwrap().retain(|scenario| scenario != draft);
        }
        assert_eq!(drawn, expected, "{id}");
    }
    let mut relationships = built_in["relationships"].as_array().unwrap().clone();
    relationships.retain(|edge| edge["to"] != draft);
    assert_eq!(extended["relationships"], Value::Array(relationships));
    assert_eq!(extended["metadata"], built_in["metadata"]);
    assert_eq!(extended["vocabularies"], built_in["vocabularies"]);
    assert_eq!(extended["presence"], built_in["presence"]);
}

#[test]
fn a_composition_naming_a_missing_stage_fails_naming_its_stages() {
    // Before any stage runs: the comparison a document has, without a service to make it, doesn't fail first.
    for comparisons in [true, false] {
        let error = collect_with(|options| defaults(options).after("drafts", [without_drafts()]), comparisons)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("a stage after `drafts`")
                && error.contains("renderer-scenarios/files, renderer-scenarios/documents, renderer-scenarios/entities"),
            "{error}"
        );
    }
}

#[test]
fn the_first_missing_stage_is_reported_and_cannot_be_left_out() {
    let composition = || {
        defaults(&Options::default())
            .replace("nope", Stage::new("mine", |_| Ok(())))
            .without("missing nope")
            .before("also-nope", vec![])
    };
    let checked = format!("{:#}", composition().check().unwrap_err());
    let error = format!("{:#}", collect_with(|_| composition(), true).unwrap_err());
    for error in [checked, error] {
        assert!(error.contains("a stage in place of `nope`, which it doesn't have"), "{error}");
        assert!(!error.contains("missing nope"), "{error}");
    }
}
