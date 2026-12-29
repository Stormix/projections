//! Starlark scripts that compose the built-in (experimental, decision 0100): the conformance test (the names a script
//! gives the configuration stage hold a secret exactly as a Rust stage's rule says they do), a team's conventions over
//! the graph, and where a script's failures point.

use projections_extractor_sdk::testing::Process;
use projections_extractor_sdk::{Context, Diagnostic, Failed, repository_files};
use projections_extractor_terraform_configuration::script::{Script, collect_script};
use projections_extractor_terraform_configuration::{STAGE_CONFIGURATION, Stage, defaults, extract, sensitive_name};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::rc::Rc;

const ROOT: &str = r#"module "db" {
  source = "./modules/db"
}

resource "aws_s3_bucket" "logs" {
  bucket = "acme-logs"
}
"#;

const DB: &str = r#"resource "aws_db_instance" "this" {
  engine   = "postgres"
  password = "fixture-db-password"
}

locals {
  reporting_dsn = "host=db user=app pass=fixture-dsn-password"
}
"#;

const EXAMPLE: &str = r#"resource "aws_s3_bucket" "demo" {
  bucket = "demo"
}
"#;

/// What `run` makes of the modules, in a run `trusted` or not: the normalized extraction, or its failure, and the
/// warnings either way.
fn run_on(trusted: bool, run: impl FnOnce(&Context) -> anyhow::Result<Value>) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    run_with(
        &[("main.tf", ROOT), ("modules/db/main.tf", DB), ("examples/basic/main.tf", EXAMPLE)],
        trusted,
        run,
    )
}

/// What `run` makes of the `.tf` files `files` (each a path and its text), as [`run_on`] does of the modules.
fn run_with(
    files: &[(&str, &str)],
    trusted: bool,
    run: impl FnOnce(&Context) -> anyhow::Result<Value>,
) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let root = tempfile::tempdir().unwrap();
    for (path, text) in files {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    let definition = json!({"id": "modules", "extractor": "terraform-modules", "inputs": {"team": "platform"}});
    let process = Process {
        trusted,
        ..Process::new(root.path())
    };
    let context = process
        .context(root.path(), definition)
        .with_files(repository_files(root.path()).unwrap());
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

/// The README's rule: a name that ends in `_dsn` holds a secret too.
const DSN: &str = r#"load("@projections/terraform", "terraform")

def pipeline(options, inputs):
    return terraform.defaults(options).replace(terraform.CONFIGURATION, terraform.configuration(secrets = ["*_dsn"]))
"#;

/// [`DSN`] as a Rust stage, as the README writes it.
fn dsn() -> Stage {
    Stage::new("dsn", |database| {
        database.secret = Rc::new(|name| sensitive_name(name) || name.ends_with("_dsn"));
        Ok(())
    })
}

#[test]
fn a_script_s_secret_names_hold_secrets_exactly_as_the_same_rule_in_rust() {
    let (script, _) = scripted(DSN);
    let (rust, _) = run_on(true, |cx| {
        extract(cx, |options| defaults(options).before(STAGE_CONFIGURATION, [dsn()]))
    });
    let script = script.unwrap();
    assert_eq!(script, rust.unwrap());
    let text = script.to_string();
    assert!(
        !text.contains("fixture-dsn-password") && !text.contains("fixture-db-password"),
        "{text}"
    );

    // Without it, the built-in's rule alone doesn't hear a secret in `reporting_dsn`.
    let (built_in, _) = run_on(true, |cx| extract(cx, defaults));
    let text = built_in.unwrap().to_string();
    assert!(
        text.contains("fixture-dsn-password") && !text.contains("fixture-db-password"),
        "{text}"
    );
}

#[test]
fn a_teams_conventions_over_the_graph() {
    let (extraction, warnings) = scripted(
        r#"load("@projections/terraform", "terraform")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return terraform.defaults(options).after(terraform.GRAPH, stage("acme/rules", rules(inputs["team"])))

def rules(team):
    def run(context):
        for module in context.entities(kind = "module"):
            directory = module["data"].get("directory")
            if directory == None:
                continue
            elif directory.startswith("examples/"):
                context.remove(module["id"])
            else:
                context.value(module["id"], "owner", team)
        for bucket in context.entities(type = "aws_s3_bucket"):
            if "versioning[0]" not in bucket["data"]["values"]:
                context.warn("no versioning", at = bucket["id"])
        password = context.entity("modules/db:aws_db_instance.this")["data"]["values"]["password"]
        if password != "(sensitive value)":
            fail("read a secret: " + password)
    return run
"#,
    );
    let extraction = extraction.unwrap();
    assert!(entity(&extraction, "module:examples/basic").is_none());
    assert!(entity(&extraction, "examples/basic:aws_s3_bucket.demo").is_none());
    assert_eq!(entity(&extraction, "module:modules/db").unwrap()["data"]["owner"], "platform");
    let at: Vec<(Option<&str>, Option<u64>, Option<&str>)> = warnings
        .iter()
        .map(|warning| (warning.path.as_deref(), warning.line, warning.code.as_deref()))
        .collect();
    assert_eq!(at, [(Some("main.tf"), Some(5), Some("acme/rules"))]);
}

#[test]
fn a_script_adds_and_relates() {
    let (extraction, _) = scripted(
        r#"load("@projections/terraform", "terraform")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return terraform.defaults(options).after(terraform.GRAPH, stage("acme/teams", teams))

def teams(context):
    context.add({"id": "team:platform", "kind": "group", "label": "platform"}, evidence_from = ["aws_s3_bucket.logs"])
    context.relate("owns", "team:platform", "aws_s3_bucket.logs")
"#,
    );
    let extraction = extraction.unwrap();
    let team = entity(&extraction, "team:platform").unwrap();
    assert_eq!(team["confidence"], "derived");
    assert_eq!(team["evidence"][0]["source"], "main.tf");
    assert_eq!(team["evidence"][1]["kind"], "script");
    assert!(
        extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["kind"] == "owns" && edge["from"] == "team:platform" && edge["to"] == "aws_s3_bucket.logs")
    );
}

#[test]
fn a_value_that_starts_with_the_integer_mark_is_a_string_to_the_built_in_and_a_script() {
    let files = [("main.tf", "module \"odd\" {\n  source = \"\u{E000}123\"\n}\n")];
    let (built_in, _) = run_with(&files, true, |cx| extract(cx, defaults));
    assert_eq!(entity(&built_in.unwrap(), "module.odd").unwrap()["data"]["source"], "\u{E000}123");
    let script = Script {
        path: "extract.star".to_owned(),
        source: r#"load("@projections/terraform", "terraform")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return terraform.defaults(options).after(terraform.GRAPH, stage("acme/copy", copy))

def copy(context):
    context.value("module.odd", "copied", context.entity("module.odd")["data"]["source"] + "!")
"#
        .to_owned(),
    };
    let (scripted, _) = run_with(&files, true, |cx| collect_script(cx, &script));
    assert_eq!(entity(&scripted.unwrap(), "module.odd").unwrap()["data"]["copied"], "\u{E000}123!");
}

#[test]
fn a_stage_before_the_graph_stage_has_no_entities_to_read() {
    let failed = first(
        r#"load("@projections/terraform", "terraform")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return terraform.defaults(options).before(terraform.GRAPH, stage("acme/early", early))

def early(context):
    context.entities()
"#,
    );
    assert_eq!(failed.line, Some(8), "{}", failed.message);
    assert!(failed.message.contains("put this stage after it"), "{}", failed.message);
}

#[test]
fn what_a_script_gets_wrong_fails_at_its_line() {
    let script = |body: &str| {
        format!(
            "load('@projections/terraform', 'terraform')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return terraform.defaults(options).after(terraform.GRAPH, stage('acme/wrong', wrong))\n\ndef wrong(context):\n    {body}\n"
        )
    };
    for (body, message) in [
        ("context.value('nowhere', 'owner', 'x')", "No module or declaration is named"),
        ("context.value('aws_s3_bucket.logs', 'tags', ['a'])", "not a list or dict"),
        (
            "context.value('aws_s3_bucket.logs', 'type', 'aws_s3_object')",
            "draws from the files",
        ),
        ("context.remove('nowhere')", "No module or declaration is named"),
        (
            "context.add({'id': 'aws_s3_bucket.logs', 'kind': 'resource', 'label': 'clash'})",
            "already named",
        ),
        (
            "context.relate('owns', 'aws_s3_bucket.logs', 'nowhere')",
            "No module or declaration is named",
        ),
        ("context.warn('lost', at = 'nowhere')", "No module or declaration is named"),
    ] {
        let failed = first(&script(body));
        assert_eq!(failed.line, Some(8), "{body}: {}", failed.message);
        assert!(failed.message.contains(message), "{body}: {}", failed.message);
    }
    for (factory, message) in [
        ("terraform.configuration(secrets = [''])", "nonempty string"),
        ("terraform.files(include = [''])", "inputs.include"),
    ] {
        let failed = first(&format!(
            "load('@projections/terraform', 'terraform')\n\ndef pipeline(options, inputs):\n    return [{factory}]\n"
        ));
        assert_eq!(failed.line, Some(4), "{factory}: {}", failed.message);
        assert!(failed.message.contains(message), "{factory}: {}", failed.message);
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
    let text = extraction.unwrap().to_string();
    assert!(!text.contains("fixture-dsn-password"), "{text}");
}
