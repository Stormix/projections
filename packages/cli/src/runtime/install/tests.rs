use super::*;
use serde_json::json;

#[test]
fn node_programs_and_typescript_built_ins_read_node_packages() {
    assert!(reads_node_packages(&json!({"extractor": "typescript-public-api"})));
    assert!(reads_node_packages(&json!({"extractor": "nestjs-di"})));
    assert!(!reads_node_packages(&json!({"extractor": "cargo-dependencies"})));
    assert!(reads_node_packages(&json!({"extractor": {"command": ["node", "extract.mjs"]}})));
    assert!(reads_node_packages(
        &json!({"extractor": {"command": ["/usr/local/bin/bun", "extract.ts"]}})
    ));
    assert!(!reads_node_packages(&json!({"extractor": {"command": ["python3", "extract.py"]}})));
}

/// A revision of `files` on disk, as a temporary materialization.
fn revision(files: &[(&str, &str)]) -> Revision {
    let directory = tempfile::tempdir().unwrap();
    for (path, text) in files {
        let file = directory.path().join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    }
    let mut names: Vec<String> = files.iter().map(|(path, _)| (*path).to_owned()).collect();
    names.sort();
    Revision {
        storage: super::super::revision::Storage::Temporary(directory),
        entries: names.iter().map(|path| (path.clone(), ("100644".to_owned(), None))).collect(),
        files: names,
        skipped: Vec::new(),
        unwritable: Default::default(),
        repository: json!({"ref": "test"}),
        tree: None,
        identity: Default::default(),
    }
}

fn install(files: &[(&str, &str)], definition: Value, differing: &[&str]) -> Option<Install> {
    let examined = revision(files);
    let differing: Vec<String> = differing.iter().map(|path| (*path).to_owned()).collect();
    Runner::new(std::env::temp_dir(), true).node_install(&examined, &definition, &differing)
}

#[test]
fn npm_shrinkwrap_governs_before_package_lock() {
    let files = [("npm-shrinkwrap.json", "{}"), ("package-lock.json", "{}"), ("index.ts", "")];
    let definition = json!({"extractor": "typescript-public-api"});
    let found = install(&files, definition.clone(), &["npm-shrinkwrap.json"]).unwrap();
    assert_eq!(found.lockfiles, ["npm-shrinkwrap.json"]);
    assert!(install(&files, definition, &["package-lock.json"]).is_none());
}

#[test]
fn a_module_named_with_its_class_is_governed_by_its_own_lockfile() {
    let files = [("apps/api/package-lock.json", "{}"), ("apps/api/src/app.module.ts", "")];
    let definition = json!({"extractor": "nestjs-di", "inputs": {"module": "apps/api/src/app.module.ts#AppModule"}});
    let found = install(&files, definition, &["apps/api/package-lock.json"]).unwrap();
    assert_eq!(found.environment.prepare[0].directory, "apps/api");
}

#[test]
fn yarn_berry_is_told_by_its_lockfile_or_declared_version() {
    let definition = json!({"extractor": "typescript-public-api"});
    // On Windows the program is resolved to its full path; compare its name.
    let run = |files: &[(&str, &str)]| {
        let mut run = install(files, definition.clone(), &["yarn.lock"]).unwrap().environment.prepare[0]
            .run
            .clone();
        run[0] = Path::new(&run[0]).file_stem().unwrap().to_string_lossy().into_owned();
        run.join(" ")
    };
    let berry = "yarn install --immutable --mode=skip-build";
    assert_eq!(run(&[("yarn.lock", "__metadata:\n  version: 8\n")]), berry);
    assert!(run(&[("yarn.lock", "# yarn lockfile v1\n")]).contains("--frozen-lockfile"));
    // An unreadable lockfile (here, a directory) falls back to packageManager.
    let declared = [("yarn.lock/x", ""), ("package.json", r#"{"packageManager":"yarn@4.5.0"}"#)];
    let examined = revision(&declared);
    let runner = Runner::new(std::env::temp_dir(), true);
    assert!(runner.yarn_berry(&examined, "", "yarn.lock"));
}

#[test]
fn a_renderers_lockfile_is_never_installed_beside_the_projects_own() {
    let files = [
        ("package-lock.json", "{}"),
        (".projections/surface/renderer/package-lock.json", "{}"),
        (".projections/surface/renderer/package.json", "{}"),
    ];
    let definition = json!({"extractor": {"command": ["node", "extract.mjs"]},
        "inputs": {"package": ".projections/surface/renderer/package.json"}});
    // The root's differs: only it is installed.
    let found = install(&files, definition.clone(), &["package-lock.json"]).unwrap();
    assert_eq!(found.lockfiles, ["package-lock.json"]);
    assert_eq!(found.environment.prepare.len(), 1);
    // Only the renderer's differs: nothing is.
    assert!(install(&files, definition, &[".projections/surface/renderer/package-lock.json"]).is_none());
}

#[test]
fn a_lockfile_path_with_glob_characters_is_its_own_key() {
    let files = [("apps/web[1]/package-lock.json", "{}"), ("apps/web[1]/index.ts", "")];
    let definition = json!({"extractor": "typescript-public-api", "inputs": {"entrypoints": ["apps/web[1]/index.ts"]}});
    let found = install(&files, definition, &["apps/web[1]/package-lock.json"]).unwrap();
    let listed = ["apps/web[1]/package-lock.json".to_owned(), "apps/web1/package-lock.json".to_owned()];
    assert_eq!(found.environment.prepare[0].matches(&listed).unwrap(), [&listed[0]]);
}

/// A generated step names its package manager bare, so its run finds it as it finds any program, never in the
/// repository on Windows, and its availability is checked the same way.
#[test]
fn a_generated_step_names_its_package_manager_bare_for_its_run_to_find() {
    let files = [("package-lock.json", "{}"), ("index.ts", "")];
    let definition = json!({"extractor": "typescript-public-api", "inputs": {"entrypoints": ["index.ts"]}});
    let found = install(&files, definition, &["package-lock.json"]).unwrap();
    assert_eq!(found.environment.prepare[0].run[0], "npm");
}

#[test]
#[cfg(windows)]
fn a_package_manager_in_the_repository_on_path_is_available_but_one_in_a_relative_directory_isnt() {
    let files = [("package-lock.json", "{}"), ("index.ts", "")];
    let definition = json!({"extractor": "typescript-public-api", "inputs": {"entrypoints": ["index.ts"]}});
    let install = install(&files, definition, &["package-lock.json"]).unwrap();
    let repository = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(repository.path().join("bin")).unwrap();
    std::fs::write(repository.path().join("bin").join("npm.cmd"), "").unwrap();
    let state = tempfile::tempdir().unwrap();
    let records = crate::environment::Records::new(state.path().to_path_buf());
    let keys = std::collections::BTreeMap::from([(install.environment.prepare[0].id.clone(), "new".to_owned())]);
    // An install runs under --trust, where the repository already runs its own code.
    let inside = std::env::join_paths([repository.path().join("bin")]).unwrap();
    assert_eq!(install.unavailable(Some(&inside), &keys, &records), None);
    let relative = std::ffi::OsString::from("bin");
    assert!(install.unavailable(Some(&relative), &keys, &records).is_some());
}

#[test]
#[cfg(unix)]
fn every_step_from_the_first_due_one_needs_its_package_manager() {
    let step = |id: &str, program: &str| crate::environment::Step {
        id: id.to_owned(),
        run: vec![program.to_owned(), "install".to_owned()],
        key: vec![format!("{id}/lockfile")],
        directory: id.to_owned(),
        environment: Vec::new(),
        timeout_ms: TIMEOUT_MS,
    };
    let install = Install {
        environment: Environment {
            path: ".github/projections/environment.json".to_owned(),
            prepare: vec![step("npm", "npm"), step("yarn", "yarn")],
            toolchain: Vec::new(),
            strategy: None,
            devcontainer: None,
        },
        lockfiles: vec!["npm/package-lock.json".to_owned(), "yarn/yarn.lock".to_owned()],
        declared: vec![None, None],
        differing: Vec::new(),
    };
    let keys = std::collections::BTreeMap::from([("npm".to_owned(), "new".to_owned()), ("yarn".to_owned(), "same".to_owned())]);
    let state = tempfile::tempdir().unwrap();
    std::fs::write(
        state.path().join("prepare.json"),
        json!({"steps": {"npm": {"status": "succeeded", "key": "old"}, "yarn": {"status": "succeeded", "key": "same"}}}).to_string(),
    )
    .unwrap();
    let records = crate::environment::Records::new(state.path().to_path_buf());
    let bin = tempfile::tempdir().unwrap();
    let executable = |name: &str| {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(bin.path().join(name), "").unwrap();
        std::fs::set_permissions(bin.path().join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    executable("npm");
    // `yarn` is current, but runs after `npm`, which is due: it needs yarn, which isn't there.
    let missing = install.unavailable(Some(bin.path().as_os_str()), &keys, &records).unwrap();
    assert!(missing.contains("yarn"), "{missing}");
    executable("yarn");
    assert_eq!(install.unavailable(Some(bin.path().as_os_str()), &keys, &records), None);
}

/// A root workspace install that runs after a nested one may rewrite the nested `node_modules`: only the last
/// install that ran is recorded.
#[test]
fn only_the_last_install_that_ran_is_recorded() {
    let files = [
        ("package-lock.json", "{}"),
        ("apps/web/package-lock.json", "{}"),
        ("apps/web/index.ts", ""),
    ];
    let definition = json!({"extractor": "typescript-public-api", "inputs": {"entrypoints": ["apps/web/index.ts"]}});
    let mut examined = revision(&files);
    for (path, _) in files {
        examined
            .entries
            .insert(path.to_owned(), ("100644".to_owned(), Some(format!("blob {path}"))));
    }
    let differing = ["package-lock.json".to_owned(), "apps/web/package-lock.json".to_owned()];
    let found = Runner::new(std::env::temp_dir(), true)
        .node_install(&examined, &definition, &differing)
        .unwrap();
    let outcome = |step: &Step, status: &str| json!({"id": step.id, "status": status});
    let [nested, root] = [&found.environment.prepare[0], &found.environment.prepare[1]];
    assert_eq!((nested.directory.as_str(), root.directory.as_str()), ("apps/web", "."));
    let recorded = found
        .recorded(&examined, &[outcome(nested, "succeeded"), outcome(root, "succeeded")])
        .unwrap();
    assert_eq!(
        (recorded.directory.as_str(), recorded.blob.as_str()),
        ("", "blob package-lock.json")
    );
    let recorded = found
        .recorded(&examined, &[outcome(nested, "succeeded"), outcome(root, "current")])
        .unwrap();
    assert_eq!(recorded.directory, "apps/web");
    assert!(
        found
            .recorded(&examined, &[outcome(nested, "current"), outcome(root, "current")])
            .is_none()
    );
}

#[test]
fn step_ids_are_filename_safe_and_unique() {
    let mut taken = BTreeSet::new();
    assert_eq!(step_id("", &mut taken), "node-install");
    assert_eq!(step_id("apps/web site", &mut taken), "node-install-apps-web-site");
    assert_eq!(step_id("apps/web@site", &mut taken), "node-install-apps-web-site-2");
    assert_eq!(ancestors("a/b").collect::<Vec<_>>(), ["a/b", "a", ""]);
    assert_eq!(ancestors("").collect::<Vec<_>>(), [""]);
}
