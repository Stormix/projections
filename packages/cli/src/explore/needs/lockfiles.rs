//! Lockfile needs: a version the extractor doesn't read, or a workspace with lockfiles for several package managers
//! and no manager selected. Extraction fails until Projections is upgraded or the manager is configured, respectively.

use serde_json::Value;
use std::path::Path;

/// A lockfile version that needs a newer Projections, or a package manager that must be selected.
pub(super) fn detect(root: &Path, files: &[String], candidate: &Value) -> Vec<super::Need> {
    let definition = &candidate["definition"];
    let mut needs: Vec<super::Need> = crate::doctor::lockfiles::unsupported(root, files, definition)
        .map(|message| super::Need::new(super::Kind::Install, message))
        .into_iter()
        .collect();
    if definition["extractor"] == "workspace-dependencies" {
        let project = crate::project::directory(root);
        let scope = crate::runtime::effective_scope(definition);
        let in_scope = |file: &str| match &scope {
            None => true,
            Some(scope) => crate::project::resolve(file).is_ok_and(|path| crate::runtime::scope::within(scope, &path)),
        };
        let scoped: Vec<String> = files.iter().filter(|file| in_scope(file)).cloned().collect();
        let read = |file: &str| {
            if scoped.iter().any(|listed| listed == file) {
                projections_extractor_sdk::read_source(&project, file).ok()
            } else {
                None
            }
        };
        if let Some(lockfiles) = projections_extractor_catalog::candidacy::workspace_unchosen_package_manager(definition, &scoped, &read) {
            let mut need = super::Need::new(
                super::Kind::Configuration,
                format!(
                    "set inputs.packageManager or package.json packageManager: lockfiles for several package managers are present ({})",
                    lockfiles.join(", ")
                ),
            );
            need.blocking = true;
            needs.push(need);
        }
    }
    needs
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn package_manager_ambiguity_follows_the_extractor_selection() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("web")).unwrap();
        std::fs::write(root.path().join("web/package.json"), "{}").unwrap();
        let files = [
            "web/package.json",
            "web/package-lock.json",
            "web/npm-shrinkwrap.json",
            "web/bun.lock",
        ]
        .map(str::to_owned);
        let mut candidate = json!({"definition": {"extractor": "workspace-dependencies", "inputs": {"root": "web"}}});
        let found = super::detect(root.path(), &files, &candidate);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].kind, super::super::Kind::Configuration);
        assert!(found[0].blocking);
        assert!(found[0].message.contains("web/package-lock.json"));
        assert!(found[0].message.contains("web/bun.lock"));
        let proposal = json!({"id": "deps", "needs": [found[0].json()]});
        let (swept, blocked) = crate::sweep::needs::split(&[proposal], vec!["deps".to_owned()]);
        assert!(swept.is_empty());
        assert_eq!(blocked[0]["status"], "blocked");
        assert!(blocked[0]["failed"].is_null());

        candidate["definition"]["inputs"]["packageManager"] = json!("npm");
        assert!(super::detect(root.path(), &files, &candidate).is_empty());
        candidate["definition"]["inputs"]["packageManager"] = json!(null);
        assert!(super::detect(root.path(), &files[..3], &candidate).is_empty());
        std::fs::write(root.path().join("web/package.json"), r#"{"packageManager":"bun@1.2.0"}"#).unwrap();
        assert!(super::detect(root.path(), &files, &candidate).is_empty());
        candidate["definition"]["extractor"] = json!("cargo-dependencies");
        assert!(super::detect(root.path(), &files, &candidate).is_empty());
    }

    #[test]
    fn a_lockfile_newer_than_its_extractor_reads_is_a_need() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("package.json"), r#"{"name":"app"}"#).unwrap();
        std::fs::write(
            root.path().join("bun.lock"),
            r#"{"lockfileVersion": 4, "workspaces": {}, "packages": {}}"#,
        )
        .unwrap();
        let candidate = json!({"definition": {"id": "workspace-dependencies", "extractor": "workspace-dependencies"}});
        let files = ["bun.lock".to_owned(), "package.json".to_owned()];
        let found = super::detect(root.path(), &files, &candidate);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(
            found[0].message.starts_with("Cannot read bun.lock: lockfileVersion 4 is newer"),
            "{found:?}"
        );
        // A lockfile extraction doesn't list (Git ignores it) isn't read; nor is another extractor's.
        assert!(super::detect(root.path(), &files[1..], &candidate).is_empty());
        assert!(super::detect(root.path(), &files, &json!({"definition": {"extractor": "cargo-dependencies"}})).is_empty());
        // Nor is a symlink, which extraction refuses: it may name what never ends (`/dev/zero`).
        #[cfg(unix)]
        {
            std::fs::rename(root.path().join("bun.lock"), root.path().join("old.lock")).unwrap();
            std::os::unix::fs::symlink(root.path().join("old.lock"), root.path().join("bun.lock")).unwrap();
            assert!(super::detect(root.path(), &files, &candidate).is_empty());
        }
        // The version it reads needs nothing.
        std::fs::remove_file(root.path().join("bun.lock")).unwrap();
        std::fs::write(
            root.path().join("bun.lock"),
            r#"{"lockfileVersion": 3, "workspaces": {}, "packages": {}}"#,
        )
        .unwrap();
        assert!(super::detect(root.path(), &files, &candidate).is_empty());
    }
}
