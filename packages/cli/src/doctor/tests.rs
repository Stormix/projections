use super::*;

#[test]
fn a_workspace_listing_that_fails_warns_rather_than_counting_none() {
    let workspace = json!({"strategy": "worktree", "source": "default", "reason": "a Git worktree"});
    let kept = json!({"workspace": workspace, "workspaces": [{}, {}]});
    let failed = json!({"workspace": workspace, "workspacesError": "Cannot list the workspaces: permission denied"});
    let workspace_item = |report: &Value| {
        environment_items(report, false)
            .into_iter()
            .find(|item| item["title"] == "Workspace")
            .unwrap()
    };
    assert_eq!(workspace_item(&kept)["status"], "pass");
    assert!(workspace_item(&kept)["message"].as_str().unwrap().ends_with("2 kept"));
    let item = workspace_item(&failed);
    assert_eq!(item["status"], "warn");
    assert!(item["message"].as_str().unwrap().contains("permission denied"), "{item}");
}

#[test]
fn a_lockfile_newer_than_its_extractor_reads_fails_once_before_it_runs() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("package.json"), r#"{"name":"app","workspaces":["packages/*"]}"#).unwrap();
    std::fs::write(
        root.path().join("bun.lock"),
        r#"{"lockfileVersion": 4, "workspaces": {}, "packages": {}}"#,
    )
    .unwrap();
    let definition = json!({"id": "workspace-dependencies", "extractor": "workspace-dependencies"});
    // Explore finds the same need of the candidate this definition adopts; doctor says it once.
    let files = ["bun.lock".to_owned(), "package.json".to_owned()];
    let message = lockfiles::unsupported(root.path(), &files, &definition).unwrap();
    let candidate =
        json!({"adopted": "workspace-dependencies", "definition": definition, "needs": [{"kind": "install", "message": message}]});
    let report = projection(
        root.path(),
        &files,
        &definition,
        &extractors::catalog(),
        &[candidate],
        &json!({}),
        &[],
    );
    let found: Vec<&Value> = report["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["message"] == message.as_str())
        .collect();
    assert_eq!(found.len(), 1, "{report}");
    assert_eq!((&found[0]["status"], &found[0]["title"]), (&json!("fail"), &json!("Lockfile")));
    assert!(message.starts_with("Cannot read bun.lock: lockfileVersion 4 is newer"), "{message}");
    assert_eq!(report["ok"], false);
}

#[test]
fn aspire_app_model_needs_nothing_installed_on_a_checkout_without_csharp() {
    let root = tempfile::tempdir().unwrap();
    let definition = json!({"id": "app-model", "extractor": "aspire-app-model"});
    let without = ["README.md".to_owned(), "src/app.py".to_owned()];
    assert!(dotnet::reads_no_csharp(&definition, &without));
    assert!(!dotnet::reads_no_csharp(&definition, &["src/Shop.AppHost/AppHost.cs".to_owned()]));
    assert!(!dotnet::reads_no_csharp(&json!({"extractor": "dotnet-di"}), &without));
    // Whatever `dotnet` this machine has, or none, nothing about it is asked of a checkout the built-in draws absent.
    let report = projection(root.path(), &without, &definition, &extractors::catalog(), &[], &json!({}), &[]);
    let items = report["items"].as_array().unwrap();
    assert!(
        !items
            .iter()
            .any(|item| item["title"] == ".NET runtime" || item["message"].as_str().is_some_and(|message| message.contains("dotnet"))),
        "{report}"
    );
}
