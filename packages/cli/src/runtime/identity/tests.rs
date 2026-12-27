use crate::runtime::Runner;

#[test]
fn an_offline_run_has_another_environment_so_its_extractions_are_never_reused_online() {
    let definition = serde_json::json!({"id": "probe", "extractor": {"command": ["probe"]}});
    let online = Runner::new(std::env::temp_dir(), false);
    let offline = online.clone().with_network(crate::network::Policy {
        remote: false,
        offline: true,
    });
    assert_ne!(online.fingerprint(&definition).unwrap(), offline.fingerprint(&definition).unwrap());
}

#[test]
fn a_run_with_remote_use_never_reuses_an_extraction_whose_need_only_remote_use_meets() {
    let chart = serde_json::json!({"id": "chart", "extractor": "kubernetes-resources", "inputs": {"helm": {"chart": "charts/app"}}});
    let plain = serde_json::json!({"id": "plain", "extractor": "kubernetes-resources", "inputs": {}});
    let default = Runner::new(std::env::temp_dir(), false);
    let remote = default.clone().with_network(crate::network::Policy {
        remote: true,
        offline: false,
    });
    assert_eq!(default.remote_network(&chart), Some(false));
    assert_eq!(remote.remote_network(&chart), Some(true));
    assert_eq!(remote.remote_network(&plain), None);
}
