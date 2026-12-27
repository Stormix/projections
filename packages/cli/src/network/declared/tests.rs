use serde_json::json;

use super::*;
use crate::network::Policy;

fn runner(offline: bool) -> Runner {
    Runner::new(std::env::temp_dir(), true).with_network(Policy { remote: false, offline })
}

#[test]
fn a_live_service_must_be_named_in_the_definition() {
    let what_if = json!({"id": "azure", "extractor": "azure-what-if", "inputs": {"templateFile": "main.bicep"}});
    let error = format!("{:#}", require_named(&what_if).unwrap_err());
    assert!(
        error.contains("Azure Resource Manager") && error.contains("\"network\": true"),
        "{error}"
    );
    assert!(error.contains("whatIfJsonPath"), "{error}");
    let mut named = what_if.clone();
    named["execution"] = json!({"network": true});
    assert!(require_named(&named).is_ok());
    // A saved result, or a registry, needs nothing named.
    assert!(require_named(&json!({"extractor": "azure-what-if", "inputs": {"whatIfJsonPath": "w.json"}})).is_ok());
    assert!(require_named(&json!({"extractor": "cargo-dependencies", "inputs": {}})).is_ok());
}

#[test]
fn offline_refuses_what_has_no_offline_mode_and_runs_the_rest_offline() {
    let restore = json!({"id": "packages", "extractor": "nuget-dependencies", "inputs": {}});
    let cargo = json!({"id": "crates", "extractor": "cargo-dependencies", "inputs": {}});
    let custom = json!({"id": "tool", "extractor": {"command": ["npx", "-y", "tool"]}, "execution": {"network": true}});
    let offline = runner(true);
    let error = format!("{:#}", refuse_offline(&offline, &restore).unwrap_err());
    assert!(
        error.contains("NuGet feeds") && error.contains("--offline") && error.contains("assetsPaths"),
        "{error}"
    );
    let error = format!("{:#}", refuse_offline(&offline, &custom).unwrap_err());
    assert!(error.contains("execution.network"), "{error}");
    assert!(refuse_offline(&offline, &cargo).is_ok());
    let mut environment = BTreeMap::new();
    add_offline_variables(&offline, &mut environment);
    assert_eq!(environment["CARGO_NET_OFFLINE"], "true");
    assert_eq!(environment["GIT_NO_LAZY_FETCH"], "1");
    // Online, every one runs, with no offline variables.
    let online = runner(false);
    for definition in [&restore, &cargo, &custom] {
        assert!(refuse_offline(&online, definition).is_ok());
    }
    let mut environment = BTreeMap::new();
    add_offline_variables(&online, &mut environment);
    assert!(environment.is_empty());
}

#[test]
fn an_extractor_may_use_the_network_when_it_declares_it_and_the_run_is_online() {
    let cargo = json!({"extractor": "cargo-dependencies", "inputs": {}});
    let files = json!({"extractor": "github-actions-jobs", "inputs": {}});
    let named = json!({"extractor": {"command": ["tool"]}, "execution": {"network": true}});
    assert!(allowed(&runner(false), &cargo, false));
    assert!(allowed(&runner(false), &named, false));
    assert!(!allowed(&runner(false), &files, false));
    assert!(!allowed(&runner(true), &cargo, false));
    // A container has no network: only what the definition says reaches it, which the container refuses.
    assert!(!allowed(&runner(false), &cargo, true));
    assert!(allowed(&runner(false), &named, true));
}

#[test]
fn a_need_is_described_for_explore_doctor_and_hosts() {
    let described = |definition: serde_json::Value| describe(&definition);
    assert_eq!(
        described(json!({"extractor": "cargo-dependencies", "inputs": {}})).as_deref(),
        Some("may download from the crates registry (cargo metadata)")
    );
    assert!(
        described(json!({"extractor": "terraform-infrastructure", "inputs": {}}))
            .unwrap()
            .contains("a live service")
    );
    assert!(
        described(json!({"extractor": "spring-di", "inputs": {}}))
            .unwrap()
            .starts_with("reaches Maven")
    );
    assert!(described(json!({"extractor": {"command": ["t"]}, "execution": {"network": true}})).is_some());
    assert_eq!(described(json!({"extractor": "github-actions-jobs", "inputs": {}})), None);
}

#[test]
fn the_summary_says_what_offline_does() {
    let summary = |definition: serde_json::Value| summary(&definition).unwrap();
    assert_eq!(
        summary(json!({"extractor": "cargo-dependencies", "inputs": {}})),
        "Its extractor may download from the crates registry (cargo metadata); --offline runs its tools offline"
    );
    assert!(
        summary(json!({"extractor": "nuget-dependencies", "inputs": {}}))
            .ends_with("--offline refuses it: read restored assets with assetsPaths")
    );
    assert!(summary(json!({"extractor": {"command": ["t"]}, "execution": {"network": true}})).ends_with("--offline refuses it"));
}

#[test]
fn a_need_met_only_with_remote_use_is_allowed_only_with_remote_or_the_definition_saying_so() {
    let chart = json!({"id": "stack", "extractor": "kubernetes-resources", "inputs": {"helm": {"chart": "charts/stack"}}});
    let with = |remote: bool, offline: bool| Runner::new(std::env::temp_dir(), true).with_network(Policy { remote, offline });
    assert!(!allowed(&with(false, false), &chart, false), "the default fetches nothing");
    assert!(allowed(&with(true, false), &chart, false));
    assert!(!allowed(&with(true, true), &chart, false), "offline wins");
    let mut named = chart.clone();
    named["execution"] = json!({"network": true});
    assert!(allowed(&with(false, false), &named, false));
    // A registry need without the restriction is allowed whenever the run isn't offline, as before.
    let cargo = json!({"id": "crates", "extractor": "cargo-dependencies", "inputs": {}});
    assert!(allowed(&with(false, false), &cargo, false));
    let said = describe(&chart).unwrap();
    assert!(
        said.starts_with("may download from the chart repositories") && said.ends_with("only with --remote"),
        "{said}"
    );
    assert!(!describe(&named).unwrap().ends_with("only with --remote"));
    // Offline, the chart still renders from what charts/ holds.
    assert!(refuse_offline(&with(false, true), &chart).is_ok());
}
