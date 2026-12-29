//! Starlark scripts that compose the built-in (experimental, decision 0100): the worked example in
//! `examples/extractors/openapi-house-rules`, the conformance test (a script's conventions give exactly the extraction
//! the same conventions in Rust do), and where a script's failures point.

use projections_extractor_openapi::script::Script;
use projections_extractor_openapi::{Options, Pipeline, STAGE_SECURITY, Stage, collect as compose, defaults};
use projections_extractor_openapi_spec::collect_script;
use projections_extractor_sdk::testing::Process;
use projections_extractor_sdk::{Diagnostic, Failed};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The worked example's directory.
fn example() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../examples/extractors/openapi-house-rules")
}

/// What `run` makes of `document`, written as `openapi.json` in a directory of its own, with `inputs` besides the
/// document's path: the normalized extraction, or its failure, and the warnings either way.
fn run_on(
    root: &Path,
    document: &str,
    inputs: Value,
    run: impl FnOnce(&projections_extractor_sdk::Context) -> anyhow::Result<Value>,
) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let mut inputs = inputs;
    inputs["document"] = json!(document);
    let files: Vec<String> = std::fs::read_dir(root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    let definition = json!({"id": "api", "extractor": "openapi-spec", "inputs": inputs});
    // A script is repository code, so its run is trusted.
    let process = Process {
        trusted: true,
        ..Process::new(root)
    };
    let context = process.context(root, definition).with_files(files);
    let extraction = run(&context)
        .and_then(|extraction| context.finish(extraction))
        .map(|extraction| projections_engine::normalize(&extraction, "").unwrap());
    (extraction, context.warnings())
}

/// The extraction `source`, a script named `extract.star`, composes of `document` (JSON) with `inputs`.
fn scripted(document: &Value, source: &str, inputs: Value) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("openapi.json"), document.to_string()).unwrap();
    let script = Script {
        path: "extract.star".to_owned(),
        source: source.to_owned(),
    };
    run_on(directory.path(), "openapi.json", inputs, |cx| collect_script(cx, &script))
}

/// The failure a script's extraction ended with.
fn failure(result: anyhow::Result<Value>) -> Failed {
    let error = result.expect_err("the script should fail");
    let failed = error
        .downcast_ref::<Failed>()
        .unwrap_or_else(|| panic!("not a reported failure: {error:#}"));
    Failed {
        summary: failed.summary.clone(),
        first: failed.first.clone(),
    }
}

fn ids(extraction: &Value) -> Vec<&str> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| entity["id"].as_str().unwrap())
        .collect()
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap_or_else(|| panic!("no entity {id} in {:?}", ids(extraction)))
}

fn attribute<'a>(entity: &'a Value, name: &str) -> Option<&'a str> {
    entity["data"]["attributes"]
        .as_array()?
        .iter()
        .find(|attribute| attribute["name"] == name)?["value"]
        .as_str()
}

#[test]
fn the_worked_example_leaves_out_internal_operations_names_teams_and_warns_about_open_deletes() {
    let root = example();
    let script = Script {
        path: ".github/projections/public-api/extract.star".to_owned(),
        source: std::fs::read_to_string(root.join("extract.star")).unwrap(),
    };
    let (extraction, warnings) = run_on(&root, "openapi.yaml", json!({"includeInternal": false}), |cx| {
        collect_script(cx, &script)
    });
    let extraction = extraction.unwrap();
    let operations: Vec<&str> = ids(&extraction).into_iter().filter(|id| !id.contains(' ')).collect();
    assert!(operations.iter().any(|id| id.contains("listPets")), "{operations:?}");
    assert!(operations.iter().any(|id| id.contains("deletePet")), "{operations:?}");
    assert!(
        !ids(&extraction)
            .iter()
            .any(|id| id.contains("placeOrder") || id.contains("reindex"))
    );
    let delete = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["kind"] == "operation" && entity["data"]["method"] == "DELETE")
        .unwrap();
    assert_eq!(attribute(delete, "team"), Some("catalog"));
    // Its own `security: []` overrides the document's API key.
    assert_eq!(attribute(delete, "security"), Some("none"));
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].message.ends_with("deletes without security"), "{}", warnings[0].message);
    assert_eq!(warnings[0].path.as_deref(), Some("openapi.yaml"));
    assert!(warnings[0].line.is_some());
    assert_eq!(warnings[0].code.as_deref(), Some("acme/house-rules"));

    // With `includeInternal`, the same script keeps them.
    let (kept, _) = run_on(&root, "openapi.yaml", json!({"includeInternal": true}), |cx| {
        collect_script(cx, &script)
    });
    assert!(ids(&kept.unwrap()).iter().any(|id| id.contains("placeOrder")));
}

/// The document `openapi/tests/extend.rs` composes its conventions over.
fn extend_document() -> Value {
    json!({
        "openapi": "3.0.3",
        "info": {"title": "Pets", "version": "1"},
        "paths": {
            "/pets": {"get": {"operationId": "listPets", "x-audience": "partners", "responses": {"200": {"description": "ok",
                "content": {"application/json": {"schema": {"type": "array", "items": {"$ref": "#/components/schemas/Pet"}}}}}}}},
            "/admin/reindex": {"post": {"operationId": "reindex", "x-internal": true,
                "parameters": [{"name": "force", "in": "query", "schema": {"type": "boolean"}}],
                "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object",
                    "properties": {"queued": {"type": "integer"}}}}}}}}},
        },
        "components": {"schemas": {"Pet": {"type": "object", "x-audience": "public", "properties": {"name": {"type": "string", "format": "name"}}}}},
    })
}

/// `extend.rs`'s conventions in Rust: an operation marked `x-internal: true` isn't published, and a declaration's
/// `x-audience` is an attribute.
fn conventions() -> Stage {
    Stage::new("acme/conventions", |api| {
        let internal: Vec<String> = api
            .declarations
            .iter()
            .filter(|declaration| declaration.object.is_some_and(|object| object["x-internal"] == true))
            .map(|declaration| declaration.id().to_owned())
            .collect();
        for id in internal {
            api.remove(&id);
        }
        for declaration in &mut api.declarations {
            if let Some(audience) = declaration.object.and_then(|object| object["x-audience"].as_str()) {
                declaration.attribute("audience", audience);
            }
        }
        Ok(())
    })
}

/// The same conventions as a script.
const CONVENTIONS: &str = r#"
load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.SECURITY, stage("acme/conventions", conventions))

def conventions(context):
    internal = [d["id"] for d in context.declarations() if context.object(d["id"]).get("x-internal") == True]
    for id in internal:
        context.remove(id)
    for declaration in context.declarations():
        audience = context.object(declaration["id"]).get("x-audience")
        if type(audience) == "string":
            context.attribute(declaration["id"], "audience", audience)
"#;

#[test]
fn a_script_composes_the_same_extraction_as_the_same_stages_in_rust() {
    let document = extend_document();
    let (scripted, _) = scripted(&document, CONVENTIONS, json!({}));
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("openapi.json"), document.to_string()).unwrap();
    let rust = |_: &Options| -> Pipeline { defaults(&Options::default()).after(STAGE_SECURITY, [conventions()]) };
    let (native, _) = run_on(directory.path(), "openapi.json", json!({}), |cx| compose(cx, rust));
    let (scripted, native) = (scripted.unwrap(), native.unwrap());
    assert!(!ids(&native).iter().any(|id| id.contains("reindex")));
    assert_eq!(attribute(entity(&native, "schema:Pet"), "audience"), Some("public"));
    assert_eq!(scripted, native);
}

#[test]
fn what_a_script_adds_carries_the_evidence_it_came_from_and_its_own_line() {
    let script = r#"
load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.OPERATIONS, stage("acme/teams", teams))

def teams(context):
    operations = [operation["id"] for operation in context.declarations(kind = "operation")]
    context.add({"id": "team:pets", "kind": "group", "label": "pets"}, evidence_from = operations)
    for id in operations:
        context.relate("contains", "team:pets", id)
"#;
    let (extraction, _) = scripted(&extend_document(), script, json!({}));
    let extraction = extraction.unwrap();
    let group = entity(&extraction, "team:pets");
    assert_eq!(group["confidence"], "derived");
    let evidence = group["evidence"].as_array().unwrap();
    assert_eq!(evidence.first().unwrap()["kind"], "openapi");
    assert_eq!(
        evidence.last().unwrap(),
        &json!({"kind": "script", "source": "extract.star", "location": {"line": 10, "column": 5}})
    );
    let contains: Vec<&Value> = extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|relationship| relationship["from"] == "team:pets")
        .collect();
    assert_eq!(contains.len(), 2);
    assert_eq!(contains[0]["confidence"], "derived");
    assert_eq!(contains[0]["evidence"][0]["location"]["line"], 12);
}

/// The first diagnostic of the failure `source` ends with, over `extend_document()`.
fn first(source: &str) -> (String, Diagnostic) {
    let (result, _) = scripted(&extend_document(), source, json!({}));
    let failed = failure(result);
    (failed.summary, failed.first.expect("a first diagnostic"))
}

fn located(diagnostic: &Diagnostic) -> (Option<&str>, Option<u64>, Option<&str>) {
    (diagnostic.path.as_deref(), diagnostic.line, diagnostic.code.as_deref())
}

#[test]
fn a_stage_name_the_pipeline_lacks_fails_at_the_scripts_call_naming_the_stages() {
    let (summary, first) = first(
        r#"
load("@projections/openapi", "openapi")

def pipeline(options, inputs):
    return openapi.defaults(options).without("openapi-spec/operation")
"#,
    );
    assert!(summary.contains("extract.star"), "{summary}");
    assert_eq!(located(&first), (Some("extract.star"), Some(5), Some("script/pipeline")));
    assert!(first.message.contains("openapi-spec/operations"), "{}", first.message);
}

#[test]
fn a_missing_key_fails_at_its_line_naming_the_stage() {
    let (summary, first) = first(
        r#"
load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.OPERATIONS, stage("acme/verbs", verbs))

def verbs(context):
    for operation in context.declarations(kind = "operation"):
        if operation["data"]["verb"] == "DELETE":
            pass
"#,
    );
    assert!(summary.contains("acme/verbs"), "{summary}");
    assert_eq!(located(&first), (Some("extract.star"), Some(10), Some("script/runtime")));
    assert!(first.message.contains("verb"), "{}", first.message);
}

#[test]
fn a_script_reads_no_files_prints_nothing_and_loads_only_bundled_modules() {
    let (_, syntax) = first("def pipeline(options, inputs):\n    while True:\n        pass\n");
    assert_eq!(syntax.code.as_deref(), Some("script/syntax"));
    let (_, print) = first("def pipeline(options, inputs):\n    print(options)\n    return None\n");
    assert!(print.message.contains("print"), "{}", print.message);
    assert_eq!(located(&print).1, Some(2));
    let (_, open) = first("def pipeline(options, inputs):\n    return open('openapi.json')\n");
    assert!(open.message.contains("open"), "{}", open.message);
    let (_, file) = first("load('openapi.json', 'x')\ndef pipeline(options, inputs):\n    return x\n");
    assert_eq!(located(&file), (Some("extract.star"), Some(1), Some("script/load")));
    let (_, version) =
        first("load('@projections/openapi@7', 'openapi')\ndef pipeline(options, inputs):\n    return openapi.defaults(options)\n");
    assert_eq!(version.code.as_deref(), Some("script/load"));
    assert!(version.message.contains("version 0"), "{}", version.message);
    let (pinned, _) = scripted(
        &extend_document(),
        "load('@projections/openapi@0', 'openapi')\ndef pipeline(options, inputs):\n    return openapi.defaults(options)\n",
        json!({}),
    );
    assert!(pinned.is_ok());
}

#[test]
fn a_runaway_script_fails_its_extraction_on_its_budget() {
    let (_, loop_) = first("def pipeline(options, inputs):\n    for i in range(100000000):\n        pass\n    return None\n");
    assert_eq!(loop_.code.as_deref(), Some("script/limit"));
    let (_, recursion) = first("def deep(n):\n    return deep(n + 1)\ndef pipeline(options, inputs):\n    return deep(0)\n");
    assert_eq!(recursion.code.as_deref(), Some("script/limit"));
}

#[test]
fn a_script_without_a_pipeline_says_what_to_return() {
    let (_, missing) = first("x = 1\n");
    assert_eq!(missing.code.as_deref(), Some("script/pipeline"));
    assert!(missing.message.contains("pipeline(options, inputs)"), "{}", missing.message);
    let (_, wrong) = first("def pipeline(options, inputs):\n    return []\n");
    assert_eq!(wrong.code.as_deref(), Some("script/pipeline"));
    assert!(wrong.message.contains("defaults(options)"), "{}", wrong.message);
}

#[test]
fn a_misspelled_name_the_script_loads_fails_before_anything_runs() {
    // Checked when the script loads: `unused` never runs, and its misspelling still fails.
    let (_, misspelled) = first(
        "load('@projections/openapi', 'openapi')\n\ndef unused(options):\n    return openapi.defualts(options)\n\ndef pipeline(options, inputs):\n    return openapi.defaults(options)\n",
    );
    assert_eq!(located(&misspelled), (Some("extract.star"), Some(4), Some("script/runtime")));
    assert!(misspelled.message.contains("defualts"), "{}", misspelled.message);
}

#[test]
fn a_script_reads_and_writes_numbers_past_64_bits_exactly() {
    let directory = tempfile::tempdir().unwrap();
    // No `serde_json::Number` holds the limit, so the document is written as text.
    let document = r#"{"openapi": "3.1.0", "info": {"title": "Limits", "version": "1"}, "paths": {"/items": {"get": {
        "operationId": "listItems", "x-limit": 18446744073709551616, "x-tag": "\ue000123", "responses": {"200": {"description": "ok"}}}}}}"#;
    std::fs::write(directory.path().join("openapi.json"), document).unwrap();
    let script = Script {
        path: "extract.star".to_owned(),
        source: r#"load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.OPERATIONS, stage("acme/limits", limits))

def limits(context):
    for operation in context.declarations(kind = "operation"):
        found = context.object(operation["id"])
        context.add({
            "id": "limit:" + operation["id"],
            "kind": "limit",
            "label": "limit",
            "data": {"next": found["x-limit"] + 1, "kind": type(found["x-limit"]), "tag": found["x-tag"]},
        }, evidence_from = [operation["id"]])
"#
        .to_owned(),
    };
    let (extraction, _) = run_on(directory.path(), "openapi.json", json!({}), |cx| collect_script(cx, &script));
    let extraction = extraction.unwrap();
    let limit = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["kind"] == "limit")
        .unwrap_or_else(|| panic!("no limit in {:?}", ids(&extraction)));
    assert_eq!(limit["data"]["next"], json!({"exactNumber": "18446744073709551617"}));
    assert_eq!(limit["data"]["kind"], "int");
    // A document's own string that starts with the mark is read and written as it wrote it.
    assert_eq!(limit["data"]["tag"], "\u{E000}123");
}

#[test]
fn literal_values_a_script_reads_and_writes_stay_as_written() {
    // A definition's inputs are literal: a string that starts with the integer mark is a string, never a number.
    let marked = "\u{E000}123";
    let source = r#"load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    if type(inputs["marker"]) != "string" or len(inputs["marker"]) != 4:
        fail("inputs.marker changed: " + repr(inputs["marker"]))
    marker = inputs["marker"]
    def mark(context):
        for operation in context.declarations(kind = "operation"):
            context.attribute(operation["id"], "marker", marker)
            context.add({"id": "marker:" + operation["id"], "kind": "marker", "label": marker, "data": {"marker": marker}})
    return openapi.defaults(options).after(openapi.OPERATIONS, stage("acme/marker", mark))
"#;
    let (extraction, _) = scripted(&extend_document(), source, json!({"marker": marked}));
    let extraction = extraction.unwrap();
    let added = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["kind"] == "marker")
        .unwrap_or_else(|| panic!("nothing added in {:?}", ids(&extraction)));
    assert_eq!(added["label"], marked);
    assert_eq!(added["data"]["marker"], marked);
    let operation = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["kind"] == "operation")
        .unwrap();
    assert_eq!(attribute(operation, "marker"), Some(marked));
}

#[test]
fn what_a_script_adds_reads_back_as_written_and_its_data_keeps_any_integer() {
    let marked = "\u{E000}123";
    let source = r#"load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    marker = inputs["marker"]
    def add(context):
        operation = context.declarations(kind = "operation")[0]["id"]
        context.add({"id": marker, "kind": "marker", "label": marker, "data": {"big": int("1" + "0" * 400)}})
        context.attribute(operation, marker, "ok")
    def read(context):
        added = [entity for entity in context.declarations(kind = "marker")]
        if added[0]["id"] != marker or context.declaration(marker)["label"] != marker:
            fail("an added ID or label changed: " + repr(added[0]["id"]))
    return openapi.defaults(options).after(openapi.OPERATIONS, stage("acme/add", add), stage("acme/read", read))
"#;
    let (extraction, _) = scripted(&extend_document(), source, json!({"marker": marked}));
    let extraction = extraction.unwrap();
    let added = entity(&extraction, marked);
    assert_eq!(added["data"]["big"], json!({"exactNumber": format!("1{}", "0".repeat(400))}));
    // The attribute's name, too, is written as the script gave it.
    let named: Vec<_> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|entity| attribute(entity, marked))
        .collect();
    assert_eq!(named, ["ok"]);
}

#[test]
fn data_that_contains_itself_fails_at_its_line() {
    let (_, cyclic) = first(
        "load('@projections/openapi', 'openapi')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return openapi.defaults(options).after(openapi.OPERATIONS, stage('acme/cycle', cycle))\n\ndef cycle(context):\n    data = []\n    data.append(data)\n    context.add({'id': 'cycle', 'kind': 'cycle', 'label': 'cycle', 'data': {'items': data}})\n",
    );
    assert_eq!(located(&cyclic), (Some("extract.star"), Some(10), Some("script/runtime")));
    assert!(cyclic.message.contains("contains itself"), "{}", cyclic.message);
}

#[test]
fn data_that_isnt_a_dict_or_nests_too_deeply_fails_at_its_line() {
    let script = |data: &str| {
        format!(
            "load('@projections/openapi', 'openapi')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return openapi.defaults(options).after(openapi.OPERATIONS, stage('acme/add', add))\n\ndef add(context):\n    data = {data}\n    context.add({{'id': 'added', 'kind': 'added', 'label': 'added', 'data': data}})\n"
        )
    };
    let (_, listed) = first(&script("[]"));
    assert_eq!(located(&listed), (Some("extract.star"), Some(9), Some("script/runtime")));
    assert!(listed.message.contains("data is a dict"), "{}", listed.message);
    // Built in a loop, so no call nests: only the conversion's bound stops it.
    let (_, deep) = first(&script("{}\n    for _ in range(10000):\n        data = {'inner': data}"));
    assert!(deep.message.contains("nest more than 48 deep"), "{}", deep.message);
    // 60 deep is within serde_json's bound but past what the Engine reads back inside an extraction.
    let (_, sixty) = first(&script("{}\n    for _ in range(60):\n        data = {'inner': data}"));
    assert!(sixty.message.contains("nest more than 48 deep"), "{}", sixty.message);
}

#[test]
fn json_decode_and_encode_keep_an_integer_past_64_bits_exact() {
    let source = r#"load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.OPERATIONS, stage("acme/json", add))

def add(context):
    big = json.decode("18446744073709551616")
    if json.encode(big + 1) != "18446744073709551617":
        fail("json.encode lost digits: " + json.encode(big + 1))
    context.add({"id": "big", "kind": "big", "label": "big", "data": {"next": big + 1}})
"#;
    let (extraction, _) = scripted(&extend_document(), source, json!({}));
    let extraction = extraction.unwrap();
    assert_eq!(
        entity(&extraction, "big")["data"]["next"],
        json!({"exactNumber": "18446744073709551617"})
    );
}

#[test]
fn a_script_runs_only_when_the_run_is_trusted() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("openapi.json"), extend_document().to_string()).unwrap();
    let definition = json!({"id": "api", "extractor": "openapi-spec", "inputs": {"document": "openapi.json"}});
    let context = Process::new(directory.path())
        .context(directory.path(), definition)
        .with_files(vec!["openapi.json".to_owned()]);
    let script = Script {
        path: "extract.star".to_owned(),
        source: "fail('never runs')\n".to_owned(),
    };
    let error = collect_script(&context, &script).unwrap_err();
    assert!(format!("{error:#}").contains("--trust"), "{error:#}");
}

#[test]
fn what_isnt_json_data_fails_at_its_line_rather_than_being_written_differently() {
    let script = |data: &str| {
        format!(
            "load('@projections/openapi', 'openapi')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return openapi.defaults(options).after(openapi.OPERATIONS, stage('acme/add', add))\n\ndef add(context):\n    context.add({{'id': 'added', 'kind': 'added', 'label': 'added', 'data': {data}}})\n"
        )
    };
    for (data, message) in [
        ("{'value': float('inf')}", "isn't a finite number"),
        ("{'value': float('nan')}", "isn't a finite number"),
        ("{'value': struct(text = 'x')}", "is a struct"),
    ] {
        let (_, failed) = first(&script(data));
        assert_eq!(located(&failed).1, Some(8), "{data}: {}", failed.message);
        assert!(failed.message.contains(message), "{data}: {}", failed.message);
    }
}

#[test]
fn a_relationship_never_takes_an_id_a_declaration_has() {
    let (_, taken) = first(
        "load('@projections/openapi', 'openapi')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return openapi.defaults(options).after(openapi.OPERATIONS, stage('acme/relate', relate))\n\ndef relate(context):\n    context.add({'id': 'a', 'kind': 'team', 'label': 'a'})\n    context.add({'id': 'b', 'kind': 'team', 'label': 'b'})\n    context.add({'id': 'contains:a:b', 'kind': 'team', 'label': 'clash'})\n    context.relate('contains', 'a', 'b')\n",
    );
    assert!(taken.message.contains("already named"), "{}", taken.message);
}

#[test]
fn an_operation_s_security_is_data_a_script_reads_without_parsing_the_attribute() {
    let document = json!({"openapi": "3.1.0", "info": {"title": "Pets", "version": "1"},
        "security": [{"api_key": []}],
        "components": {"securitySchemes": {
            "api_key": {"type": "apiKey", "in": "header", "name": "key"},
            "petstore_auth": {"type": "oauth2", "flows": {"implicit": {"authorizationUrl": "https://example.com", "scopes": {"read:pets": "read"}}}}}},
        "paths": {"/pets": {
            "get": {"operationId": "listPets", "responses": {"200": {"description": "ok"}}},
            "post": {"operationId": "addPet", "security": [{"petstore_auth": ["read:pets"]}, {}], "responses": {"200": {"description": "ok"}}},
            "delete": {"operationId": "deletePets", "security": [], "responses": {"200": {"description": "ok"}}}}},
        "webhooks": {"newPet": {"post": {"operationId": "newPet", "responses": {"200": {"description": "ok"}}}}}});
    let source = r#"load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.SECURITY, stage("acme/add", add), stage("acme/security", record))

# An operation a script adds has no object of its own, so the document's security applies to it.
def add(context):
    context.add({"id": "operation:added", "kind": "operation", "label": "GET /added", "data": {"method": "GET", "path": "/added"}})

def record(context):
    for declaration in context.declarations():
        if declaration["kind"] in ["operation", "webhook"]:
            context.add({"id": "security:" + declaration["id"], "kind": "security", "label": declaration["id"],
                         "data": {"security": declaration["security"]}})
        elif "security" in declaration:
            fail(declaration["kind"] + " has security")
    if context.declaration(context.declarations(kind = "operation")[0]["id"])["security"] == None:
        fail("declaration(id) has no security")
"#;
    let (extraction, _) = scripted(&document, source, json!({}));
    let extraction = extraction.unwrap();
    let security = |operation: &str| {
        let recorded = extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entity| entity["kind"] == "security" && entity["label"].as_str().is_some_and(|id| id.ends_with(operation)))
            .unwrap_or_else(|| panic!("no security for {operation} in {:?}", ids(&extraction)));
        recorded["data"]["security"].clone()
    };
    // The document's own when the operation declares none; its own otherwise, `{}` an alternative anyone meets.
    assert_eq!(security("listPets"), json!([{"api_key": []}]));
    assert_eq!(security("addPet"), json!([{"petstore_auth": ["read:pets"]}, {}]));
    assert_eq!(security("deletePets"), json!([]));
    assert_eq!(security("newPet"), json!([{"api_key": []}]));
    assert_eq!(security("operation:added"), json!([{"api_key": []}]));

    // A document that declares no security at all gives None.
    let (unsecured, _) = scripted(
        &json!({"openapi": "3.1.0", "info": {"title": "Open", "version": "1"},
            "paths": {"/open": {"get": {"operationId": "open", "responses": {"200": {"description": "ok"}}}}}}),
        "load('@projections/openapi', 'openapi')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return openapi.defaults(options).after(openapi.OPERATIONS, stage('acme/check', check))\n\ndef check(context):\n    if context.declarations(kind = 'operation')[0]['security'] != None:\n        fail('expected None')\n",
        json!({}),
    );
    unsecured.unwrap();
}
