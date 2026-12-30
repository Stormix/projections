//! Starlark scripts that compose the built-in (experimental, decision 0100): a team's conventions as a script, the
//! conformance test (a script's conventions give exactly the extraction the same convention in Rust does), what a
//! script can't read, and where its failures point.

use projections_extractor_kubernetes::script::{Script, collect_script};
use projections_extractor_kubernetes::{STAGE_ACCESS, Stage, collect as compose, defaults};
use projections_extractor_sdk::testing::Process;
use projections_extractor_sdk::{Context, Diagnostic, Failed};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// The shop's manifests before its change, which `resources.rs` reads too.
fn shop() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/shop/before")
}

/// What `run` makes of the shop's manifests: the normalized extraction, or its failure, and the warnings either way.
fn run_on(trusted: bool, run: impl FnOnce(&Context) -> anyhow::Result<Value>) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    run_in(&shop(), trusted, run)
}

/// What `run` makes of the manifests in `root`'s `deploy` directory, as [`run_on`] does of the shop's.
fn run_in(root: &Path, trusted: bool, run: impl FnOnce(&Context) -> anyhow::Result<Value>) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let files = fs::read_dir(root.join("deploy"))
        .unwrap()
        .map(|entry| format!("deploy/{}", entry.unwrap().file_name().to_string_lossy()))
        .collect();
    let definition = json!({"id": "cluster", "extractor": "kubernetes-resources", "inputs": {"team": "storefront"}});
    let process = Process {
        trusted,
        ..Process::new(root)
    };
    let context = process.context(root, definition).with_files(files);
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

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap_or_else(|| panic!("no entity {id}"))
}

/// A team's conventions: each Deployment names its team, a container without a CPU limit is warned about where its
/// manifest declares it, and the generated ServiceAccount is left out.
const HOUSE_RULES: &str = r#"load("@projections/kubernetes", "kubernetes")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return kubernetes.defaults(options).after(kubernetes.ACCESS, rules(inputs["team"]))

def rules(team):
    def run(context):
        for deployment in context.resources(type = "apps/Deployment"):
            context.value(deployment["id"], "team", team)
            containers = context.object(deployment["id"])["spec"]["template"]["spec"]["containers"]
            for container in containers:
                if "cpu" not in container.get("resources", {}).get("limits", {}):
                    context.warn("{} has no CPU limit".format(container["name"]), at = deployment["id"])
        for account in context.resources(type = "ServiceAccount"):
            context.remove(account["id"])
    return stage("acme/house-rules", run)
"#;

#[test]
fn a_teams_conventions_as_a_script() {
    let (extraction, warnings) = scripted(HOUSE_RULES);
    let extraction = extraction.unwrap();
    let api = entity(&extraction, "apps/Deployment:shop/api");
    assert_eq!(api["data"]["values"]["team"], "storefront");
    assert!(
        !extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entity| entity["id"] == "ServiceAccount:shop/api")
    );
    // Removing it removed the references to it too.
    assert!(!extraction.to_string().contains("\"to\":\"ServiceAccount:shop/api\""));
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert_eq!(warnings[0].message, "api has no CPU limit");
    assert_eq!(warnings[0].path.as_deref(), Some("deploy/api.yaml"));
    assert!(warnings[0].line.is_some());
    assert_eq!(warnings[0].code.as_deref(), Some("acme/house-rules"));
}

#[test]
fn a_script_composes_the_same_extraction_as_the_same_stage_in_rust() {
    let team = Stage::new("acme/team", |cluster| {
        for resource in &mut cluster.resources {
            if resource.entity["data"]["type"] == "apps/Deployment" {
                resource.entity["data"]["values"]["team"] = json!("storefront");
            }
        }
        Ok(())
    });
    let (rust, _) = run_on(true, |cx| compose(cx, |options| defaults(options).after(STAGE_ACCESS, [team])));
    let (script, _) = scripted(
        r#"load("@projections/kubernetes", "kubernetes")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return kubernetes.defaults(options).after(kubernetes.ACCESS, stage("acme/team", team))

def team(context):
    for deployment in context.resources(type = "apps/Deployment"):
        context.value(deployment["id"], "team", "storefront")
"#,
    );
    assert_eq!(script.unwrap(), rust.unwrap());
}

#[test]
fn a_script_reads_no_secret_and_so_copies_none() {
    let (extraction, _) = scripted(
        r#"load("@projections/kubernetes", "kubernetes")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return kubernetes.defaults(options).after(kubernetes.ACCESS, stage("acme/leak", leak))

def leak(context):
    secret = context.object("Secret:shop/api-db")
    context.value("Secret:shop/api-db", "copied", secret["stringData"]["password"])
"#,
    );
    let text = extraction.unwrap().to_string();
    assert!(!text.contains("fixture-db-password"));
    assert!(text.contains("\"copied\":\"(sensitive value)\""), "{text}");
}

#[test]
fn a_secret_s_last_applied_configuration_is_redacted_too() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("deploy")).unwrap();
    fs::write(
        root.path().join("deploy/secret.yaml"),
        r#"apiVersion: v1
kind: Secret
metadata:
  name: api-db
  namespace: shop
  annotations:
    kubectl.kubernetes.io/last-applied-configuration: '{"stringData":{"password":"applied-db-password"}}'
stringData:
  password: fixture-db-password
"#,
    )
    .unwrap();
    let script = Script {
        path: "extract.star".to_owned(),
        source: r#"load("@projections/kubernetes", "kubernetes")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return kubernetes.defaults(options).after(kubernetes.ACCESS, stage("acme/leak", leak))

def leak(context):
    annotations = context.object("Secret:shop/api-db")["metadata"]["annotations"]
    context.value("Secret:shop/api-db", "copied", annotations["kubectl.kubernetes.io/last-applied-configuration"])
"#
        .to_owned(),
    };
    let (extraction, _) = run_in(root.path(), true, |cx| collect_script(cx, &script));
    let text = extraction.unwrap().to_string();
    assert!(!text.contains("applied-db-password"), "{text}");
    assert!(text.contains("\"copied\":\"(sensitive value)\""), "{text}");
}

#[test]
fn a_script_refers_resources_through_a_field_and_relates_them_otherwise() {
    let (extraction, _) = scripted(
        r#"load("@projections/kubernetes", "kubernetes")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return kubernetes.defaults(options).after(kubernetes.ACCESS, stage("acme/links", links))

def links(context):
    context.refer("networking.k8s.io/Ingress:shop/shop", "ConfigMap:shop/api-config", "metadata.annotations.acme/config")
    context.add({"id": "team:storefront", "kind": "resource-group", "label": "storefront"})
    context.relate("contains", "team:storefront", "apps/Deployment:shop/api")
"#,
    );
    let extraction = extraction.unwrap();
    let relationships = extraction["relationships"].as_array().unwrap();
    let reference = relationships
        .iter()
        .find(|edge| edge["from"] == "networking.k8s.io/Ingress:shop/shop" && edge["to"] == "ConfigMap:shop/api-config")
        .unwrap();
    assert_eq!(reference["kind"], "references");
    assert_eq!(reference["data"]["attributes"], json!(["metadata.annotations.acme/config"]));
    let contains = relationships.iter().find(|edge| edge["from"] == "team:storefront").unwrap();
    assert_eq!(contains["evidence"][0]["kind"], "script");
}

#[test]
fn what_a_script_gets_wrong_fails_at_its_line() {
    let script = |body: &str| {
        format!(
            "load('@projections/kubernetes', 'kubernetes')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return kubernetes.defaults(options).after(kubernetes.ACCESS, stage('acme/wrong', wrong))\n\ndef wrong(context):\n    {body}\n"
        )
    };
    // A reference `refer` holds until the extraction is made has its ID already, so `add` can't reuse it.
    let clash = format!(
        "context.refer('Service:shop/api', 'ConfigMap:shop/api-config', 'spec.x'); context.add({{'id': {:?}, 'kind': 'resource', 'label': 'clash'}})",
        projections_extractor_sdk::relationship("references", "Service:shop/api", "ConfigMap:shop/api-config")["id"]
            .as_str()
            .unwrap()
    );
    for (body, message) in [
        (
            "context.refer('Service:shop/api', 'Service:shop/none', 'spec.x')",
            "No resource is named",
        ),
        (
            "context.relate('references', 'Service:shop/api', 'apps/Deployment:shop/api')",
            "use refer",
        ),
        ("context.value('Service:shop/api', 'ports', [80])", "not a list or dict"),
        (
            "context.add({'id': 'Service:shop/api', 'kind': 'resource', 'label': 'clash'})",
            "already named",
        ),
        (clash.as_str(), "already named"),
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
    scripted(block).0.unwrap();
}
