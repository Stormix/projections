//! Starlark scripts that compose the built-in (experimental, decision 0100): a team's conventions as a script, the
//! conformance test (a script's conventions give exactly the extraction the same convention in Rust does), the
//! directives a script reads, and where a script's failures point.

use projections_extractor_graphql::script::{Script, collect_script};
use projections_extractor_graphql::{STAGE_DIRECTIVES, Stage, collect, defaults};
use projections_extractor_sdk::testing::Process;
use projections_extractor_sdk::{Context, Diagnostic, Failed};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// A schema with an internal field and type, an owner in a type's description, and a directive with arguments.
const SCHEMA: &str = r#"directive @internal on FIELD_DEFINITION | OBJECT
directive @limits(tier: Tier, burst: Int, ceiling: Int, regions: [String]) on FIELD_DEFINITION

enum Tier { FREE PAID }

type Query {
  me: User
  debugCache: CacheStats @internal
  search(text: String!): [User!]! @limits(tier: PAID, burst: 20, ceiling: 123456789012345678901234567890, regions: ["eu", "us"])
}

"""
A person who signs in.
Owner: identity
"""
type User {
  id: ID!
  name: String
}

type CacheStats @internal {
  hits: Int!
}
"#;

/// What `run` makes of [`SCHEMA`], in a run `trusted` or not: the normalized extraction, or its failure, and the
/// warnings either way.
fn run_on(trusted: bool, run: impl FnOnce(&Context) -> anyhow::Result<Value>) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    run_with(SCHEMA, trusted, run)
}

/// What `run` makes of `schema`, as [`run_on`] does of [`SCHEMA`].
fn run_with(schema: &str, trusted: bool, run: impl FnOnce(&Context) -> anyhow::Result<Value>) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("schema.graphql"), schema).unwrap();
    let definition = json!({"id": "graphql", "extractor": "graphql-schema", "inputs": {"team": "identity"}});
    let process = Process {
        trusted,
        ..Process::new(root.path())
    };
    let context = process
        .context(root.path(), definition)
        .with_files(vec!["schema.graphql".to_owned()]);
    let extraction = run(&context)
        .and_then(|extraction| context.finish(extraction))
        .map(|extraction| projections_engine::normalize(&extraction, "").unwrap());
    (extraction, context.warnings())
}

/// The extraction `source`, a script named `extract.star`, composes, in a trusted run.
fn scripted(source: &str) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let script = Script {
        path: "extract.star".to_owned(),
        source: source.to_owned(),
    };
    run_on(true, |cx| collect_script(cx, &script))
}

/// The first diagnostic of the failure `source` ends with.
fn first(source: &str) -> Diagnostic {
    let error = scripted(source).0.expect_err("the script should fail");
    let failed = error
        .downcast_ref::<Failed>()
        .unwrap_or_else(|| panic!("not a reported failure: {error:#}"));
    failed.first.clone().expect("a first diagnostic")
}

fn entity<'a>(extraction: &'a Value, id: &str) -> Option<&'a Value> {
    extraction["entities"].as_array().unwrap().iter().find(|entity| entity["id"] == id)
}

/// The library README's conventions: a field or type marked `@internal` isn't part of the published schema, and the
/// team that owns a type, on an `Owner:` line of its description, is an attribute of it.
const CONVENTIONS: &str = r#"load("@projections/graphql", "graphql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return graphql.defaults(options).after(graphql.DIRECTIVES, stage("acme/conventions", conventions))

def conventions(context):
    for declaration in context.declarations():
        internal = [d for d in declaration["directives"] if d["name"] == "internal"]
        if internal and context.declaration(declaration["id"]):
            context.remove(declaration["id"])
    for declaration in context.declarations():
        for line in declaration["data"].get("description", "").splitlines():
            if line.startswith("Owner: "):
                context.attribute(declaration["id"], "owner", line[len("Owner: "):])
"#;

/// [`CONVENTIONS`] as a Rust stage, as the library's README writes it.
fn conventions() -> Stage {
    Stage::new("acme/conventions", |api| {
        let internal: Vec<String> = api
            .declarations
            .iter()
            .filter(|declaration| declaration.directive("internal").is_some())
            .map(|declaration| declaration.id().to_owned())
            .collect();
        for id in internal {
            api.remove(&id);
        }
        for declaration in &mut api.declarations {
            let owner = declaration
                .description
                .as_deref()
                .and_then(|description| description.lines().find_map(|line| line.strip_prefix("Owner: ")))
                .map(str::to_owned);
            if let Some(owner) = owner {
                declaration.attribute("owner", &owner);
            }
        }
        Ok(())
    })
}

#[test]
fn a_script_composes_the_same_extraction_as_the_same_stage_in_rust() {
    let (script, _) = scripted(CONVENTIONS);
    let (rust, _) = run_on(true, |cx| {
        collect(cx, |options| defaults(options).after(STAGE_DIRECTIVES, [conventions()]))
    });
    let script = script.unwrap();
    assert_eq!(script, rust.unwrap());
    assert!(entity(&script, "type:CacheStats").is_none());
    assert!(entity(&script, "type:Query.debugCache").is_none());
    assert_eq!(
        entity(&script, "type:User").unwrap()["data"]["attributes"],
        json!([{"name": "owner", "value": "identity"}])
    );
}

#[test]
fn a_script_reads_a_directive_s_arguments_as_the_schema_writes_them() {
    let (extraction, warnings) = scripted(
        r#"load("@projections/graphql", "graphql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return graphql.defaults(options).after(graphql.DIRECTIVES, stage("acme/limits", limits))

def limits(context):
    search = context.declaration("type:Query.search")
    arguments = [d for d in search["directives"] if d["name"] == "limits"][0]["arguments"]
    if arguments != {"tier": "PAID", "burst": 20, "ceiling": 123456789012345678901234567890, "regions": ["eu", "us"]}:
        fail("unexpected arguments: {}".format(arguments))
    context.attribute(search["id"], "ceiling", str(arguments["ceiling"] + 1))
    if context.declaration("type:User")["directives"] != []:
        fail("User has no directives")
"#,
    );
    let extraction = extraction.unwrap();
    let attributes = entity(&extraction, "type:Query.search").unwrap()["data"]["attributes"].clone();
    assert!(
        attributes
            .as_array()
            .unwrap()
            .contains(&json!({"name": "ceiling", "value": "123456789012345678901234567891"})),
        "{attributes}"
    );
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn a_description_that_starts_with_the_integer_mark_is_a_string_to_the_built_in_and_a_script() {
    let schema = "\"\u{E000}123\"\ntype Query { me: String }\n";
    let (built_in, _) = run_with(schema, true, |cx| collect(cx, defaults));
    let built_in = built_in.unwrap();
    assert_eq!(entity(&built_in, "type:Query").unwrap()["data"]["description"], "\u{E000}123");
    let script = Script {
        path: "extract.star".to_owned(),
        source: r#"load("@projections/graphql", "graphql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return graphql.defaults(options).after(graphql.DIRECTIVES, stage("acme/first", first))

def first(context):
    query = context.declaration("type:Query")
    context.attribute(query["id"], "first", query["data"]["description"].splitlines()[0])
"#
        .to_owned(),
    };
    let (scripted, _) = run_with(schema, true, |cx| collect_script(cx, &script));
    assert_eq!(
        entity(&scripted.unwrap(), "type:Query").unwrap()["data"]["attributes"],
        json!([{"name": "first", "value": "\u{E000}123"}])
    );
}

#[test]
fn a_directive_argument_no_json_number_holds_fails_at_the_script_s_line() {
    let schema = "directive @limits(ceiling: Float) on OBJECT\n\ntype Query @limits(ceiling: 1e400) { me: String }\n";
    let script = Script {
        path: "extract.star".to_owned(),
        source: "load('@projections/graphql', 'graphql')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return graphql.defaults(options).after(graphql.DIRECTIVES, stage('acme/read', read))\n\ndef read(context):\n    context.declarations()\n".to_owned(),
    };
    let (result, _) = run_with(schema, true, |cx| collect_script(cx, &script));
    let error = result.unwrap_err();
    let failed = error.downcast_ref::<Failed>().unwrap_or_else(|| panic!("{error:#}"));
    let first = failed.first.clone().unwrap();
    assert_eq!(first.line, Some(8), "{}", first.message);
    assert!(
        first
            .message
            .contains("type:Query's directive @limits has an argument ceiling: 1e400"),
        "{}",
        first.message
    );
}

#[test]
fn a_script_adds_relates_and_warns_where_the_schema_declares() {
    let (extraction, warnings) = scripted(
        r#"load("@projections/graphql", "graphql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return graphql.defaults(options).after(graphql.TYPES, stage("acme/teams", teams(inputs["team"])))

def teams(team):
    def run(context):
        context.add({"id": "team:" + team, "kind": "group", "label": team}, evidence_from = ["type:User"])
        context.relate("contains", "team:" + team, "type:User")
        context.warn("no description", at = "type:CacheStats")
        context.warn("a note")
    return run
"#,
    );
    let extraction = extraction.unwrap();
    let team = entity(&extraction, "team:identity").unwrap();
    assert_eq!(team["confidence"], "derived");
    assert_eq!(team["evidence"][0]["source"], "schema.graphql");
    assert_eq!(team["evidence"][1]["kind"], "script");
    assert!(
        extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["from"] == "team:identity" && edge["to"] == "type:User" && edge["kind"] == "contains")
    );
    let at: Vec<(Option<&str>, Option<u64>)> = warnings.iter().map(|warning| (warning.path.as_deref(), warning.line)).collect();
    assert_eq!(at, [(Some("schema.graphql"), Some(21)), (Some("extract.star"), Some(12))]);
}

#[test]
fn what_a_script_gets_wrong_fails_at_its_line() {
    let script = |body: &str| {
        format!(
            "load('@projections/graphql', 'graphql')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return graphql.defaults(options).after(graphql.DIRECTIVES, stage('acme/wrong', wrong))\n\ndef wrong(context):\n    {body}\n"
        )
    };
    for (body, message) in [
        ("context.remove('type:Nowhere')", "No declaration is named"),
        ("context.attribute('type:User', '', 'x')", "nonempty string"),
        (
            "context.add({'id': 'type:User', 'kind': 'type', 'label': 'clash'})",
            "already named",
        ),
        ("context.add({'id': 'team:x', 'kind': 'group'})", "nonempty string \"label\""),
        ("context.relate('contains', 'type:User', 'type:Nowhere')", "No declaration is named"),
        ("context.warn('lost', at = 'type:Nowhere')", "No declaration is named"),
    ] {
        let failed = first(&script(body));
        assert_eq!(failed.line, Some(8), "{body}: {}", failed.message);
        assert!(failed.message.contains(message), "{body}: {}", failed.message);
    }
}

#[test]
fn a_script_runs_only_when_the_run_is_trusted() {
    let script = Script {
        path: "extract.star".to_owned(),
        source: "fail('never runs')\n".to_owned(),
    };
    let (result, _) = run_on(false, |cx| collect_script(cx, &script));
    let error = result.unwrap_err();
    assert!(format!("{error:#}").contains("--trust"), "{error:#}");
}

#[test]
fn the_readme_s_script_runs() {
    let readme = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("README.md")).unwrap();
    let block = readme
        .split("```python\n")
        .nth(1)
        .and_then(|rest| rest.split("```").next())
        .expect("a Starlark block in the README");
    let (extraction, _) = scripted(block);
    let extraction = extraction.unwrap();
    assert!(entity(&extraction, "type:CacheStats").is_none());
    assert_eq!(
        entity(&extraction, "type:User").unwrap()["data"]["attributes"],
        json!([{"name": "owner", "value": "identity"}])
    );
}
