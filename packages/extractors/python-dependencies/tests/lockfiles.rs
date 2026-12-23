//! Each fixture's lockfile was written by the package manager itself
//! (`tests/fixtures/lock.mjs`); regenerate the golden extractions with
//! `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-python-dependencies`.

use projections_extractor_python_dependencies::collect;
use projections_extractor_sdk::testing::{self, golden};
use projections_extractor_sdk::{Diagnostic, Failed, Summaries, repository_files};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
        .canonicalize()
        .unwrap()
}

fn extract(root: &Path, inputs: Value) -> anyhow::Result<Value> {
    let files = repository_files(root).unwrap();
    let definition = json!({"id":"python","extractor":"python-dependencies","inputs":inputs});
    testing::extract(&testing::context(root, definition).with_files(files), collect)
}

fn manager(name: &str) -> Value {
    let root = fixture(name);
    let extraction = extract(&root, json!({})).unwrap();
    golden(&root.parent().unwrap().join(format!("{name}.expected.json")), &extraction);
    extraction
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
        .unwrap_or_else(|| panic!("missing {id}"))
}

fn has_entity(extraction: &Value, id: &str) -> bool {
    extraction["entities"].as_array().unwrap().iter().any(|e| e["id"] == id)
}

/// The relationship from `from` to `to`, of `kind`.
fn edge<'a>(extraction: &'a Value, from: &str, kind: &str, to: &str) -> &'a Value {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["from"] == from && e["kind"] == kind && e["to"] == to)
        .unwrap_or_else(|| panic!("missing {from} {kind} {to}"))
}

/// A scratch directory holding `files`.
fn scratch(name: &str, files: &[(&str, &str)]) -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/python-dependencies-tests")
        .join(format!("{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    for (file, text) in files {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    root.canonicalize().unwrap()
}

#[test]
fn a_uv_workspace_is_its_members_and_what_uv_locked_for_them() {
    let extraction = manager("uv-workspace");
    assert_eq!(extraction["metadata"]["manager"], "uv");
    assert_eq!(extraction["metadata"]["lockfile"], "uv.lock");
    assert_eq!(extraction["metadata"]["unresolved"], json!([]));
    // The root and the members `packages/*` selects; `exclude` leaves the legacy package out.
    for (id, label, path) in [
        ("project:harbor", "harbor", "."),
        ("project:harbor-api", "harbor-api", "packages/api"),
        ("project:harbor-core", "Harbor_Core", "packages/core"),
    ] {
        let project = entity(&extraction, id);
        assert_eq!(
            (project["kind"].as_str(), project["label"].as_str()),
            (Some("project"), Some(label))
        );
        assert_eq!(project["data"]["path"], path);
    }
    assert!(!has_entity(&extraction, "project:harbor-legacy"));
    // Members depend on each other as projects, labelled with the declared specifier.
    let api = edge(&extraction, "project:harbor", "dependencies", "project:harbor-api");
    assert_eq!(api["data"]["resolved"], "0.3.0");
    let httpx = edge(&extraction, "project:harbor-api", "dependencies", "package:httpx");
    assert_eq!(httpx["label"], ">=0.27,<1");
    assert_eq!(httpx["data"]["extras"], json!(["http2"]));
    // The extra httpx is asked for is followed: h2 is in the graph through it.
    let h2 = edge(&extraction, "package:httpx", "optionalDependencies", "package:h2");
    assert_eq!(h2["data"]["extra"], "http2");
    assert_eq!(h2["id"], r#"dependency:["package:httpx","optionalDependencies","http2","h2"]"#);
    // A member's extra and the root's dependency groups (one including the other) are declarations.
    assert_eq!(
        edge(&extraction, "project:harbor-api", "optionalDependencies", "package:rich")["data"]["extra"],
        "cli"
    );
    for group in ["dev", "test"] {
        let pytest = extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["from"] == "project:harbor" && e["to"] == "package:pytest" && e["data"]["group"] == group);
        assert!(pytest.is_some(), "pytest in {group}");
    }
    // Markers are recorded, not evaluated.
    assert_eq!(
        edge(&extraction, "project:harbor", "dependencies", "package:tomli")["data"]["marker"],
        "python_full_version < '3.11'"
    );
    // Versions are data, never identity.
    assert!(entity(&extraction, "package:httpx")["data"]["version"].is_string());
}

#[test]
fn a_poetry_project_is_read_from_its_manifest_and_poetry_lock() {
    let extraction = manager("poetry");
    assert_eq!(extraction["metadata"]["manager"], "poetry");
    assert_eq!(entity(&extraction, "project:ledger")["data"]["version"], "2.1.0");
    // Poetry's python constraint is no package.
    assert!(!has_entity(&extraction, "package:python"));
    let httpx = edge(&extraction, "project:ledger", "dependencies", "package:httpx");
    assert_eq!(
        (httpx["label"].as_str(), &httpx["data"]["extras"]),
        (Some(">=0.27"), &json!(["socks"]))
    );
    // httpx's optional socksio is installed for the socks extra the project asks for, and only it.
    assert_eq!(
        edge(&extraction, "package:httpx", "optionalDependencies", "package:socksio")["data"]["extra"],
        "socks"
    );
    assert_eq!(
        edge(&extraction, "project:ledger", "optionalDependencies", "package:psycopg")["data"]["extra"],
        "postgres"
    );
    assert_eq!(
        edge(&extraction, "project:ledger", "devDependencies", "package:pytest")["data"]["group"],
        "test"
    );
    assert!(edge(&extraction, "package:pytest", "dependencies", "package:pluggy")["label"].is_string());
}

#[test]
fn a_pdm_project_folds_each_locked_extra_into_its_package() {
    let extraction = manager("pdm");
    assert_eq!(extraction["metadata"]["manager"], "pdm");
    assert_eq!(
        edge(&extraction, "package:httpx", "optionalDependencies", "package:h2")["data"]["extra"],
        "http2"
    );
    // The extra's own entry depends on httpx itself, which is no dependency.
    assert!(
        !extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["from"] == "package:httpx" && e["to"] == "package:httpx")
    );
    edge(&extraction, "project:beacon", "optionalDependencies", "package:rich");
    edge(&extraction, "project:beacon", "devDependencies", "package:pytest");
}

#[test]
fn requirements_files_pin_direct_dependencies_and_via_annotations_add_the_graph() {
    let extraction = manager("requirements");
    let metadata = &extraction["metadata"];
    assert_eq!(metadata["manager"], "requirements");
    assert_eq!(metadata["lockfile"], Value::Null);
    assert_eq!(metadata["requirements"], json!(["requirements.txt", "requirements-dev.txt"]));
    assert_eq!(metadata["skipped"], json!([["requirements-dev.txt", "-e ."]]));
    // A range is a direct dependency with its specifier, which nothing resolves without a lockfile.
    let ruff = edge(&extraction, "project-root", "dependencies", "package:ruff");
    assert_eq!((&ruff["label"], ruff["data"].get("resolved")), (&json!(">=0.6"), None));
    assert_eq!(metadata["unresolved"], json!([]));
    assert_eq!(entity(&extraction, "project-root")["label"], "(project root)");
    // `# via -r requirements.in` pins are direct; what they pull in is transitive.
    let fastapi = edge(&extraction, "project-root", "dependencies", "package:fastapi");
    assert_eq!(fastapi["data"]["file"], "requirements.txt");
    assert!(fastapi["label"].as_str().unwrap().starts_with("=="));
    edge(&extraction, "package:fastapi", "dependencies", "package:starlette");
    assert!(
        !extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["from"] == "project-root" && e["to"] == "package:starlette")
    );
    // A hand-written file without annotations is direct throughout.
    assert_eq!(
        edge(&extraction, "project-root", "dependencies", "package:pytest")["data"]["file"],
        "requirements-dev.txt"
    );
}

#[test]
fn a_pinned_package_s_evidence_names_the_requirements_files_pinning_it() {
    let root = scratch(
        "pinned-evidence",
        &[
            ("requirements.txt", "-e git+https://git.example.test/core.git#egg=core\n"),
            (
                "requirements-docs-lock.txt",
                "packaging==24.1\n    # via sphinx\nsphinx==7.4.7\n    # via -r requirements-docs.in\n",
            ),
            (
                "requirements-dev-lock.txt",
                "packaging==24.1\n    # via pytest\npytest==8.3.3\n    # via -r requirements-dev.in\n",
            ),
        ],
    );
    let extraction = extract(&root, json!({})).unwrap();
    let lockfile = |file: &str| json!({"kind":"lockfile","source":file});
    assert_eq!(
        entity(&extraction, "package:sphinx")["evidence"],
        json!([lockfile("requirements-docs-lock.txt")])
    );
    assert_eq!(
        entity(&extraction, "package:pytest")["evidence"],
        json!([lockfile("requirements-dev-lock.txt")])
    );
    assert_eq!(
        entity(&extraction, "package:packaging")["evidence"],
        json!([lockfile("requirements-dev-lock.txt"), lockfile("requirements-docs-lock.txt")])
    );
    // A `# via` dependency comes from the files pinning the package that pulls it in.
    assert_eq!(
        edge(&extraction, "package:sphinx", "dependencies", "package:packaging")["evidence"],
        json!([lockfile("requirements-docs-lock.txt")])
    );
}

#[test]
fn a_revision_without_a_python_project_has_no_packages() {
    let root = scratch("empty", &[("README.md", "nothing here\n")]);
    let extraction = extract(&root, json!({})).unwrap();
    assert_eq!(extraction["entities"], json!([]));
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["pyproject.toml"]));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_project_is_present_through_whichever_file_anchors_it() {
    for (name, file, text) in [
        ("anchor-manifest", "pyproject.toml", "[project]\nname = \"app\"\n"),
        ("anchor-lockfile", "poetry.lock", "[metadata]\nlock-version = \"2.1\"\n"),
        ("anchor-requirements", "requirements.txt", "attrs==24.2.0\n"),
    ] {
        let root = scratch(name, &[(file, text)]);
        let extraction = extract(&root, json!({})).unwrap();
        assert_eq!(extraction["presence"], "present", "{file}");
        assert!(extraction.get("missingInputs").is_none(), "{file}: {}", extraction["missingInputs"]);
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn without_a_lockfile_declarations_keep_their_ranges() {
    let root = scratch(
        "unlocked",
        &[(
            "app/pyproject.toml",
            "[project]\nname = \"app\"\ndependencies = [\"httpx>=0.27\"]\n",
        )],
    );
    let extraction = extract(&root, json!({"root": "app"})).unwrap();
    let httpx = edge(&extraction, "project:app", "dependencies", "package:httpx");
    assert_eq!(httpx["label"], ">=0.27");
    assert_eq!(httpx["data"].get("resolved"), None);
    assert_eq!(extraction["metadata"]["manager"], Value::Null);
    assert!(
        extraction["metadata"]["limitations"][0]
            .as_str()
            .unwrap()
            .starts_with("No lockfile")
    );
    assert_eq!(entity(&extraction, "project:app")["evidence"][0]["source"], "app/pyproject.toml");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn several_lockfiles_need_the_manager_named_unless_the_manifest_configures_one() {
    let uv = fs::read_to_string(fixture("uv-workspace").join("uv.lock")).unwrap();
    let poetry = fs::read_to_string(fixture("poetry").join("poetry.lock")).unwrap();
    let manifest = "[project]\nname = \"app\"\ndependencies = [\"click\"]\n";
    let root = scratch(
        "several",
        &[("pyproject.toml", manifest), ("uv.lock", &uv), ("poetry.lock", &poetry)],
    );
    let error = extract(&root, json!({})).unwrap_err();
    assert!(
        format!("{error:#}").contains("Several lockfiles (uv.lock, poetry.lock)"),
        "{error:#}"
    );
    // Its summary is the built-in's own words, the lockfiles it found the first error.
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "Lockfiles of several package managers are present: set inputs.manager to the one to read"
    );
    assert_eq!(failed.first, Some(Diagnostic::new("Several lockfiles (uv.lock, poetry.lock)")));
    let chosen = extract(&root, json!({"manager": "poetry"})).unwrap();
    assert_eq!(chosen["metadata"]["lockfile"], "poetry.lock");
    fs::write(root.join("pyproject.toml"), format!("{manifest}[tool.uv]\npackage = false\n")).unwrap();
    assert_eq!(extract(&root, json!({})).unwrap()["metadata"]["manager"], "uv");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_dependency_no_lockfile_entry_resolves_is_unresolved() {
    let root = scratch(
        "stale",
        &[
            (
                "pyproject.toml",
                "[tool.poetry]\nname = \"app\"\n[tool.poetry.dependencies]\npython = \"^3.10\"\nclick = \"^8\"\nmissing = \"^1\"\n",
            ),
            (
                "poetry.lock",
                "[[package]]\nname = \"click\"\nversion = \"8.1.7\"\n\n[metadata]\nlock-version = \"2.1\"\n",
            ),
        ],
    );
    let extraction = extract(&root, json!({})).unwrap();
    assert_eq!(extraction["metadata"]["unresolved"], json!([["app", "dependencies", "missing"]]));
    assert_eq!(entity(&extraction, "package:missing")["data"], json!({}));
    assert_eq!(
        edge(&extraction, "project:app", "dependencies", "package:click")["data"]["resolved"],
        "8.1.7"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn several_locked_versions_of_one_name_keep_the_highest_under_the_plain_id() {
    let lock = r#"version = 1
requires-python = ">=3.9"

[[package]]
name = "app"
version = "1.0.0"
source = { virtual = "." }
dependencies = [
    { name = "numpy", version = "1.26.4", source = { registry = "https://pypi.org/simple" }, marker = "python_full_version < '3.10'" },
    { name = "numpy", version = "2.1.0", source = { registry = "https://pypi.org/simple" }, marker = "python_full_version >= '3.10'" },
    { name = "tool" },
]

[[package]]
name = "numpy"
version = "1.26.4"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "numpy"
version = "2.1.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "tool"
version = "0.1.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [{ name = "numpy", version = "2.1.0", source = { registry = "https://pypi.org/simple" } }]
"#;
    let root = scratch(
        "forked",
        &[
            ("pyproject.toml", "[project]\nname = \"app\"\nversion = \"1.0.0\"\n"),
            ("uv.lock", lock),
        ],
    );
    let extraction = extract(&root, json!({})).unwrap();
    assert_eq!(entity(&extraction, "package:numpy")["data"]["version"], "2.1.0");
    assert_eq!(entity(&extraction, "package:numpy@1")["data"]["version"], "1.26.4");
    let ids: Vec<&str> = extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["from"] == "project:app" && e["kind"] == "dependencies")
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        ids,
        [
            r#"dependency:["app","dependencies","numpy","package:numpy@1"]"#,
            r#"dependency:["app","dependencies","numpy"]"#,
            r#"dependency:["app","dependencies","tool"]"#,
        ]
    );
    let _ = fs::remove_dir_all(&root);
}

/// A `uv.lock` for `app`, whose `docs` dependency group locks `widget` at each of `forks`, `(version, marker)`.
fn forked_lock(forks: &[(&str, &str)]) -> String {
    let registry = r#"source = { registry = "https://pypi.org/simple" }"#;
    let mut lock = String::from("version = 1\nrequires-python = \">=3.10\"\n");
    let markers: Vec<String> = forks.iter().map(|(_, marker)| format!("{marker:?}")).collect();
    if forks.len() > 1 {
        lock += &format!("resolution-markers = [{}]\n", markers.join(", "));
    }
    let dependencies: Vec<String> = forks
        .iter()
        .map(|(version, marker)| {
            let marker = if forks.len() > 1 {
                format!(", marker = {marker:?}")
            } else {
                String::new()
            };
            format!(r#"{{ name = "widget", version = "{version}", {registry}{marker} }}"#)
        })
        .collect();
    lock += &format!(
        "\n[[package]]\nname = \"app\"\nversion = \"1.0.0\"\nsource = {{ virtual = \".\" }}\n\n[package.dev-dependencies]\ndocs = [{}]\n",
        dependencies.join(", ")
    );
    for (version, marker) in forks {
        lock += &format!("\n[[package]]\nname = \"widget\"\nversion = \"{version}\"\n{registry}\n");
        if forks.len() > 1 {
            lock += &format!("resolution-markers = [{marker:?}]\n");
        }
    }
    lock
}

#[test]
fn dropping_a_resolution_fork_leaves_the_kept_copy_s_id_alone() {
    let pyproject = "[project]\nname = \"app\"\nversion = \"1.0.0\"\n\n[dependency-groups]\ndocs = [\"widget\"]\n";
    let extracted = |name: &str, forks: &[(&str, &str)]| {
        let root = scratch(name, &[("pyproject.toml", pyproject), ("uv.lock", &forked_lock(forks))]);
        let extraction = extract(&root, json!({})).unwrap();
        let _ = fs::remove_dir_all(&root);
        let mut widgets: Vec<(String, String)> = extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["label"] == "widget")
            .map(|e| {
                (
                    e["id"].as_str().unwrap().to_owned(),
                    e["data"]["version"].as_str().unwrap().to_owned(),
                )
            })
            .collect();
        widgets.sort();
        widgets
    };
    // Listed oldest first and depended on equally, so neither the lockfile's order nor a count picks the plain ID.
    let before = extracted(
        "fork-before",
        &[
            ("8.1.3", "python_full_version < '3.11'"),
            ("8.2.3", "python_full_version >= '3.11'"),
        ],
    );
    let after = extracted("fork-after", &[("8.2.3", "")]);
    assert_eq!(
        before,
        [
            ("package:widget".to_owned(), "8.2.3".to_owned()),
            ("package:widget@8.1.3".to_owned(), "8.1.3".to_owned()),
        ]
    );
    assert_eq!(after, [("package:widget".to_owned(), "8.2.3".to_owned())]);

    let before = extracted(
        "fork-lines",
        &[
            ("1.0.0", "python_full_version < '3.11'"),
            ("2.0.0", "python_full_version == '3.11.*'"),
            ("2.1.0", "python_full_version >= '3.12'"),
        ],
    );
    let after = extracted(
        "fork-lines-after",
        &[
            ("1.0.0", "python_full_version < '3.11'"),
            ("2.1.0", "python_full_version >= '3.11'"),
        ],
    );
    assert!(before.contains(&("package:widget@1".to_owned(), "1.0.0".to_owned())), "{before:?}");
    assert!(after.contains(&("package:widget@1".to_owned(), "1.0.0".to_owned())), "{after:?}");

    // Nor is a copy renamed when a lower one of its line is dropped.
    let markers = [
        "python_full_version < '3.10'",
        "python_full_version == '3.10.*'",
        "python_full_version == '3.11.*'",
        "python_full_version >= '3.12'",
    ];
    let before = extracted(
        "fork-siblings",
        &[
            ("1.0.0", markers[0]),
            ("1.1.0", markers[1]),
            ("2.0.0", markers[2]),
            ("2.1.0", markers[3]),
        ],
    );
    let after = extracted(
        "fork-siblings-after",
        &[("1.1.0", markers[1]), ("2.0.0", markers[2]), ("2.1.0", markers[3])],
    );
    assert!(
        before.contains(&("package:widget@1.0.0".to_owned(), "1.0.0".to_owned())),
        "{before:?}"
    );
    let kept: Vec<_> = before.iter().filter(|(_, version)| version != "1.0.0").cloned().collect();
    assert_eq!(kept, after);

    // A version that reads as a line isn't taken for its line's highest copy.
    let short = extracted("fork-short", &[("0.1", markers[0]), ("0.1.1", markers[1]), ("1.0.0", markers[3])]);
    assert_eq!(
        short,
        [
            ("package:widget".to_owned(), "1.0.0".to_owned()),
            ("package:widget@0.1".to_owned(), "0.1.1".to_owned()),
            ("package:widget@==0.1".to_owned(), "0.1".to_owned()),
        ]
    );
}

#[test]
fn a_git_dependency_s_source_names_its_locked_commit() {
    let poetry = scratch(
        "poetry-git",
        &[
            (
                "pyproject.toml",
                "[tool.poetry]\nname = \"app\"\n[tool.poetry.dependencies]\npython = \"^3.10\"\nlib = { git = \"https://example.com/lib.git\", branch = \"main\" }\n",
            ),
            (
                "poetry.lock",
                "[[package]]\nname = \"lib\"\nversion = \"1.0.0\"\n\n[package.source]\ntype = \"git\"\nurl = \"https://example.com/lib.git\"\nreference = \"main\"\nresolved_reference = \"0123abc\"\n\n[metadata]\nlock-version = \"2.1\"\n",
            ),
        ],
    );
    let pdm = scratch(
        "pdm-git",
        &[
            (
                "pyproject.toml",
                "[project]\nname = \"app\"\nversion = \"1.0.0\"\ndependencies = [\"lib @ git+https://example.com/lib.git@main\"]\n",
            ),
            (
                "pdm.lock",
                "[metadata]\nlock_version = \"4.5.1\"\n\n[[package]]\nname = \"lib\"\nversion = \"1.0.0\"\ngit = \"https://example.com/lib.git\"\nref = \"main\"\nrevision = \"0123abc\"\n",
            ),
        ],
    );
    for root in [poetry, pdm] {
        let extraction = extract(&root, json!({})).unwrap();
        assert_eq!(
            entity(&extraction, "package:lib")["data"]["source"],
            "git+https://example.com/lib.git@0123abc",
            "{}",
            root.display()
        );
        let _ = fs::remove_dir_all(&root);
    }
}

/// The relationships from `from` of `kind`, as `(id, to, data)`.
fn edges<'a>(extraction: &'a Value, from: &str, kind: &str) -> Vec<(&'a str, &'a str, &'a Value)> {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["from"] == from && e["kind"] == kind)
        .map(|e| (e["id"].as_str().unwrap(), e["to"].as_str().unwrap(), &e["data"]))
        .collect()
}

#[test]
fn one_dependency_declared_for_several_environments_keeps_each_condition() {
    let root = scratch(
        "markers",
        &[(
            "pyproject.toml",
            "[project]\nname = \"app\"\nversion = \"1.0.0\"\ndependencies = [\n  \"lib>=1; sys_platform == 'linux'\",\n  \"lib>=2; sys_platform == 'win32'\",\n  \"lib>=3; sys_platform == 'darwin'\",\n  \"lib>=3; sys_platform == 'darwin'\",\n]\n",
        )],
    );
    let extraction = extract(&root, json!({})).unwrap();
    let mut markers: Vec<&str> = edges(&extraction, "project:app", "dependencies")
        .iter()
        .map(|(_, _, data)| data["marker"].as_str().unwrap())
        .collect();
    markers.sort_unstable();
    assert_eq!(
        markers,
        ["sys_platform == 'darwin'", "sys_platform == 'linux'", "sys_platform == 'win32'"]
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn uv_dependencies_name_the_source_and_marker_of_the_copy_they_mean() {
    let lock = r#"version = 1
requires-python = ">=3.9"

[[package]]
name = "app"
version = "1.0.0"
source = { virtual = "." }
dependencies = [
    { name = "lib", version = "1.0.0", source = { registry = "https://a.example/simple" }, marker = "sys_platform == 'linux'" },
    { name = "lib", version = "1.0.0", source = { registry = "https://b.example/simple" }, marker = "sys_platform != 'linux'" },
    { name = "lib", version = "2.0.0", source = { registry = "https://a.example/simple" }, marker = "python_full_version >= '3.12'" },
    { name = "numpy", version = "1.26.4", source = { registry = "https://a.example/simple" }, marker = "python_full_version < '3.10'" },
    { name = "numpy", version = "2.1.0", source = { registry = "https://a.example/simple" }, marker = "python_full_version >= '3.10'" },
]

[package.metadata]
requires-dist = [
    { name = "lib" },
    { name = "numpy", marker = "python_full_version < '3.10'", specifier = ">=1.24,<2" },
    { name = "numpy", marker = "python_full_version >= '3.10'", specifier = ">=2" },
]

[[package]]
name = "lib"
version = "1.0.0"
source = { registry = "https://a.example/simple" }
dependencies = [{ name = "only-a" }]

[[package]]
name = "lib"
version = "1.0.0"
source = { registry = "https://b.example/simple" }

[[package]]
name = "lib"
version = "2.0.0"
source = { registry = "https://a.example/simple" }

[[package]]
name = "only-a"
version = "1.0.0"
source = { registry = "https://a.example/simple" }

[[package]]
name = "numpy"
version = "1.26.4"
source = { registry = "https://a.example/simple" }

[[package]]
name = "numpy"
version = "2.1.0"
source = { registry = "https://a.example/simple" }
"#;
    let root = scratch(
        "sources",
        &[
            ("pyproject.toml", "[project]\nname = \"app\"\nversion = \"1.0.0\"\n"),
            ("uv.lock", lock),
        ],
    );
    let extraction = extract(&root, json!({})).unwrap();
    let edges = edges(&extraction, "project:app", "dependencies");
    // Each platform's declaration points at the one copy from its source, a newer copy beside them or not.
    let mut lib: Vec<(&str, &str)> = edges
        .iter()
        .filter(|(_, to, _)| to.starts_with("package:lib"))
        .map(|(_, to, data)| (*to, data["marker"].as_str().unwrap()))
        .collect();
    assert_eq!(lib.len(), 3, "{lib:?}");
    lib.sort();
    lib.dedup_by_key(|(to, _)| *to);
    assert_eq!(lib.len(), 3, "{lib:?}");
    // Each numpy copy keeps the specifier declared under its marker.
    let numpy = |version: &str| {
        edges
            .iter()
            .find(|(_, _, data)| data["resolved"] == version)
            .map(|(_, _, data)| data["version"].as_str().unwrap())
            .unwrap()
    };
    assert_eq!(numpy("1.26.4"), ">=1.24,<2");
    assert_eq!(numpy("2.1.0"), ">=2");
    let _ = fs::remove_dir_all(&root);
}

/// The comparison of a project whose `pyproject.toml` reads `before`, then `after`.
fn compare_manifests(name: &str, before: &str, after: &str) -> (Value, Value, Value) {
    let base_root = scratch(&format!("{name}-before"), &[("pyproject.toml", before)]);
    let head_root = scratch(&format!("{name}-after"), &[("pyproject.toml", after)]);
    let base = extract(&base_root, json!({})).unwrap();
    let head = extract(&head_root, json!({})).unwrap();
    let _ = fs::remove_dir_all(&base_root);
    let _ = fs::remove_dir_all(&head_root);
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    (base, head, comparison)
}

/// The project's change in `comparison` and the data fields that differ between `base` and `head`.
fn changed_fields(base: &Value, head: &Value, comparison: &Value) -> Vec<String> {
    assert_eq!(
        comparison["changes"],
        json!([{"after":["project:app"],"before":["project:app"],"collection":"entities","correspondence":"exact","id":"project:app","status":"modified"}]),
        "{comparison:#}"
    );
    let (before, after) = (&entity(base, "project:app")["data"], &entity(head, "project:app")["data"]);
    let mut keys: Vec<&String> = before
        .as_object()
        .unwrap()
        .keys()
        .chain(after.as_object().unwrap().keys())
        .collect();
    keys.sort();
    keys.dedup();
    keys.into_iter()
        .filter(|k| before.get(k.as_str()) != after.get(k.as_str()))
        .cloned()
        .collect()
}

const BUILD_SYSTEM: &str = "[build-system]\nrequires = [\"hatchling>=1.25\"]\nbuild-backend = \"hatchling.build\"\n";

#[test]
fn a_requires_python_change_modifies_the_project() {
    let manifest = |requires: &str| format!("[project]\nname = \"app\"\nrequires-python = \"{requires}\"\n");
    let (base, head, comparison) = compare_manifests("requires-python", &manifest(">=3.11"), &manifest(">=3.11.5"));
    assert_eq!(entity(&base, "project:app")["data"]["requiresPython"], ">=3.11");
    assert_eq!(entity(&head, "project:app")["data"]["requiresPython"], ">=3.11.5");
    assert_eq!(changed_fields(&base, &head, &comparison), ["requiresPython"]);
}

#[test]
fn a_build_backend_change_modifies_the_project() {
    let after = BUILD_SYSTEM
        .replace("hatchling>=1.25", "setuptools>=61")
        .replace("hatchling.build", "setuptools.build_meta");
    let project = "[project]\nname = \"app\"\n";
    let (base, head, comparison) = compare_manifests("build-backend", &format!("{project}{BUILD_SYSTEM}"), &format!("{project}{after}"));
    assert_eq!(entity(&base, "project:app")["data"]["buildBackend"], "hatchling.build");
    assert_eq!(entity(&head, "project:app")["data"]["buildBackend"], "setuptools.build_meta");
    assert_eq!(entity(&head, "project:app")["data"]["buildRequires"], json!(["setuptools>=61"]));
    assert_eq!(changed_fields(&base, &head, &comparison), ["buildBackend", "buildRequires"]);
}

#[test]
fn a_build_requirement_added_modifies_the_project_and_their_order_is_no_change() {
    let project = "[project]\nname = \"app\"\n";
    let added = BUILD_SYSTEM.replace("[\"hatchling>=1.25\"]", "[\"hatchling>=1.25\", \"hatch-vcs\"]");
    let (base, head, comparison) = compare_manifests("build-requires", &format!("{project}{BUILD_SYSTEM}"), &format!("{project}{added}"));
    assert_eq!(
        entity(&head, "project:app")["data"]["buildRequires"],
        json!(["hatch-vcs", "hatchling>=1.25"])
    );
    assert_eq!(changed_fields(&base, &head, &comparison), ["buildRequires"]);
    // Build requirements aren't packages in the graph: only declared dependencies are.
    assert_eq!(head["entities"].as_array().unwrap().len(), 1);

    let reordered = BUILD_SYSTEM.replace("[\"hatchling>=1.25\"]", "[\"hatch-vcs\", \"hatchling>=1.25\"]");
    let (_, _, comparison) = compare_manifests(
        "build-requires-order",
        &format!("{project}{added}"),
        &format!("{project}{reordered}"),
    );
    assert_eq!(comparison["changes"], json!([]), "{comparison:#}");
}

#[test]
fn a_manifest_without_requires_python_or_a_build_system_records_neither() {
    for (name, manifest) in [
        (
            "no-build-fields",
            "[project]\nname = \"app\"\nversion = \"1.0.0\"\ndependencies = []\n",
        ),
        (
            "no-build-fields-poetry",
            "[tool.poetry]\nname = \"app\"\nversion = \"1.0.0\"\n[tool.poetry.dependencies]\nclick = \"^8\"\n",
        ),
    ] {
        let root = scratch(name, &[("pyproject.toml", manifest)]);
        let extraction = extract(&root, json!({})).unwrap();
        assert_eq!(
            entity(&extraction, "project:app")["data"],
            json!({"path":".","version":"1.0.0"}),
            "{name}"
        );
        let _ = fs::remove_dir_all(&root);
    }
    // Requirements files alone have no manifest to read them from.
    let root = scratch("no-build-fields-requirements", &[("requirements.txt", "attrs==24.2.0\n")]);
    let extraction = extract(&root, json!({})).unwrap();
    assert_eq!(entity(&extraction, "project-root")["data"], json!({"path":"."}));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn poetry_s_python_constraint_is_the_project_s_requires_python_unless_pep_621_names_one() {
    let poetry = "[tool.poetry]\nname = \"app\"\n[tool.poetry.dependencies]\npython = \"^3.10\"\n";
    let root = scratch("poetry-python", &[("pyproject.toml", poetry)]);
    assert_eq!(
        entity(&extract(&root, json!({})).unwrap(), "project:app")["data"]["requiresPython"],
        "^3.10"
    );
    fs::write(
        root.join("pyproject.toml"),
        format!("[project]\nname = \"app\"\nrequires-python = \">=3.11\"\n{poetry}"),
    )
    .unwrap();
    assert_eq!(
        entity(&extract(&root, json!({})).unwrap(), "project:app")["data"]["requiresPython"],
        ">=3.11"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_malformed_python_constraint_or_build_system_is_an_error() {
    for (name, manifest, message) in [
        (
            "build-requires-not-an-array",
            "[project]\nname = \"app\"\n[build-system]\nrequires = \"hatchling\"\n",
            "build-system.requires must be an array",
        ),
        (
            "build-requires-missing",
            "[project]\nname = \"app\"\n[build-system]\nbuild-backend = \"hatchling.build\"\n",
            "build-system.requires is required",
        ),
        (
            "build-system-a-string",
            "build-system = \"hatchling\"\n[project]\nname = \"app\"\n",
            "build-system must be a table",
        ),
        (
            "build-system-an-array",
            "build-system = []\n[project]\nname = \"app\"\n",
            "build-system must be a table",
        ),
        (
            "build-backend-not-a-string",
            "[project]\nname = \"app\"\n[build-system]\nrequires = []\nbuild-backend = 1\n",
            "build-system.build-backend must be a string",
        ),
        (
            "requires-python-not-a-string",
            "[project]\nname = \"app\"\nrequires-python = 3.11\n",
            "project.requires-python must be a string",
        ),
        (
            "poetry-python-a-number",
            "[tool.poetry]\nname = \"app\"\n[tool.poetry.dependencies]\npython = 311\n",
            "tool.poetry.dependencies.python must be a version constraint",
        ),
        (
            "poetry-python-a-path-table",
            "[tool.poetry]\nname = \"app\"\n[tool.poetry.dependencies]\npython = {path = \"./local\"}\n",
            "tool.poetry.dependencies.python must be a version constraint",
        ),
        (
            "poetry-python-a-version-table",
            "[tool.poetry]\nname = \"app\"\n[tool.poetry.dependencies]\npython = {version = \"^3.10\"}\n",
            "tool.poetry.dependencies.python must be a version constraint",
        ),
        (
            "poetry-python-empty",
            "[tool.poetry]\nname = \"app\"\n[tool.poetry.dependencies]\npython = \"\"\n",
            "tool.poetry.dependencies.python must be a version constraint",
        ),
    ] {
        let root = scratch(name, &[("pyproject.toml", manifest)]);
        let error = format!("{:#}", extract(&root, json!({})).unwrap_err());
        assert!(error.contains(message), "{name}: {error}");
        let _ = fs::remove_dir_all(&root);
    }
    // An empty `requires` is a build system that needs nothing installed, not a missing one.
    let root = scratch(
        "build-requires-empty",
        &[("pyproject.toml", "[project]\nname = \"app\"\n[build-system]\nrequires = []\n")],
    );
    assert_eq!(
        entity(&extract(&root, json!({})).unwrap(), "project:app")["data"]["buildRequires"],
        json!([])
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_rotated_credential_never_changes_which_copy_keeps_an_id() {
    let lock = |token: &str| {
        format!(
            r#"version = 1
requires-python = ">=3.9"

[[package]]
name = "app"
version = "1.0.0"
source = {{ virtual = "." }}
dependencies = [
    {{ name = "tool", version = "1.0.0", source = {{ registry = "https://{token}@b.example.test/simple" }} }},
    {{ name = "tool", version = "1.0.0", source = {{ registry = "https://a.example.test/simple" }} }},
]

[[package]]
name = "tool"
version = "1.0.0"
source = {{ registry = "https://a.example.test/simple" }}

[[package]]
name = "tool"
version = "1.0.0"
source = {{ registry = "https://{token}@b.example.test/simple" }}
"#
        )
    };
    // One token sorts before the other host's URL and one after, so comparing them as written would swap the IDs.
    let copies: Vec<Vec<(String, String)>> = ["0-canary", "z-canary"]
        .into_iter()
        .map(|token| {
            let root = scratch(
                &format!("rotated-{token}"),
                &[
                    ("pyproject.toml", "[project]\nname = \"app\"\nversion = \"1.0.0\"\n"),
                    ("uv.lock", &lock(token)),
                ],
            );
            let extraction = extract(&root, json!({})).unwrap();
            let _ = fs::remove_dir_all(&root);
            assert!(!extraction.to_string().contains("canary"), "{extraction}");
            extraction["entities"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|e| e["label"] == "tool")
                .map(|e| {
                    (
                        e["id"].as_str().unwrap().to_owned(),
                        e["data"]["source"].as_str().unwrap().to_owned(),
                    )
                })
                .collect()
        })
        .collect();
    assert_eq!(copies[0].len(), 2, "{copies:?}");
    assert_eq!(copies[0], copies[1]);
}

#[test]
fn a_git_source_s_commit_never_passes_for_its_credentials() {
    let pyproject = "[tool.poetry]\nname = \"app\"\nversion = \"1.0.0\"\npackage-mode = false\n\n[tool.poetry.dependencies]\npython = \"^3.10\"\ntool = { git = \"https://git.example.test\" }\n";
    for url in ["https://git.example.test", "https://canary-poetry@git.example.test"] {
        let lock = format!(
            "[[package]]\nname = \"tool\"\nversion = \"1.0.0\"\n\n[package.source]\ntype = \"git\"\nurl = \"{url}\"\nreference = \"HEAD\"\nresolved_reference = \"0123abc\"\n\n[metadata]\nlock-version = \"2.0\"\npython-versions = \"^3.10\"\ncontent-hash = \"0\"\n"
        );
        let root = scratch("pathless-git", &[("pyproject.toml", pyproject), ("poetry.lock", &lock)]);
        let extraction = extract(&root, json!({})).unwrap();
        let _ = fs::remove_dir_all(&root);
        assert!(!extraction.to_string().contains("canary"), "{extraction}");
        assert_eq!(
            entity(&extraction, "package:tool")["data"]["source"],
            "git+https://git.example.test@0123abc",
            "{url}"
        );
    }
}

#[test]
fn a_dependency_names_its_copy_by_the_source_as_the_lockfile_writes_it() {
    // Two copies of one version from one registry, reached with different credentials, each for one platform.
    let lock = r#"version = 1
requires-python = ">=3.9"

[[package]]
name = "app"
version = "1.0.0"
source = { virtual = "." }
dependencies = [
    { name = "tool", version = "1.0.0", source = { registry = "https://canary-one@files.example.test/simple" }, marker = "sys_platform == 'linux'" },
    { name = "tool", version = "1.0.0", source = { registry = "https://canary-two@files.example.test/simple" }, marker = "sys_platform == 'win32'" },
]

[[package]]
name = "tool"
version = "1.0.0"
source = { registry = "https://canary-one@files.example.test/simple" }

[[package]]
name = "tool"
version = "1.0.0"
source = { registry = "https://canary-two@files.example.test/simple" }
"#;
    let root = scratch(
        "same-source",
        &[
            ("pyproject.toml", "[project]\nname = \"app\"\nversion = \"1.0.0\"\n"),
            ("uv.lock", lock),
        ],
    );
    let extraction = extract(&root, json!({})).unwrap();
    let _ = fs::remove_dir_all(&root);
    assert!(!extraction.to_string().contains("canary"), "{extraction}");
    let mut edges: Vec<(String, String)> = extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["from"] == "project:app" && e["to"].as_str().unwrap().starts_with("package:tool"))
        .map(|e| {
            (
                e["data"]["marker"].as_str().unwrap().to_owned(),
                e["to"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    edges.sort();
    assert_eq!(
        edges,
        [
            ("sys_platform == 'linux'".to_owned(), "package:tool".to_owned()),
            ("sys_platform == 'win32'".to_owned(), "package:tool@1.0.0".to_owned()),
        ]
    );
}

const SETUPTOOLS_BUILD: &str = "[build-system]\nrequires = [\"setuptools\"]\nbuild-backend = \"setuptools.build_meta\"\n";

fn limitations(extraction: &Value) -> Vec<&str> {
    extraction["metadata"]["limitations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|limitation| limitation.as_str().unwrap())
        .collect()
}

#[test]
fn a_setuptools_project_s_install_requires_is_read_from_setup_py_without_running_it() {
    // githubnext/projections#1632: the reporter's repro.
    let root = scratch(
        "setup-py",
        &[
            ("pyproject.toml", SETUPTOOLS_BUILD),
            (
                "setup.py",
                "from setuptools import setup\nsetup(name=\"demo\", version=\"0.1\", install_requires=[\"numpy\", \"pandas\"])\n",
            ),
        ],
    );
    let extraction = extract(&root, json!({})).unwrap();
    for package in ["numpy", "pandas"] {
        let dependency = edge(&extraction, "project:demo", "dependencies", &format!("package:{package}"));
        assert_eq!(dependency["evidence"][0]["source"], "setup.py");
        assert_eq!(dependency["evidence"][0]["location"]["line"], 2);
    }
    assert!(!limitations(&extraction).contains(&projections_extractor_python_packages::NOTHING_DECLARED));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_setuptools_project_without_a_pyproject_is_read_from_setup_cfg() {
    let root = scratch(
        "setup-cfg",
        &[(
            "lib/setup.cfg",
            "[metadata]\nname = demo\n\n[options]\ninstall_requires =\n    numpy>=1.20\n    pandas\n\n[options.extras_require]\nplot = matplotlib\n",
        )],
    );
    let extraction = extract(&root, json!({"root": "lib"})).unwrap();
    assert_eq!(extraction["presence"], "present");
    assert_eq!(
        edge(&extraction, "project:demo", "dependencies", "package:numpy")["label"],
        ">=1.20"
    );
    edge(&extraction, "project:demo", "dependencies", "package:pandas");
    let plot = edge(&extraction, "project:demo", "optionalDependencies", "package:matplotlib");
    assert_eq!(plot["data"]["extra"], "plot");
    assert_eq!(plot["evidence"][0]["source"], "lib/setup.cfg");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn an_install_requires_setup_py_computes_is_a_located_warning_and_a_limitation() {
    let root = scratch(
        "setup-py-computed",
        &[
            ("pyproject.toml", SETUPTOOLS_BUILD),
            (
                "setup.py",
                "from setuptools import setup\n\nrequirements = open('requirements.in').read().splitlines()\nsetup(\n    name='demo',\n    install_requires=requirements,\n)\n",
            ),
        ],
    );
    let files = repository_files(&root).unwrap();
    let definition = json!({"id":"python","extractor":"python-dependencies","inputs":{}});
    let cx = testing::context(&root, definition).with_files(files);
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(extraction["entities"].as_array().unwrap().len(), 1);
    let warnings = cx.warnings();
    assert_eq!(warnings.len(), 1);
    assert_eq!((warnings[0].path.as_deref(), warnings[0].line), (Some("setup.py"), Some(6)));
    assert!(
        warnings[0]
            .message
            .starts_with("setup.py passes install_requires to setup() as a value it computes (line 6)"),
        "{}",
        warnings[0].message
    );
    let limitations = limitations(&extraction);
    assert_eq!(limitations[0], warnings[0].message);
    assert!(!limitations.contains(&projections_extractor_python_packages::NOTHING_DECLARED));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_project_nothing_declares_dependencies_for_says_so() {
    let root = scratch("nothing-declared", &[("pyproject.toml", SETUPTOOLS_BUILD)]);
    let files = repository_files(&root).unwrap();
    let cx = testing::context(&root, json!({"id":"python","extractor":"python-dependencies","inputs":{}})).with_files(files);
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(extraction["entities"].as_array().unwrap().len(), 1);
    assert_eq!(
        cx.warnings(),
        [Diagnostic::new(projections_extractor_python_packages::NOTHING_DECLARED)]
    );
    assert_eq!(limitations(&extraction)[0], projections_extractor_python_packages::NOTHING_DECLARED);
    let _ = fs::remove_dir_all(&root);
    // An empty list is a declaration: the project has no dependencies.
    let root = scratch(
        "declared-empty",
        &[("pyproject.toml", "[project]\nname = \"app\"\ndependencies = []\n")],
    );
    let extraction = extract(&root, json!({})).unwrap();
    assert!(!limitations(&extraction).contains(&projections_extractor_python_packages::NOTHING_DECLARED));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn an_install_requires_change_in_setup_py_or_setup_cfg_compares_as_an_added_dependency() {
    let setup_py = |requires: &str| format!("from setuptools import setup\nsetup(name='demo', install_requires=[{requires}])\n");
    let setup_cfg = |requires: &str| format!("[options]\ninstall_requires =\n{requires}");
    for (file, owner, before, after) in [
        (
            "setup.py",
            "demo",
            setup_py("'numpy', 'pandas'"),
            setup_py("'numpy', 'pandas', 'requests'"),
        ),
        (
            "setup.cfg",
            ".",
            setup_cfg("    numpy\n    pandas\n"),
            setup_cfg("    numpy\n    pandas\n    requests\n"),
        ),
    ] {
        let base_root = scratch(&format!("{file}-before"), &[("pyproject.toml", SETUPTOOLS_BUILD), (file, &before)]);
        let head_root = scratch(&format!("{file}-after"), &[("pyproject.toml", SETUPTOOLS_BUILD), (file, &after)]);
        let base = extract(&base_root, json!({})).unwrap();
        let head = extract(&head_root, json!({})).unwrap();
        let _ = fs::remove_dir_all(&base_root);
        let _ = fs::remove_dir_all(&head_root);
        let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
        let added: Vec<&str> = comparison["changes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|change| change["status"] == "added")
            .map(|change| change["id"].as_str().unwrap())
            .collect();
        let dependency = format!("dependency:[\"{owner}\",\"dependencies\",\"requests\"]");
        assert_eq!(added, ["package:requests", dependency.as_str()], "{file}: {comparison:#}");
    }
}

/// The changes, each `id status`, between a project of the files `before` and one of the files `after`.
fn compare_files(name: &str, before: &[(&str, &str)], after: &[(&str, &str)]) -> Vec<String> {
    let base_root = scratch(&format!("{name}-before"), before);
    let head_root = scratch(&format!("{name}-after"), after);
    let base = extract(&base_root, json!({})).unwrap();
    let head = extract(&head_root, json!({})).unwrap();
    let _ = fs::remove_dir_all(&base_root);
    let _ = fs::remove_dir_all(&head_root);
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    comparison["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| format!("{} {}", change["id"].as_str().unwrap(), change["status"].as_str().unwrap()))
        .collect()
}

#[test]
fn a_bump_in_a_requirements_list_setup_py_names_compares_as_a_changed_specifier() {
    let setup_py = |botocore: &str| {
        format!(
            "from setuptools import setup\n\nrequires = [\n    'botocore{botocore}',\n    'jmespath>=0.7.1,<2.0.0',\n]\n\nsetup(\n    name='demo',\n    install_requires=requires,\n)\n"
        )
    };
    let (before, after) = (setup_py(">=1.45.6,<1.46.0"), setup_py(">=1.45.7,<1.46.0"));
    let changes = compare_files("named-requires", &[("setup.py", &before)], &[("setup.py", &after)]);
    assert_eq!(changes, ["dependency:[\"demo\",\"dependencies\",\"botocore\"] modified"]);
}

#[test]
fn relaxing_a_pinned_requirement_to_a_range_compares_as_a_changed_specifier() {
    let requirements = |click_repl: &str| format!("billiard>=4.3.2,<5.0\nclick-repl{click_repl}\nkombu>=5.7.0\n");
    let (pinned, ranged) = (requirements("==0.4.1"), requirements(">=0.4.1"));
    let changes = compare_files("pin-to-range", &[("requirements.txt", &pinned)], &[("requirements.txt", &ranged)]);
    assert_eq!(
        changes,
        [
            "package:click-repl modified",
            "dependency:[\".\",\"dependencies\",\"requirements.txt\",\"click-repl\"] modified"
        ]
    );
    // A range points at the package without a version, even beside a pin of that name for other environments.
    let root = scratch(
        "range-beside-pin",
        &[(
            "requirements.txt",
            "numpy==1.26.4 ; python_version < '3.10'\nnumpy>=2 ; python_version >= '3.10'\n",
        )],
    );
    let extraction = extract(&root, json!({})).unwrap();
    let _ = fs::remove_dir_all(&root);
    let numpy: Vec<(&Value, Option<&Value>)> = edges(&extraction, "project-root", "dependencies")
        .into_iter()
        .map(|(_, _, data)| (&data["version"], data.get("resolved")))
        .collect();
    assert_eq!(numpy, [(&json!(">=2"), None), (&json!("==1.26.4"), Some(&json!("1.26.4")))]);
    // A range changing is a changed specifier too.
    let (before, after) = (requirements(">=0.4.1"), requirements(">=0.4.2"));
    let changes = compare_files("range-change", &[("requirements.txt", &before)], &[("requirements.txt", &after)]);
    assert_eq!(
        changes,
        ["dependency:[\".\",\"dependencies\",\"requirements.txt\",\"click-repl\"] modified"]
    );
}

#[test]
fn moving_a_setuptools_project_s_metadata_to_pyproject_toml_compares_as_no_change() {
    // The project's name, python_requires and dependencies, declared by setup.py or setup.cfg and then by [project].
    let setup_py = "from setuptools import setup\n\nsetup(\n    name='Demo_Lib',\n    version=get_version(),\n    python_requires=\">=3.9\",\n    install_requires=[\"django>=4.2\"],\n    extras_require={'yaml': ['pyyaml']},\n)\n";
    let setup_cfg = "[metadata]\nname = Demo_Lib\n\n[options]\npython_requires = >=3.9\ninstall_requires =\n    django>=4.2\n\n[options.extras_require]\nyaml = pyyaml\n";
    let pyproject = format!(
        "{SETUPTOOLS_BUILD}\n[project]\nname = \"Demo_Lib\"\ndynamic = [\"version\"]\nrequires-python = \">=3.9\"\ndependencies = [\"django>=4.2\"]\n\n[project.optional-dependencies]\nyaml = [\"pyyaml\"]\n"
    );
    let before_files =
        [("setup.py", setup_py), ("setup.cfg", setup_cfg)].map(|(file, text)| (file, text, "pyproject.toml", SETUPTOOLS_BUILD));
    for (file, before, manifest, build) in before_files {
        let base_root = scratch(&format!("migrate-{file}-before"), &[("pyproject.toml", build), (file, before)]);
        let head_root = scratch(&format!("migrate-{file}-after"), &[(manifest, &pyproject)]);
        let base = extract(&base_root, json!({})).unwrap();
        let head = extract(&head_root, json!({})).unwrap();
        let _ = fs::remove_dir_all(&base_root);
        let _ = fs::remove_dir_all(&head_root);
        let project = entity(&base, "project:demo-lib");
        assert_eq!(
            (&project["label"], &project["data"]["requiresPython"]),
            (&json!("Demo_Lib"), &json!(">=3.9"))
        );
        edge(&base, "project:demo-lib", "dependencies", "package:django");
        let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
        assert_eq!(comparison["changes"], json!([]), "{file}: {comparison:#}");
    }
    // Without a pyproject.toml before, adding its [build-system] modifies the project, which keeps its ID and edges.
    let base_root = scratch("migrate-setup-py-alone", &[("setup.py", setup_py)]);
    let head_root = scratch("migrate-setup-py-alone-after", &[("pyproject.toml", &pyproject)]);
    let base = extract(&base_root, json!({})).unwrap();
    let head = extract(&head_root, json!({})).unwrap();
    let _ = fs::remove_dir_all(&base_root);
    let _ = fs::remove_dir_all(&head_root);
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    let changes: Vec<(&str, &str)> = comparison["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| (change["id"].as_str().unwrap(), change["status"].as_str().unwrap()))
        .collect();
    assert_eq!(changes, [("project:demo-lib", "modified")], "{comparison:#}");
}
