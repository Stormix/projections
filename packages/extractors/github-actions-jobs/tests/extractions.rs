//! Golden extractions of the fixtures and the facts a reviewer relies on: triggers, job details and expanded matrices.
//! Regenerate goldens with `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-github-actions-jobs`.

use projections_extractor_github_actions_jobs::collect;
use projections_extractor_sdk::testing::{self, golden};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The case's extraction of `side`, checked against its golden and accepted by the Engine.
fn case(name: &str, side: &str) -> Value {
    let directory = fixtures().join(name);
    let inputs: Value = serde_json::from_str(&fs::read_to_string(directory.join("inputs.json")).unwrap()).unwrap();
    let root = directory.join(side).canonicalize().unwrap();
    let definition = json!({"id": "jobs", "extractor": "github-actions-jobs", "inputs": inputs});
    let extraction = testing::extract(&testing::context(&root, definition), collect).unwrap();
    golden(&directory.join(format!("{side}.expected.json")), &extraction);
    let request = json!({"version": 0, "operation": "normalize", "extraction": extraction});
    let response = projections_engine::handle(request.to_string().as_bytes());
    assert_eq!(response["ok"], true, "{response}");
    extraction
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap_or_else(|| panic!("no {id}"))
}

fn edges(extraction: &Value, kind: &str) -> Vec<(String, String)> {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|edge| edge["kind"] == kind)
        .map(|edge| (edge["from"].as_str().unwrap().to_owned(), edge["to"].as_str().unwrap().to_owned()))
        .collect()
}

#[test]
fn a_matrix_job_expands_into_its_named_runs() {
    let before = case("matrix", "before");
    let after = case("matrix", "after");
    let trigger = entity(&after, "trigger:on");
    assert_eq!(trigger["label"], "pull_request, push");
    assert_eq!(trigger["data"]["workflow"], "Build and test");
    assert_eq!(
        trigger["data"]["events"][1]["filters"][0],
        json!({"key": "branches", "values": ["main", "nightly"]})
    );
    assert_eq!(
        edges(&after, "triggers"),
        [
            ("trigger:on".into(), "job:analyze".into()),
            ("trigger:on".into(), "job:build".into())
        ]
    );
    let build = entity(&after, "job:build");
    // The name only a run can spell leaves the job's key as its label.
    assert_eq!(build["label"], "build");
    let matrix = &build["data"]["matrix"];
    assert_eq!(matrix["failFast"], false);
    assert_eq!(matrix["named"], json!(["os", "label", "compiler"]));
    let runs = matrix["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 6);
    assert_eq!(runs[0]["name"], "Build on windows-latest for 10.0 TransparentCompiler");
    assert_eq!(runs[0]["runsOn"], json!(["windows-latest"]));
    assert_eq!(entity(&before, "job:build")["data"]["matrix"]["runs"].as_array().unwrap().len(), 18);
    assert_eq!(
        build["data"]["steps"]["actions"][1],
        json!({"action": "actions/setup-dotnet", "count": 2, "ref": "v5"})
    );
    assert_eq!(build["data"]["timeoutMinutes"], 40);
}

#[test]
fn a_pipeline_keeps_its_needs_reusable_calls_and_dynamic_matrices() {
    let before = case("pipeline", "before");
    let after = case("pipeline", "after");
    assert_eq!(
        edges(&before, "triggers"),
        [("trigger:on".into(), "job:lint".into()), ("trigger:on".into(), "job:plan".into())]
    );
    assert!(edges(&after, "precedes").contains(&("job:sign".into(), "job:publish".into())));
    let build = entity(&after, "job:build");
    assert_eq!(build["data"]["matrix"]["expression"], Value::Null);
    assert_eq!(
        build["data"]["matrix"]["dimensions"][0]["expression"],
        "${{ fromJSON(needs.plan.outputs.targets) }}"
    );
    assert!(build["data"]["matrix"].get("runs").is_none());
    assert_eq!(entity(&after, "job:test")["data"]["matrix"]["runs"].as_array().unwrap().len(), 7);
    let docs = entity(&after, "job:docs");
    assert_eq!(docs["data"]["uses"], "example/workflows/.github/workflows/docs.yml@v2");
    let publish = entity(&after, "job:publish");
    assert_eq!(publish["data"]["environment"], "production");
    assert_eq!(publish["data"]["if"], "${{ !inputs.dry-run }}");
    assert_eq!(
        entity(&after, "trigger:on")["data"]["events"][1],
        json!({"event": "workflow_dispatch", "filters": [{"key": "inputs", "values": ["dry-run"]}]})
    );
}

#[test]
fn a_matrix_over_one_dimension_moves_to_newer_versions() {
    let before = case("delivery", "before");
    let after = case("delivery", "after");
    let versions = |extraction: &Value| {
        entity(extraction, "job:test")["data"]["matrix"]["runs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|run| run["values"]["node"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(versions(&before), [json!(20), json!(22)]);
    assert_eq!(versions(&after), [json!(22), json!(24)]);
    assert!(edges(&after, "precedes").contains(&("job:test".into(), "job:deploy-worker".into())));
}

#[test]
fn a_release_matrix_lists_its_targets_by_include_alone() {
    let runs = |side| {
        case("release", side)["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == "job:build-release")
            .unwrap()["data"]["matrix"]["runs"]
            .as_array()
            .unwrap()
            .len()
    };
    assert_eq!((runs("before"), runs("after")), (14, 16));
}

#[test]
fn an_include_entry_beside_a_grid_adds_a_run_of_its_own() {
    case("include", "before");
    let after = case("include", "after");
    let runs = entity(&after, "job:test")["data"]["matrix"]["runs"].as_array().unwrap().clone();
    assert_eq!(runs.len(), 5);
    let added: Vec<&Value> = runs.iter().filter(|run| run["added"] == true).collect();
    assert_eq!(added.len(), 1, "{runs:?}");
    assert_eq!(added[0]["values"]["node"], 24);
}

#[test]
fn a_wide_workflow_loses_two_of_its_parallel_jobs() {
    let before = case("wide", "before");
    let after = case("wide", "after");
    let jobs = |extraction: &Value| {
        extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["kind"] == "job")
            .count()
    };
    assert_eq!((jobs(&before), jobs(&after)), (10, 8));
}

#[test]
fn a_workflow_of_many_jobs_gains_one() {
    let jobs = |side| {
        case("many", side)["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["kind"] == "job")
            .count()
    };
    assert_eq!((jobs("before"), jobs("after")), (21, 22));
}

#[test]
fn a_revision_without_the_workflow_has_no_jobs_and_names_it_missing() {
    // The fixtures directory has no `.github`: a revision from before the workflow was added.
    let inputs = json!({"workflowPath": ".github/workflows/delivery.yml"});
    let definition = json!({"id": "jobs", "extractor": "github-actions-jobs", "inputs": inputs});
    let extraction = testing::extract(&testing::context(&fixtures().canonicalize().unwrap(), definition), collect).unwrap();
    golden(&fixtures().join("delivery/absent.expected.json"), &extraction);
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["entities"], json!([]));
    assert_eq!(extraction["missingInputs"], json!([".github/workflows/delivery.yml"]));
    let request = json!({"version": 0, "operation": "normalize", "extraction": extraction});
    assert_eq!(projections_engine::handle(request.to_string().as_bytes())["ok"], true);
}

#[test]
fn a_changed_step_list_keeps_its_actions_apart() {
    let before = case("steps", "before");
    let after = case("steps", "after");
    let steps = |extraction: &Value| entity(extraction, "job:test")["data"]["steps"]["actions"].clone();
    assert_eq!(
        steps(&before),
        json!([
            {"action": "actions/checkout", "count": 1, "ref": "v4"},
            {"action": "actions/setup-node", "count": 1, "ref": "v4"},
            {"action": "actions/upload-artifact", "count": 1, "ref": "v4"}
        ])
    );
    assert_eq!(
        steps(&after),
        json!([
            {"action": "actions/checkout", "count": 1, "ref": "v4"},
            {"action": "actions/setup-node", "count": 1, "ref": "v4"},
            {"action": "actions/cache", "count": 1, "ref": "v4"}
        ])
    );
    assert_eq!(entity(&after, "job:test")["data"]["runsOn"], json!(["ubuntu-24.04"]));
    assert_eq!(entity(&after, "job:lint"), entity(&before, "job:lint"));
}

/// A workflow whose triggers fan out to a dozen jobs, one of which collects three of the others' coverage: the
/// renderer's `fanout` scenario, where two jobs leave.
#[test]
fn a_workflow_fanning_out_to_a_dozen_jobs_drops_two() {
    let before = case("fanout", "before");
    let after = case("fanout", "after");
    assert_eq!(edges(&before, "triggers").len(), 13);
    assert_eq!(edges(&after, "triggers").len(), 11);
    let needs: Vec<_> = edges(&after, "precedes").into_iter().map(|(from, _)| from).collect();
    assert_eq!(needs.len(), 3, "{needs:?}");
}

/// A publish workflow that stops starting on a tag push and starts on a published release instead: the renderer's
/// `publish` scenario, where an event leaves with its filters and another arrives with its own.
#[test]
fn a_publish_workflow_trades_its_tag_push_for_a_release() {
    let before = case("publish", "before");
    let after = case("publish", "after");
    let events = |extraction: &Value| entity(extraction, "trigger:on")["data"]["events"].clone();
    assert_eq!(
        events(&before)[0],
        json!({"event": "push", "filters": [{"key": "paths", "values": ["crates/**", "Cargo.toml"]}, {"key": "tags", "values": ["v*"]}]})
    );
    assert_eq!(
        events(&after)[0],
        json!({"event": "release", "filters": [{"key": "types", "values": ["published"]}]})
    );
    assert_eq!(entity(&after, "job:publish"), entity(&before, "job:publish"));
}

#[test]
fn integers_past_javascripts_safe_range_are_exact_numbers() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/github-actions-jobs-int64")
        .join(std::process::id().to_string());
    let workflow = root.join(".github/workflows/soak.yml");
    fs::create_dir_all(workflow.parent().unwrap()).unwrap();
    fs::write(
        &workflow,
        "on: push\njobs:\n  soak:\n    runs-on: ubuntu-latest\n    timeout-minutes: 9223372036854775807\n    strategy:\n      matrix:\n        seed: [9223372036854775807, 1]\n    steps:\n      - run: ./soak\n",
    )
    .unwrap();
    let definition = json!({"id": "jobs", "extractor": "github-actions-jobs", "inputs": {"workflowPath": ".github/workflows/soak.yml"}});
    let extraction = testing::extract(&testing::context(&root.canonicalize().unwrap(), definition), collect).unwrap();
    fs::remove_dir_all(&root).unwrap();
    projections_engine::normalize(&extraction, "").unwrap();
    let job = &entity(&extraction, "job:soak")["data"];
    let exact = json!({"exactNumber": "9223372036854775807"});
    assert_eq!(job["timeoutMinutes"], exact);
    assert_eq!(job["matrix"]["dimensions"][0]["values"], json!([exact, 1]));
}

/// Extracts `workflow`, written to `.github/workflows/ci.yml` of a scratch checkout named `name`.
fn scratch_workflow(name: &str, workflow: &str) -> Value {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/github-actions-jobs-scratch")
        .join(format!("{}-{name}", std::process::id()));
    let path = root.join(".github/workflows/ci.yml");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, workflow).unwrap();
    let inputs = json!({"workflowPath": ".github/workflows/ci.yml"});
    let definition = json!({"id": "jobs", "extractor": "github-actions-jobs", "inputs": inputs});
    let extraction = testing::extract(&testing::context(&root.canonicalize().unwrap(), definition), collect);
    fs::remove_dir_all(&root).unwrap();
    extraction.unwrap_or_else(|error| panic!("{error:#}"))
}

/// Flow sequences whose `]` closes at its key's indentation, which GitHub runs: a trigger's paths, and a matrix
/// dimension ending in a comma.
#[test]
fn a_flow_sequence_closing_at_its_keys_indentation_reads() {
    let paths = "name: ci\non:\n  push:\n    paths: [\n      'src/**',\n      '.github/workflows/ci.yml'\n    ]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n";
    let extraction = scratch_workflow("paths", paths);
    assert_eq!(
        entity(&extraction, "trigger:on")["data"]["events"],
        json!([{"event": "push", "filters": [{"key": "paths", "values": ["src/**", ".github/workflows/ci.yml"]}]}])
    );
    assert_eq!(edges(&extraction, "triggers"), [("trigger:on".into(), "job:build".into())]);

    let matrix = "on: push\njobs:\n  unit:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        module: [\n          'test_backend.py',\n          'test_worker.py',\n        ]\n    steps:\n      - run: pytest\n";
    let extraction = scratch_workflow("matrix", matrix);
    let runs = entity(&extraction, "job:unit")["data"]["matrix"]["runs"].as_array().unwrap().len();
    assert_eq!(runs, 2);
}
