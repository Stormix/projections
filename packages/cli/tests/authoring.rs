//! The authoring loop: `projections init` scaffolds a projection, or parts of
//! one, and the skill an agent follows to build it.

mod support;

use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

fn git(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?} exited with {}: {}{}",
        output.status,
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
}

fn repository(manifest: Option<&str>) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    git(root.path(), &["init", "--template=", "--quiet"]);
    git(root.path(), &["config", "user.name", "Authoring fixture"]);
    git(root.path(), &["config", "user.email", "authoring@example.invalid"]);
    if let Some(manifest) = manifest {
        fs::write(root.path().join(manifest), "{}\n").unwrap();
    }
    fs::create_dir_all(root.path().join("services/payments")).unwrap();
    fs::write(root.path().join("services/payments/app.yaml"), "name: x\n").unwrap();
    root
}

fn cli(cwd: &Path, args: &[&str]) -> Output {
    crate::support::projections()
        .args(args)
        .current_dir(cwd)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap()
}

fn succeed(output: Output) -> String {
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

fn fail(output: Output) -> String {
    assert!(!output.status.success());
    String::from_utf8(output.stderr).unwrap()
}

/// What a command that fails printed: its standard output, then its standard error.
fn fail_printing(output: Output) -> String {
    assert!(!output.status.success());
    String::from_utf8(output.stdout).unwrap() + &String::from_utf8(output.stderr).unwrap()
}

#[test]
fn explore_reports_ambiguous_workspace_package_manager_as_configuration() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    fs::write(root.join("package-lock.json"), "{}").unwrap();
    fs::write(root.join("bun.lock"), "{}").unwrap();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    let needs = || {
        let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
        listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|candidate| candidate["extractor"] == "workspace-dependencies")
            .unwrap_or_else(|| panic!("{listed}"))["needs"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    };
    let found = needs();
    assert!(
        found.iter().any(|need| {
            let message = need["message"].as_str().unwrap();
            need["kind"] == "configuration"
                && need["blocking"] == true
                && message.contains("inputs.packageManager")
                && message.contains("package-lock.json")
                && message.contains("bun.lock")
        }),
        "{found:?}"
    );
    fs::write(root.join("package.json"), r#"{"packageManager":"npm@10.0.0"}"#).unwrap();
    assert!(needs().is_empty());
    fs::write(root.join("package.json"), "{}").unwrap();
    fs::remove_file(root.join("bun.lock")).unwrap();
    assert!(needs().is_empty());
}

#[test]
fn init_scaffolds_an_extractor_with_a_built_in_renderer_that_runs_from_a_subdirectory() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    let error = fail(cli(root, &["list"]));
    assert!(error.contains("no commits yet"), "{error}");
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    let report = succeed(cli(&root.join("services"), &["init", "service-map"]));
    for path in [
        ".github/projections/service-map/projection.json",
        ".github/projections/service-map/extract.mjs",
        ".agents/skills/projections/SKILL.md",
    ] {
        assert!(root.join(path).is_file(), "{path} was not created");
        assert!(report.contains(path), "{report}");
    }
    assert!(
        report.contains("read by GitHub Copilot, OpenAI Codex, Cursor and Gemini CLI"),
        "{report}"
    );
    assert!(report.contains("projections show -p service-map --trust"));
    assert!(report.contains("projections check -p service-map --trust --no-render"));
    assert!(report.contains("projections check -p service-map --trust --scenario working-tree"));
    assert!(report.contains("Run the full check before committing:\n    projections check -p service-map --trust\n"));
    // The scope hint shows execution as a top-level field, beside extractor.
    assert!(
        report.contains("a top-level field of the definition beside \"extractor\""),
        "{report}"
    );
    assert!(
        report.contains(r#"{"id": "service-map", "extractor": …, "execution": {"scope": ["src/api", "package.json"]}}"#),
        "{report}"
    );
    assert!(report.contains("Ask your coding agent"));
    assert!(!root.join("AGENTS.md").exists(), "only the skill is written");
    assert!(!root.join(".github/projections/service-map/renderer").exists());
    let definition = read(root, ".github/projections/service-map/projection.json");
    assert_eq!(definition["title"], "Service map");
    assert_eq!(definition["renderer"], "graph");
    assert!(definition.get("comparator").is_none());
    assert_eq!(
        definition["extractor"]["command"],
        serde_json::json!(["node", ".github/projections/service-map/extract.mjs"])
    );

    // The starter runs as is, from any directory in the checkout.
    let shown = succeed(cli(&root.join("services/payments"), &["show", "-p", "service-map", "--trust"]));
    assert!(shown.contains("services [directory:services]"), "{shown}");
    let saved: Value = serde_json::from_str(&succeed(cli(root, &["show", "-p", "service-map", "--trust", "--json"]))).unwrap();
    assert_eq!(
        saved["extraction"]["entities"][0]["data"]["extensions"],
        serde_json::json!([".yaml"])
    );
}

#[test]
fn an_extractor_that_runs_tools_only_with_some_inputs_reads_as_needing_trust_only_then() {
    let repo = repository(None);
    let root = repo.path();
    fs::write(
        root.join("services/payments/deployment.yaml"),
        "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: payments\n",
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    // kubernetes-resources runs Helm only when its definition names a chart: explore proposes it untrusted.
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let candidates = listed["candidates"].as_array().unwrap();
    let kubernetes = candidates.iter().find(|item| item["extractor"] == "kubernetes-resources").unwrap();
    assert_eq!(kubernetes["requiresTrust"], false);
    // The view says so in the reference docs' words, and that the definition it prints doesn't need --trust.
    let view = succeed(cli(root, &["extractor", "view", "kubernetes-resources"]));
    assert!(
        view.contains("\nNeeds --trust: when it runs ecosystem tools or repository code (the definition below doesn't)\n"),
        "{view}"
    );
    // One whose definition always runs a command says that it does.
    let view = succeed(cli(root, &["extractor", "view", "command-output"]));
    assert!(
        view.contains("\nNeeds --trust: when it runs ecosystem tools or repository code (the definition below does)\n"),
        "{view}"
    );
    let view = succeed(cli(root, &["extractor", "view", "repository-map"]));
    assert!(view.contains("\nNeeds --trust: no\n"), "{view}");
    let list = succeed(cli(root, &["extractor", "list"]));
    let line = list.lines().find(|line| line.starts_with("kubernetes-resources ")).unwrap();
    assert!(
        line.ends_with(" (needs --trust when it runs ecosystem tools or repository code)"),
        "{line}"
    );
}

#[test]
fn a_fresh_scaffold_checks_clean_in_a_populated_repository() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::write(root.join("docs/guide.md"), "# Guide\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    succeed(cli(root, &["init", "layout", "--no-skill"]));
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Scaffold layout"]);
    // A new projection's first check has nothing to warn about: the starter's data holds only facts about each item.
    let report: Value = serde_json::from_str(&succeed(cli(root, &["check", "-p", "layout", "--trust", "--no-render", "--json"]))).unwrap();
    let steps = report["projections"][0]["steps"].as_array().unwrap();
    let flagged: Vec<&Value> = steps
        .iter()
        .filter(|step| !matches!(step["status"].as_str(), Some("pass" | "skip")))
        .collect();
    assert!(flagged.is_empty(), "{flagged:#?}");
}

#[test]
fn the_go_starter_runs_as_scaffolded() {
    let repo = repository(Some("go.mod"));
    let root = repo.path();
    fs::write(root.join("go.mod"), "module example.com/fixture\n\ngo 1.21\n").unwrap();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    succeed(cli(root, &["init", "layout", "--no-skill"]));
    let definition = read(root, ".github/projections/layout/projection.json");
    assert_eq!(
        definition["extractor"]["command"],
        json!(["go", "run", ".github/projections/layout/extract.go"])
    );
    // Go finds its build cache and configuration from these; without them `go run` fails at once.
    let granted = definition["execution"]["environment"].as_array().unwrap();
    for name in ["HOME", "USERPROFILE", "LOCALAPPDATA", "GOCACHE", "GOMODCACHE", "GOPATH"] {
        assert!(granted.contains(&json!(name)), "{name}: {definition}");
    }
    if Command::new("go").arg("version").output().is_err() {
        eprintln!("skipping the Go starter's run: go is not on PATH");
        return;
    }
    let saved: Value = serde_json::from_str(&succeed(cli(root, &["show", "-p", "layout", "--trust", "--json"]))).unwrap();
    assert_eq!(saved["extraction"]["entities"][0]["id"], "directory:services", "{saved}");
}

#[test]
fn the_swift_starter_runs_as_scaffolded() {
    let repo = repository(Some("Package.swift"));
    let root = repo.path();
    fs::write(
        root.join("Package.swift"),
        "// swift-tools-version:5.9\nimport PackageDescription\n\nlet package = Package(name: \"Fixture\")\n",
    )
    .unwrap();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    // Package.swift selects Swift: the starter is a package on the Swift extractor SDK, which the runner gives it.
    succeed(cli(root, &["init", "layout", "--no-skill"]));
    let definition = read(root, ".github/projections/layout/projection.json");
    assert_eq!(
        definition["extractor"]["command"],
        json!(["swift", "run", "--package-path", ".github/projections/layout"])
    );
    assert_eq!(
        definition["extractor"]["sources"],
        json!([".github/projections/layout/Package.swift", ".github/projections/layout/Sources"])
    );
    let manifest = fs::read_to_string(root.join(".github/projections/layout/Package.swift")).unwrap();
    assert!(manifest.contains(r#"Context.environment["PROJECTIONS_SWIFT_SDK"]"#), "{manifest}");
    assert!(root.join(".github/projections/layout/Sources/Extract.swift").is_file());
    // The compiler finds its toolchain, SDK and module cache from these.
    let granted = definition["execution"]["environment"].as_array().unwrap();
    for name in ["HOME", "LOCALAPPDATA", "DEVELOPER_DIR", "SDKROOT"] {
        assert!(granted.contains(&json!(name)), "{name}: {definition}");
    }
    // The SDK, and so the starter, needs Swift 6.4 or newer; a runner's older Xcode toolchain skips the run.
    let Some(version) = Command::new("swift")
        .arg("--version")
        .output()
        .ok()
        .and_then(|output| swift_version(&output.stdout))
    else {
        eprintln!("skipping the Swift starter's run: swift is not on PATH");
        return;
    };
    if version < (6, 4) {
        eprintln!(
            "skipping the Swift starter's run: it needs Swift 6.4 or newer, and swift is {}.{}",
            version.0, version.1
        );
        return;
    }
    let saved: Value = serde_json::from_str(&succeed(cli(root, &["show", "-p", "layout", "--trust", "--json"]))).unwrap();
    assert_eq!(saved["extraction"]["entities"][0]["id"], "directory:services", "{saved}");
    assert_eq!(
        saved["extraction"]["entities"][0]["data"]["extensions"],
        json!([".yaml"]),
        "{saved}"
    );
    // SwiftPM built outside the repository, which holds only the starter's own source.
    assert!(!root.join(".github/projections/layout/.build").exists());
    assert!(!root.join(".github/projections/layout/Package.resolved").exists());
}

/// The major and minor version `swift --version` printed ("Swift version 6.4.4 (swift-6.4.4-RELEASE)", or Apple's
/// "swift-driver version: 1.120.5 Apple Swift version 6.3.3 (swiftlang-6.3.3.2.1 clang-1700.3.19.1)").
fn swift_version(output: &[u8]) -> Option<(u32, u32)> {
    let text = String::from_utf8_lossy(output);
    let version = text.split("Swift version ").nth(1)?.split_whitespace().next()?;
    let mut parts = version.split('.').map(|part| part.parse::<u32>().ok());
    Some((parts.next()??, parts.next().flatten().unwrap_or(0)))
}

fn read(root: &Path, path: &str) -> Value {
    serde_json::from_slice(&fs::read(root.join(path)).unwrap()).unwrap()
}

/// `--command` takes a JSON argv: given a shell command line, init says what it takes with a fixed example, never that
/// line split into words, without an extraction's diagnostics or hint; given a JSON argv, it uses it.
#[test]
fn init_says_what_command_takes_when_given_a_shell_line() {
    let repository = repository(None);
    let root = repository.path();
    let error = fail(cli(root, &["init", "flags", "--command", "php tools/flags.php", "--no-skill"]));
    assert!(
        error.contains(r#"--command takes the extractor's command as a JSON array of strings, its program first, for example --command '["ruby","tools/flags.rb"]'"#)
            && !error.contains("tools/flags.php")
            && !error.contains("extraction")
            && !error.contains("invalid-json"),
        "{error}"
    );
    for wrong in [
        "[]",
        r#"["php", 1]"#,
        r#"php "tools/flags.php""#,
        "php tools/flags.php | jq .",
        "FLAGS=1 php tools/flags.php",
        "php $HOME/flags.php",
    ] {
        let error = fail(cli(root, &["init", "flags", "--command", wrong, "--no-skill"]));
        assert!(
            error.contains(r#"for example --command '["ruby","tools/flags.rb"]'"#),
            "{wrong}: {error}"
        );
    }
    assert!(!root.join(".github/projections/flags").exists());
    succeed(cli(
        root,
        &["init", "flags", "--command", r#"["php","tools/flags.php"]"#, "--no-skill"],
    ));
    assert_eq!(
        read(root, ".github/projections/flags/projection.json")["extractor"]["command"],
        json!(["php", "tools/flags.php"])
    );
}

#[test]
fn init_adds_a_custom_renderer_and_comparator_to_an_existing_projection() {
    let repo = repository(Some("pyproject.toml"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    succeed(cli(root, &["init", "flags", "--title", "Feature flags: Bob's \"best\""]));
    assert!(
        root.join(".github/projections/flags/extract.py").is_file(),
        "pyproject.toml selects Python"
    );
    let error = fail(cli(root, &["init", "flags"]));
    assert!(error.contains("already exists"), "{error}");

    let report = succeed(cli(root, &["init", "flags", "--renderer", "custom", "--comparator", "custom"]));
    assert!(report.contains("Updated:\n  .github/projections/flags/projection.json"), "{report}");
    assert!(report.contains("npm install && npm run watch"), "{report}");
    assert!(report.contains("Projections: Open Renderer Scenarios…"), "{report}");
    for path in [
        "package.json",
        "renderer.json",
        "vite.config.ts",
        "tsconfig.json",
        ".gitignore",
        "scenarios.json",
        "src/view.tsx",
        "src/diff.tsx",
        "playwright.config.ts",
        "browser/renderer.spec.ts",
    ] {
        assert!(
            root.join(".github/projections/flags/renderer").join(path).is_file(),
            "{path} was not created"
        );
    }
    let definition = read(root, ".github/projections/flags/projection.json");
    assert_eq!(definition["title"], "Feature flags: Bob's \"best\"");
    assert_eq!(
        definition["extractor"]["command"][1], ".github/projections/flags/extract.py",
        "the extractor is kept"
    );
    // The starter only reads the revision's files, so the environment's prepare steps never run for it.
    assert_eq!(definition["extractor"]["access"], "files");
    // The renderer by its package, whose renderer.json builds it: nobody commits its dist/.
    assert_eq!(definition["renderer"]["source"], ".github/projections/flags/renderer");
    assert_eq!(definition["comparator"], ".github/projections/flags/comparator.yaml");
    assert!(
        root.join(".github/projections/flags/comparator.test.yaml").is_file(),
        "the comparator's tests are scaffolded beside it"
    );
    let manifest = read(root, ".github/projections/flags/renderer/package.json");
    assert_eq!(manifest["name"], "flags-renderer");
    assert_eq!(manifest["projections"]["renderer"], "dist");
    let config = fs::read_to_string(root.join(".github/projections/flags/renderer/vite.config.ts")).unwrap();
    // The build generates the entry from the view; the manifest's fields come from renderer.json.
    assert!(config.contains("rendererConfig({view: 'src/view.tsx'})"), "{config}");
    assert!(
        !root.join(".github/projections/flags/renderer/src/main.tsx").exists(),
        "a scaffolded renderer has no entry of its own"
    );
    let source = read(root, ".github/projections/flags/renderer/renderer.json");
    assert_eq!(
        (&source["name"], &source["title"]),
        (&json!("flags"), &json!("Feature flags: Bob's \"best\""))
    );
    assert_eq!(source["comparisonModes"][0], "diff");
    assert_eq!(source["build"], json!({"command": ["npm", "run", "build"], "output": "dist"}));
    let scenarios = read(root, ".github/projections/flags/renderer/scenarios.json");
    assert_eq!(scenarios["renderer"], "flags");
    succeed(cli(root, &["validate", ".github/projections/flags/renderer/scenarios.json"]));

    // The package's files are committed, even in a repository that ignores package.json and the like: a projection
    // reads its declared sources from Git. Its dist/ never is: renderer.json's build writes it.
    let gitignore = fs::read_to_string(root.join(".gitignore")).ok();
    fs::write(
        root.join(".gitignore"),
        "dist/\npackage.json\ntsconfig.json\n*.ts\n*.tsx\nscenarios.json\nsrc/\nbrowser/\n",
    )
    .unwrap();
    for path in [
        "package.json",
        "renderer.json",
        "vite.config.ts",
        "tsconfig.json",
        "scenarios.json",
        "src/view.tsx",
        "src/diff.tsx",
        "playwright.config.ts",
        "browser/renderer.spec.ts",
    ] {
        let path = format!(".github/projections/flags/renderer/{path}");
        let ignored = Command::new("git")
            .args(["check-ignore", "-q", "--no-index", &path])
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .status()
            .unwrap();
        assert_eq!(ignored.code(), Some(1), "{path} is ignored");
    }
    fs::write(root.join(".gitignore"), "").unwrap();
    let built = Command::new("git")
        .args([
            "check-ignore",
            "-q",
            "--no-index",
            ".github/projections/flags/renderer/dist/index.html",
        ])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .status()
        .unwrap();
    assert_eq!(built.code(), Some(0), "dist/ is ignored");
    match gitignore {
        Some(text) => fs::write(root.join(".gitignore"), text).unwrap(),
        None => fs::remove_file(root.join(".gitignore")).unwrap(),
    }

    // A part is never scaffolded over existing files, and nothing is written then.
    // Styling comes from the kit and the theme: the scaffold has no CSS of its own.
    assert!(!root.join(".github/projections/flags/renderer/src/styles.css").exists());
    let view = root.join(".github/projections/flags/renderer/src/view.tsx");
    fs::write(&view, "// edited\n").unwrap();
    let error = fail(cli(root, &["init", "flags", "--renderer", "custom"]));
    assert!(error.contains("already has files"), "{error}");
    assert_eq!(fs::read_to_string(&view).unwrap(), "// edited\n");

    // The starter comparator passes the starter tests.
    let report: Value = serde_json::from_slice(&cli(root, &["check", "-p", "flags", "--no-render", "--json"]).stdout).unwrap();
    let tests = report["projections"][0]["steps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|step| step["id"] == "comparator-tests")
        .unwrap();
    assert_eq!(tests["status"], "pass", "{tests}");
    assert_eq!(tests["file"], ".github/projections/flags/comparator.test.yaml");
    assert_eq!(tests["message"], "2 cases pass");

    // The starter comparator checks and runs.
    git(root, &["add", "--all"]);
    git(root, &["commit", "--quiet", "-m", "Scaffold"]);
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::write(root.join("docs/index.md"), "# Docs\n").unwrap();
    let compared = succeed(cli(root, &["compare", "HEAD", "-p", "flags", "--trust"]));
    assert!(
        compared.contains("Comparator: .github/projections/flags/comparator.yaml"),
        "{compared}"
    );
    assert!(compared.contains("Added entity docs [directory:docs]"), "{compared}");
}

/// A development build scaffolds a renderer on the SDK tarball packed with its own version when the pack directory has
/// one, as the rolling main build ships it, rather than the one named for the package's version, whose contents change
/// from build to build under the same name.
#[test]
fn a_development_build_scaffolds_on_the_sdk_packed_with_its_own_version() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    let reported = succeed(cli(root, &["--version"]));
    let own = reported.split_whitespace().last().unwrap().to_owned();
    let packs = tempfile::tempdir().unwrap();
    let file = |version: &str| format!("githubnext-projections-sdk-{version}.tgz");
    fs::write(packs.path().join(file(env!("CARGO_PKG_VERSION"))), b"package version").unwrap();
    fs::write(packs.path().join(file(&own)), b"own version").unwrap();
    let output = crate::support::projections()
        .args([
            "init",
            "flags",
            "--extractor",
            "workspace-dependencies",
            "--renderer",
            "custom",
            "--no-skill",
        ])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("PROJECTIONS_RENDERER_PACKAGES", packs.path())
        .output()
        .unwrap();
    succeed(output);
    let manifest = read(root, ".github/projections/flags/renderer/package.json");
    assert_eq!(
        manifest["dependencies"]["@githubnext/projections-sdk"],
        json!(format!("file:vendor/{}", file(&own)))
    );
    let copy = root.join(".github/projections/flags/renderer/vendor").join(file(&own));
    assert_eq!(fs::read(copy).unwrap(), b"own version");
}

#[test]
fn a_renderer_scaffolded_from_a_pack_directory_installs_from_any_clone() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    let version = env!("CARGO_PKG_VERSION");
    let file = format!("githubnext-projections-sdk-{version}.tgz");
    let init = |id: &str, packages: &Path| {
        let output = crate::support::projections()
            .args(["init", id, "--extractor", "workspace-dependencies", "--renderer", "custom"])
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PROJECTIONS_RENDERER_PACKAGES", packages)
            .output()
            .unwrap();
        succeed(output)
    };
    // A pack directory outside the repository, such as a cache: the renderer package holds a copy.
    let packs = tempfile::tempdir().unwrap();
    fs::write(packs.path().join(&file), b"packed").unwrap();
    let report = init("flags", packs.path());
    let specifier = format!("file:vendor/{file}");
    assert!(
        report.contains(&format!("installs @githubnext/projections-sdk from {specifier}")),
        "{report}"
    );
    let manifest = read(root, ".github/projections/flags/renderer/package.json");
    assert_eq!(manifest["dependencies"]["@githubnext/projections-sdk"], json!(specifier));
    assert_eq!(manifest["overrides"]["@githubnext/projections-sdk"], json!(specifier));
    let copy = format!(".github/projections/flags/renderer/vendor/{file}");
    assert_eq!(fs::read(root.join(&copy)).unwrap(), b"packed");
    // It's committed, even in a repository that ignores vendor/ or tarballs.
    fs::write(root.join(".gitignore"), "vendor/\n*.tgz\n").unwrap();
    let ignored = Command::new("git")
        .args(["check-ignore", "-q", "--no-index", &copy])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .status()
        .unwrap();
    assert_eq!(ignored.code(), Some(1), "{copy} is ignored");
    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "flags"]).stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    assert!(items.iter().all(|item| item["title"] != "Renderer package"), "{items:?}");

    // One the repository holds is referred to where it is.
    fs::create_dir_all(root.join("vendor/packs")).unwrap();
    fs::write(root.join("vendor/packs").join(&file), b"packed").unwrap();
    init("inner", &root.join("vendor/packs"));
    let manifest = read(root, ".github/projections/inner/renderer/package.json");
    assert_eq!(
        manifest["dependencies"]["@githubnext/projections-sdk"],
        json!(format!("file:../../../../vendor/packs/{file}"))
    );
    assert!(!root.join(".github/projections/inner/renderer/vendor").exists());

    // doctor and check say a file: path only this machine has won't install elsewhere.
    let path = ".github/projections/flags/renderer/package.json";
    let mut manifest = read(root, path);
    let absolute = format!("file:{}", packs.path().join(&file).display().to_string().replace('\\', "/"));
    manifest["dependencies"]["@githubnext/projections-sdk"] = json!(absolute);
    manifest["overrides"]["@githubnext/projections-sdk"] = json!(absolute);
    fs::write(root.join(path), manifest.to_string()).unwrap();
    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "flags"]).stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    let warning = items
        .iter()
        .find(|item| item["title"] == "Renderer package")
        .unwrap_or_else(|| panic!("{items:?}"));
    assert_eq!(warning["status"], "warn");
    assert!(
        warning["message"].as_str().unwrap().contains("an absolute path on this machine"),
        "{warning}"
    );
    let check: Value = serde_json::from_slice(&cli(root, &["check", "-p", "flags", "--no-render", "--json"]).stdout).unwrap();
    let steps = check["projections"][0]["steps"].as_array().unwrap();
    let warning = steps
        .iter()
        .find(|step| step["id"] == "renderer-package")
        .unwrap_or_else(|| panic!("{steps:?}"));
    assert!(
        warning["message"].as_str().unwrap().contains("an absolute path on this machine"),
        "{warning}"
    );
}

#[test]
fn doctor_and_check_warn_when_a_renderer_package_is_not_this_version() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    succeed(cli(
        root,
        &["init", "flags", "--extractor", "workspace-dependencies", "--renderer", "custom"],
    ));
    let path = ".github/projections/flags/renderer/package.json";
    let mut manifest = read(root, path);
    manifest["dependencies"]["@githubnext/projections-sdk"] =
        json!("https://github.com/githubnext/projections/releases/download/v9.9.9/githubnext-projections-sdk-9.9.9.tgz");
    fs::write(root.join(path), manifest.to_string()).unwrap();
    let expected = format!(
        ".github/projections/flags/renderer uses @githubnext/projections-sdk 9.9.9, but this projections is {}",
        projections_cli::VERSION
    );

    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "flags"]).stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    let warning = items
        .iter()
        .find(|item| item["title"] == "Renderer package")
        .expect("a renderer package item");
    assert_eq!(warning["status"], "warn");
    assert!(warning["message"].as_str().unwrap().contains(&expected), "{warning}");

    let check: Value = serde_json::from_slice(&cli(root, &["check", "-p", "flags", "--no-render", "--json"]).stdout).unwrap();
    let steps = check["projections"][0]["steps"].as_array().unwrap();
    let warning = steps
        .iter()
        .find(|step| step["id"] == "renderer-package")
        .expect("a renderer package step");
    assert_eq!(warning["status"], "warn");
    assert!(warning["message"].as_str().unwrap().contains(&expected), "{warning}");

    // At this CLI's version, neither says anything.
    let version = env!("CARGO_PKG_VERSION");
    manifest["dependencies"]["@githubnext/projections-sdk"] = json!(format!(
        "https://github.com/githubnext/projections/releases/download/v{version}/githubnext-projections-sdk-{version}.tgz"
    ));
    fs::write(root.join(path), manifest.to_string()).unwrap();
    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "flags"]).stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    assert!(items.iter().all(|item| item["title"] != "Renderer package"), "{items:?}");

    // A renderer still on the package's former name is told the rename and its fix.
    let current = manifest["dependencies"]["@githubnext/projections-sdk"].take();
    manifest["dependencies"]
        .as_object_mut()
        .unwrap()
        .remove("@githubnext/projections-sdk");
    manifest["dependencies"]["@githubnext/projections"] = current;
    fs::write(root.join(path), manifest.to_string()).unwrap();
    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "flags"]).stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    let warning = items
        .iter()
        .find(|item| item["title"] == "Renderer package")
        .unwrap_or_else(|| panic!("{items:?}"));
    let message = warning["message"].as_str().unwrap();
    assert!(
        message.contains("depends on @githubnext/projections, which was renamed @githubnext/projections-sdk"),
        "{warning}"
    );
    assert!(
        message.contains("npm pkg delete \"dependencies.@githubnext/projections\""),
        "{warning}"
    );
}

/// A renderer package on another SDK is told the tarball of the matching SDK this machine has: the one
/// `PROJECTIONS_RENDERER_PACKAGES` holds, or the one shipped in the `packages` directory beside the executable, as the
/// rolling `cli-main` build ships it. It copies it into its `vendor/` directory and installs it from there.
#[test]
fn check_names_the_matching_sdk_tarball_this_machine_has() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    succeed(cli(
        root,
        &["init", "flags", "--extractor", "workspace-dependencies", "--renderer", "custom"],
    ));
    let path = ".github/projections/flags/renderer/package.json";
    let mut manifest = read(root, path);
    manifest["dependencies"]["@githubnext/projections-sdk"] =
        json!("https://github.com/githubnext/projections/releases/download/v0.3.6/githubnext-projections-sdk-0.3.6.tgz");
    fs::write(root.join(path), manifest.to_string()).unwrap();
    let file = format!("githubnext-projections-sdk-{}.tgz", env!("CARGO_PKG_VERSION"));
    let warning = |projections: &Path, packages: Option<&Path>| -> String {
        let mut command = Command::new(projections);
        command
            .args(["check", "-p", "flags", "--no-render", "--json"])
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env_remove("PROJECTIONS_RENDERER_PACKAGES");
        if let Some(packages) = packages {
            command.env("PROJECTIONS_RENDERER_PACKAGES", packages);
        }
        let check: Value = serde_json::from_slice(&command.output().unwrap().stdout).unwrap();
        let steps = check["projections"][0]["steps"].as_array().unwrap();
        let step = steps
            .iter()
            .find(|step| step["id"] == "renderer-package")
            .unwrap_or_else(|| panic!("{steps:?}"));
        step["message"].as_str().unwrap().to_owned()
    };

    // A renderer init scaffolded from such a pack overrides the SDK too, which npm would hold to: the fix drops it.
    manifest["overrides"]["@githubnext/projections-sdk"] = json!("file:vendor/githubnext-projections-sdk-0.3.6.tgz");
    fs::write(root.join(path), manifest.to_string()).unwrap();
    let packs = tempfile::tempdir().unwrap();
    let packs = projections_extractor_sdk::canonical(packs.path()).unwrap();
    fs::write(packs.join(&file), "").unwrap();
    let message = warning(Path::new(env!("CARGO_BIN_EXE_projections")), Some(&packs));
    assert!(
        message.contains(&format!(
            "so copy {} (the SDK tarball in PROJECTIONS_RENDERER_PACKAGES) into .github/projections/flags/renderer/vendor/, then run npm pkg delete \"overrides.@githubnext/projections-sdk\" && npm install ./vendor/{file} there",
            packs.join(&file).display()
        )),
        "{message}"
    );
    manifest["overrides"].as_object_mut().unwrap().remove("@githubnext/projections-sdk");
    fs::write(root.join(path), manifest.to_string()).unwrap();
    // A relative directory with nothing packed yet is where this run found it, quoted for the shell.
    let message = warning(Path::new(env!("CARGO_BIN_EXE_projections")), Some(Path::new("sdk packs")));
    let destination = message
        .split_once("--pack-destination '")
        .and_then(|(_, rest)| rest.split_once("' in the checkout this projections was built from, then copy "))
        .map(|(destination, _)| Path::new(destination).to_path_buf())
        .unwrap_or_else(|| panic!("{message}"));
    // As the run saw its working directory, which may be spelled differently (Windows' short names).
    assert!(destination.is_absolute(), "{message}");
    assert_eq!(destination.file_name().unwrap(), "sdk packs", "{message}");
    assert_eq!(
        projections_extractor_sdk::canonical(destination.parent().unwrap()).unwrap(),
        projections_extractor_sdk::canonical(root).unwrap(),
        "{message}"
    );
    assert!(
        message.contains(&format!(
            "so pack it into {} first with npm pack --workspace packages/sdk",
            destination.display()
        )),
        "{message}"
    );

    // A build shipped with its SDK beside it, copied out of the checkout it was built in.
    let shipped = tempfile::tempdir().unwrap();
    let shipped = projections_extractor_sdk::canonical(shipped.path()).unwrap();
    let projections = shipped.join(Path::new(env!("CARGO_BIN_EXE_projections")).file_name().unwrap());
    fs::copy(env!("CARGO_BIN_EXE_projections"), &projections).unwrap();
    fs::create_dir_all(shipped.join("packages")).unwrap();
    fs::write(shipped.join("packages").join(&file), "").unwrap();
    let message = warning(&projections, None);
    assert!(
        message.contains(&format!(
            "so copy {} (the SDK tarball shipped beside this projections) into .github/projections/flags/renderer/vendor/, then run npm install ./vendor/{file} there",
            shipped.join("packages").join(&file).display()
        )),
        "{message}"
    );
}

#[test]
fn a_development_build_outside_its_checkout_says_it_has_no_renderer_sdk_before_scaffolding_one() {
    // The build, copied out of the checkout it was built in, as one copied onto another machine is.
    let elsewhere = tempfile::tempdir().unwrap();
    let projections = elsewhere
        .path()
        .join(Path::new(env!("CARGO_BIN_EXE_projections")).file_name().unwrap());
    fs::copy(env!("CARGO_BIN_EXE_projections"), &projections).unwrap();
    let version = String::from_utf8(Command::new(&projections).arg("--version").output().unwrap().stdout).unwrap();
    if !version.contains("-dev.") {
        // A build of a release's commit is the release, whose SDK the release has.
        return;
    }
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    let run = |args: &[&str], packages: Option<&Path>| {
        let mut command = Command::new(&projections);
        command
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env_remove("PROJECTIONS_RENDERER_PACKAGES");
        if let Some(packages) = packages {
            command.env("PROJECTIONS_RENDERER_PACKAGES", packages);
        }
        command.output().unwrap()
    };
    let init = ["init", "flags", "--extractor", "workspace-dependencies", "--renderer", "custom"];

    let refused = run(&init, None);
    assert!(!refused.status.success());
    let stderr = String::from_utf8_lossy(&refused.stderr);
    assert!(stderr.contains("development build"), "{stderr}");
    assert!(stderr.contains("npm pack --workspace packages/sdk"), "{stderr}");
    assert!(stderr.contains("PROJECTIONS_RENDERER_PACKAGES"), "{stderr}");
    assert!(!root.join(".github/projections/flags").exists(), "nothing is written");

    // With a pack of the SDK, it scaffolds the renderer from it; doctor then says nothing of it, and without the pack
    // says what init did.
    let packs = tempfile::tempdir().unwrap();
    let tarball = format!("githubnext-projections-sdk-{}.tgz", env!("CARGO_PKG_VERSION"));
    fs::write(packs.path().join(&tarball), "").unwrap();
    succeed(run(&init, Some(packs.path())));
    let doctor = |packages| -> Value { serde_json::from_slice(&run(&["doctor", "--json", "-p", "flags"], packages).stdout).unwrap() };
    let sdk = |report: &Value| {
        report["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["title"] == "Renderer SDK")
            .cloned()
    };
    assert_eq!(sdk(&doctor(Some(packs.path()))), None);
    let warned = sdk(&doctor(None)).expect("a renderer SDK item");
    assert_eq!(warned["status"], "warn");
    assert!(
        warned["message"].as_str().unwrap().contains("npm pack --workspace packages/sdk"),
        "{warned}"
    );
}

#[cfg(unix)]
#[test]
fn doctor_and_explore_report_an_sdk_global_json_pins_that_isnt_installed() {
    use std::os::unix::fs::PermissionsExt;
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("src/App")).unwrap();
    fs::write(root.join("src/App/App.csproj"), "<Project Sdk=\"Microsoft.NET.Sdk\" />\n").unwrap();
    fs::write(
        root.join("global.json"),
        r#"{"sdk": {"version": "10.0.100", "rollForward": "latestFeature"}}"#,
    )
    .unwrap();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    fs::write(
        root.join(".github/projections/app-api.json"),
        r#"{"id": "app-api", "title": "App API", "extractor": "dotnet-public-api", "renderer": "api", "inputs": {"project": "src/App/App.csproj"}}"#,
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    // Only SDK 11 is installed, with its runtime, which runs the built-in's program.
    let tools = tempfile::tempdir().unwrap();
    let dotnet = tools.path().join("dotnet");
    fs::write(
        &dotnet,
        "#!/bin/sh\ncase \"$1\" in\n--list-runtimes) echo 'Microsoft.NETCore.App 11.0.0 [/opt/dotnet/shared]';;\n*) echo '11.0.100 [/opt/dotnet/sdk]';;\nesac\n",
    )
    .unwrap();
    fs::set_permissions(&dotnet, fs::Permissions::from_mode(0o755)).unwrap();
    let path =
        std::env::join_paths(std::iter::once(tools.path().to_owned()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())))
            .unwrap();
    let run = |args: &[&str]| -> Value {
        let output = crate::support::projections()
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PATH", &path)
            .output()
            .unwrap();
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let missing = "pins .NET SDK 10.0.100 (rollForward latestFeature: 10.0.100 or a later 10.0 SDK)";

    let doctor = run(&["doctor", "--json", "-p", "app-api"]);
    assert_eq!(doctor["ok"], false, "{doctor}");
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    let sdk = items
        .iter()
        .find(|item| item["title"] == ".NET SDK")
        .unwrap_or_else(|| panic!("{items:?}"));
    assert_eq!(sdk["status"], "fail");
    assert!(sdk["message"].as_str().unwrap().contains(missing), "{sdk}");
    assert!(sdk["message"].as_str().unwrap().contains("has only 11.0.100"), "{sdk}");
    assert!(sdk["message"].as_str().unwrap().starts_with("global.json pins"), "{sdk}");

    let listed = run(&["explore", "--list", "--json"]);
    let candidates = listed["candidates"].as_array().unwrap();
    let api = candidates.iter().find(|item| item["extractor"] == "dotnet-public-api").unwrap();
    assert_eq!(api["needs"][0]["kind"], "install", "{api}");
    assert!(api["needs"][0]["message"].as_str().unwrap().contains(missing), "{api}");

    // With an SDK it accepts, neither says anything.
    fs::write(root.join("global.json"), r#"{"sdk": {"version": "11.0.100"}}"#).unwrap();
    let doctor = run(&["doctor", "--json", "-p", "app-api"]);
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    assert!(items.iter().all(|item| item["title"] != ".NET SDK"), "{items:?}");
    let listed = run(&["explore", "--list", "--json"]);
    let api = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["extractor"] == "dotnet-public-api")
        .unwrap();
    // Only what its build reaches over the network, which it declares whatever is installed.
    let needs = api["needs"].as_array().unwrap();
    assert!(needs.iter().all(|need| need["kind"] == "network"), "{api}");
}

#[test]
fn init_keeps_a_skill_it_did_not_write_and_never_assumes_a_toolchain() {
    let repo = repository(None);
    let root = repo.path();
    let report = succeed(cli(root, &["init"]));
    assert!(report.contains("projections init <id>"), "{report}");
    let skill = root.join(".agents/skills/projections/SKILL.md");
    assert!(skill.is_file());
    assert!(!root.join(".github/projections").exists());
    fs::write(&skill, "customized\n").unwrap();

    // Without a toolchain manifest the language must be chosen.
    let error = fail(cli(root, &["init", "x"]));
    assert!(error.contains("--language"), "{error}");
    assert!(!root.join(".github/projections").exists());

    let report = succeed(cli(root, &["init", "x", "--language", "go"]));
    assert!(
        report.contains(".agents/skills/projections/SKILL.md (kept: it has no metadata.projections-version"),
        "{report}"
    );
    assert_eq!(fs::read_to_string(&skill).unwrap(), "customized\n");
    let definition = read(root, ".github/projections/x/projection.json");
    assert_eq!(
        definition["extractor"]["command"],
        serde_json::json!(["go", "run", ".github/projections/x/extract.go"])
    );
}

#[test]
fn init_puts_the_skill_where_asked_and_where_claude_code_reads_it() {
    let repo = repository(None);
    let root = repo.path();
    let report = succeed(cli(root, &["init", "--skills-dir", ".github/skills", "--claude", "copy"]));
    assert!(
        report.contains(".github/skills/projections/SKILL.md (created)\n    read by GitHub Copilot\n"),
        "{report}"
    );
    assert!(
        report.contains(".claude/skills/projections/SKILL.md (created)\n    read by Claude Code\n"),
        "{report}"
    );
    assert!(report.contains("init keeps it in sync"), "{report}");
    let report = succeed(cli(root, &["init"]));
    assert!(report.contains(".github/skills/projections/SKILL.md (up to date)"), "{report}");
    assert!(report.contains(".claude/skills/projections/SKILL.md (up to date)"), "{report}");
    // A bare --claude is accepted, and is a no-op once Claude Code reads the skill.
    let report = succeed(cli(root, &["init", "--skills-dir", ".claude/skills", "--claude"]));
    assert!(report.contains("Claude Code already reads .claude/skills"), "{report}");
    assert!(
        report.contains(".github/skills/projections/SKILL.md (removed, so agents see one copy)"),
        "{report}"
    );
    let error = fail(cli(root, &["init", "--skills-dir", "../elsewhere"]));
    assert!(error.contains("--skills-dir must be a directory inside the repository"), "{error}");
}

#[test]
fn init_no_skill_writes_the_projection_alone() {
    let repo = repository(None);
    let root = repo.path();
    let report = succeed(cli(root, &["init", "x", "--language", "go", "--no-skill"]));
    assert!(report.contains("Agent skill: not written (--no-skill)\n"), "{report}");
    assert!(report.contains("follow the guide `projections help authoring` prints"), "{report}");
    assert!(root.join(".github/projections/x/projection.json").is_file());
    for directory in [".agents", ".claude", ".github/skills"] {
        assert!(!root.join(directory).exists(), "{directory}");
    }
    let error = fail(cli(root, &["init", "--no-skill"]));
    assert!(error.contains("<ID>"), "{error}");
    // Without it, init says what it wrote and how to skip it.
    let report = succeed(cli(root, &["init", "y", "--language", "go"]));
    assert!(report.contains(".agents/skills/projections/SKILL.md (created)"), "{report}");
    assert!(report.contains("--no-skill doesn't write it"), "{report}");
}

#[test]
fn init_uses_built_in_components_when_asked() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    succeed(cli(
        root,
        &[
            "init",
            "deps",
            "--extractor",
            "workspace-dependencies",
            "--renderer",
            "dependencies",
        ],
    ));
    let definition = read(root, ".github/projections/deps/projection.json");
    assert_eq!(definition["extractor"], "workspace-dependencies");
    assert_eq!(definition["renderer"], "dependencies");
    // A built-in extractor and renderer need nothing in the folder but the definition.
    assert_eq!(fs::read_dir(root.join(".github/projections/deps")).unwrap().count(), 1);
    let error = fail(cli(root, &["init", "other", "--extractor", "nonsense"]));
    assert!(error.contains("projections extractor list"), "{error}");
}

#[test]
fn help_authoring_prints_the_skill() {
    let directory = tempfile::tempdir().unwrap();
    let guide = succeed(cli(directory.path(), &["help", "authoring"]));
    assert!(guide.starts_with("# Building a custom projection"));
    assert!(guide.contains("Aim for recognition"));
    assert!(guide.contains("projections explore --sweep --json"));
    let help = succeed(cli(directory.path(), &["help", "init"]));
    assert!(help.contains("--renderer custom"), "{help}");
    let error = fail(cli(directory.path(), &["help", "nonsense"]));
    assert!(error.contains("topics: authoring"), "{error}");
}

#[test]
fn raw_extractor_output_is_shown_and_checked_without_running_the_extractor() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    succeed(cli(root, &["init", "service-map"]));
    let raw = root.join("hand-made.json");
    fs::write(
        &raw,
        r#"{"protocolVersion": 0, "schema": "graph/v0",
            "entities": [{"id": "service:b", "kind": "service", "label": "B"},
                         {"id": "service:a", "kind": "service", "label": "A"}],
            "relationships": [{"id": "calls:a->b", "kind": "calls", "from": "service:a", "to": "service:b"}]}"#,
    )
    .unwrap();
    let raw = raw.to_str().unwrap();

    // Without the projection it says what the file is.
    let error = fail(cli(root, &["show", "--from", raw]));
    assert!(error.contains("extractor output"), "{error}");
    assert!(error.contains("-p ID"), "{error}");

    // With it, the working tree's definition normalizes, digests and validates
    // it; no extractor runs, so no --trust is needed.
    let document: Value = serde_json::from_str(&succeed(cli(root, &["show", "--from", raw, "-p", "service-map", "--json"]))).unwrap();
    assert_eq!(document["format"], "projections.extraction");
    assert_eq!(document["projection"]["id"], "service-map");
    assert_eq!(document["extraction"]["entities"][0]["id"], "service:a");
    assert_eq!(document["digest"].as_str().unwrap().len(), 64);
    assert_eq!(document["provenance"]["reproducibility"], "unknown");
    let saved = root.join("saved.json");
    fs::write(&saved, serde_json::to_vec(&document).unwrap()).unwrap();
    succeed(cli(root, &["validate", saved.to_str().unwrap(), "--quiet"]));
    let text = succeed(cli(root, &["show", "--from", raw, "-p", "service-map"]));
    assert!(text.contains("Supplied as extractor output"), "{text}");

    let report: Value = serde_json::from_str(&succeed(cli(
        root,
        &["check", "-p", "service-map", "--from", raw, "--no-render", "--json"],
    )))
    .unwrap();
    let steps = &report["projections"][0]["steps"];
    assert_eq!(steps[1]["title"], "Supplied extraction");
    assert_eq!(steps[1]["status"], "pass");
    assert_eq!(steps[2]["status"], "skip");

    // An invalid one fails with the offending item's path.
    fs::write(
        root.join("broken.json"),
        r#"{"protocolVersion": 0, "schema": "graph/v0", "entities": [],
            "relationships": [{"id": "x", "kind": "k", "from": "a", "to": "b"}]}"#,
    )
    .unwrap();
    let output = cli(root, &["show", "--from", "broken.json", "-p", "service-map", "--json"]);
    assert!(!output.status.success());
    let error: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(error["error"]["code"], "INVALID_EXTRACTION");
    assert_eq!(error["error"]["diagnostics"][0]["path"], "/relationships/0/from");
}

#[test]
fn init_accepts_only_built_in_renderers_the_guide_lists() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    let guide = succeed(cli(root, &["help", "authoring"]));
    if guide.contains("doesn't include the built-in renderers") {
        eprintln!("skipped: this build embeds no renderers to check against");
        return;
    }
    let error = fail(cli(root, &["init", "files", "--renderer", "tree"]));
    assert!(error.contains("There is no built-in renderer tree"), "{error}");
    assert!(!root.join(".github/projections/files/projection.json").exists());
    // Every renderer the error offers is one the guide lists, and is accepted.
    let offered = error
        .split("Built-in renderers: ")
        .nth(1)
        .and_then(|rest| rest.split(';').next())
        .unwrap();
    for name in offered.split(", ") {
        assert!(guide.contains(&format!("`{name}`")), "{name} is not in the guide");
    }
    succeed(cli(root, &["init", "files", "--renderer", "dag"]));
    let definition: Value = serde_json::from_slice(&fs::read(root.join(".github/projections/files/projection.json")).unwrap()).unwrap();
    assert_eq!(definition["renderer"], "dag");
}

#[test]
fn uncommitted_projection_code_compares_real_history() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    succeed(cli(root, &["init", "files"]));
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Scaffold files"]);
    git(root, &["tag", "v1"]);
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::write(root.join("docs/readme.md"), "x\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Add docs"]);
    git(root, &["tag", "v2"]);
    // An uncommitted extractor edit applies only with --definition-revision working-tree.
    let extractor = root.join(".github/projections/files/extract.mjs");
    let source = fs::read_to_string(&extractor).unwrap();
    fs::write(&extractor, source.replace("label: name,", "label: name.toUpperCase(),")).unwrap();
    let labels = |document: &Value| -> Vec<String> {
        document["after"]["extraction"]["entities"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entity| entity["label"].as_str().unwrap().to_owned())
            .collect()
    };
    let committed: Value = serde_json::from_str(&succeed(cli(root, &["compare", "v1..v2", "-p", "files", "--trust", "--json"]))).unwrap();
    assert!(labels(&committed).contains(&"docs".to_owned()), "{:?}", labels(&committed));
    let live: Value = serde_json::from_str(&succeed(cli(
        root,
        &[
            "compare",
            "v1..v2",
            "-p",
            "files",
            "--trust",
            "--json",
            "--definition-revision",
            "working-tree",
        ],
    )))
    .unwrap();
    assert!(labels(&live).contains(&"DOCS".to_owned()), "{:?}", labels(&live));
    assert!(
        live["notices"][0].as_str().unwrap().contains("working tree's definition"),
        "{}",
        live["notices"]
    );
}

#[test]
fn explore_proposes_applicable_projections_as_trials_without_writing() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    fs::create_dir_all(root.join("db")).unwrap();
    fs::write(root.join("db/schema.prisma"), "model User {\n  id Int @id\n}\n").unwrap();
    fs::create_dir_all(root.join("tests/fixtures")).unwrap();
    fs::write(root.join("tests/fixtures/main.tf"), "resource \"x\" \"y\" {}\n").unwrap();
    // An API document, found by its top level wherever it lives; one in fixtures describes another system.
    fs::create_dir_all(root.join("services/billing")).unwrap();
    fs::write(root.join("services/billing/api.yaml"), "openapi: 3.1.0\npaths: {}\n").unwrap();
    fs::write(root.join("tests/fixtures/swagger.json"), "{\"swagger\": \"2.0\"}").unwrap();
    // Fixture and test data directories in any case: Kotlin's golden `testData`, a capitalized `Fixtures`.
    fs::create_dir_all(root.join("compiler-plugin/testData/openapi")).unwrap();
    fs::write(
        root.join("compiler-plugin/testData/openapi/basic.expected.json"),
        "{\"openapi\": \"3.1.0\", \"paths\": {}}",
    )
    .unwrap();
    fs::create_dir_all(root.join("Fixtures")).unwrap();
    fs::write(root.join("Fixtures/swagger.json"), "{\"swagger\": \"2.0\"}").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let before = fs::read_dir(root).unwrap().count();

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    assert_eq!(listed["format"], "projections.explore");
    let candidates = listed["candidates"].as_array().unwrap();
    let ids: Vec<&str> = candidates.iter().map(|item| item["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&"workspace-dependencies"), "{ids:?}");
    assert!(ids.contains(&"prisma-schema"), "{ids:?}");
    // Fixtures describe other systems.
    assert!(!ids.contains(&"terraform-infrastructure"), "{ids:?}");
    assert!(!ids.contains(&"terraform-modules"), "{ids:?}");
    let openapi: Vec<&Value> = candidates.iter().filter(|item| item["extractor"] == "openapi-spec").collect();
    assert_eq!(openapi.len(), 1, "{ids:?}");
    assert_eq!(openapi[0]["id"], "openapi-spec-api");
    assert_eq!(openapi[0]["definition"]["inputs"]["document"], "services/billing/api.yaml");
    assert_eq!(openapi[0]["requiresTrust"], false);
    // Demonstrations that apply to every repository are never proposed.
    assert!(!ids.contains(&"repository-map") && !ids.contains(&"code-statistics"), "{ids:?}");
    let prisma = candidates.iter().find(|item| item["id"] == "prisma-schema").unwrap();
    assert_eq!(prisma["basis"]["examples"][0], "db/schema.prisma");
    assert_eq!(prisma["requiresTrust"], false);
    assert!(prisma["adopted"].is_null());
    let text = succeed(cli(root, &["explore", "--list"]));
    assert!(text.contains("found `db/schema.prisma`"), "{text}");
    // Nothing was written.
    assert_eq!(fs::read_dir(root).unwrap().count(), before);
    assert!(!root.join(".github").exists());

    // A trial definition runs like an authored one, without its file.
    let runner = crate::support::runner(root.to_path_buf(), false)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .with_trials(vec![prisma["definition"].clone()])
        .unwrap();
    let shown = runner.show("prisma-schema", "HEAD", None).unwrap();
    assert_eq!(shown["extraction"]["schema"], "database/v0");

    // An authored definition with the extractor marks it adopted.
    succeed(cli(
        root,
        &["init", "data", "--extractor", "prisma-schema", "--renderer", "database"],
    ));
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let prisma = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "prisma-schema")
        .unwrap()
        .clone();
    assert_eq!(prisma["adopted"], "data");
}

#[test]
fn explore_excludes_prisma_8_contracts_from_proposals() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("db")).unwrap();
    fs::write(root.join("db/contract.prisma"), "// use prisma-8\ncapabilities { +postgres18 }\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Prisma 8"]);

    let list = || -> Value { serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap() };
    let only_new = list();
    assert!(
        only_new["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["extractor"] != "prisma-schema"),
        "{only_new}"
    );
    let omitted = only_new["notProposed"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["extractor"] == "prisma-schema")
        .unwrap();
    assert!(omitted["reason"].as_str().unwrap().contains("which explore doesn't propose yet"));

    fs::write(
        root.join("db/schema.prisma"),
        "datasource db {\n  provider = \"postgresql\"\n}\nmodel User {\n  id Int @id\n}\n",
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Classic schema"]);
    let mixed = list();
    let candidate = mixed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["extractor"] == "prisma-schema")
        .unwrap();
    assert_eq!(candidate["definition"]["inputs"]["schema"], "db/schema.prisma");
    assert_eq!(candidate["basis"]["examples"], json!(["db/schema.prisma"]));
    assert_eq!(candidate["basis"]["count"], 1);
}

#[test]
fn explore_proposes_an_mcp_server_its_configuration_starts_and_lists_its_surface_when_trusted() {
    // A Node package that depends on the MCP SDK, and VS Code's configuration starting its committed server: the
    // fixture server mcp-server's own tests start.
    let repo = repository(None);
    let root = repo.path();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../extractors/mcp-server/tests/fixtures/notes/after");
    fs::write(
        root.join("package.json"),
        r#"{"name": "notes", "dependencies": {"@modelcontextprotocol/sdk": "^1.20.0"}}"#,
    )
    .unwrap();
    fs::copy(fixture.join("server.mjs"), root.join("server.mjs")).unwrap();
    fs::create_dir_all(root.join(".vscode")).unwrap();
    fs::copy(fixture.join(".vscode/mcp.json"), root.join(".vscode/mcp.json")).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let proposed: Vec<&Value> = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["extractor"] == "mcp-server")
        .collect();
    assert_eq!(proposed.len(), 1, "{listed:#}");
    let definition = &proposed[0]["definition"];
    assert_eq!(proposed[0]["requiresTrust"], true);
    assert_eq!(
        definition["inputs"],
        json!({"configuration": {"file": ".vscode/mcp.json", "server": "notes"}})
    );
    assert_eq!(definition["comparator"], "api-compatibility");
    assert_eq!(definition["tokens"], json!({"estimator": "1"}));

    // Untrusted, the trial doesn't start the server; trusted, it lists its tools.
    let trial = |trust: bool| {
        crate::support::runner(root.to_path_buf(), trust)
            .with_executable(env!("CARGO_BIN_EXE_projections"))
            .with_trials(vec![definition.clone()])
            .unwrap()
            .show("mcp-server", "HEAD", None)
    };
    let refused = format!("{:#}", trial(false).unwrap_err());
    assert!(refused.contains("--trust"), "{refused}");
    if !Command::new("node")
        .arg("--version")
        .output()
        .is_ok_and(|output| output.status.success())
    {
        eprintln!("skipping the MCP server's trusted run: node is not on PATH");
        return;
    }
    let shown = trial(true).unwrap();
    let tools: Vec<&str> = shown["extraction"]["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "tool")
        .map(|entity| entity["label"].as_str().unwrap())
        .collect();
    assert_eq!(tools, ["create_note", "delete_note", "get_note", "search_notes"]);
}

#[test]
fn explore_proposes_each_independent_prisma_schema_on_its_own() {
    // A monorepo's schema and an example app's, each with its own datasource: read together, they're one schema with
    // two datasources, which Prisma refuses.
    let repo = repository(Some("package.json"));
    let root = repo.path();
    let datasource = "datasource db {\n  provider = \"postgresql\"\n  url = env(\"DATABASE_URL\")\n}\n";
    for (path, model) in [("packages/prisma", "Booking"), ("apps/example/prisma", "Note")] {
        fs::create_dir_all(root.join(path)).unwrap();
        fs::write(
            root.join(path).join("schema.prisma"),
            format!("{datasource}\nmodel {model} {{\n  id Int @id\n}}\n"),
        )
        .unwrap();
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let prisma: Vec<&Value> = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["extractor"] == "prisma-schema")
        .collect();
    let read: Vec<(&str, &str)> = prisma
        .iter()
        .map(|item| {
            (
                item["id"].as_str().unwrap(),
                item["definition"]["inputs"]["schema"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        read,
        [
            ("prisma-schema-example-prisma", "apps/example/prisma/schema.prisma"),
            ("prisma-schema-packages-prisma", "packages/prisma/schema.prisma")
        ]
    );
    // Each trial reads its own schema, and only it.
    let runner = crate::support::runner(root.to_path_buf(), false)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .with_trials(prisma.iter().map(|item| item["definition"].clone()).collect())
        .unwrap();
    for (id, model) in [
        ("prisma-schema-example-prisma", "Note"),
        ("prisma-schema-packages-prisma", "Booking"),
    ] {
        let shown = runner.show(id, "HEAD", None).unwrap();
        let tables: Vec<&str> = shown["extraction"]["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|entity| entity["kind"] == "table")
            .map(|entity| entity["label"].as_str().unwrap())
            .collect();
        assert_eq!(tables, [model], "{id}");
    }
}

#[test]
fn explore_proposes_jpa_schema_only_where_sources_declare_entities() {
    let repo = repository(None);
    let root = repo.path();
    let write = |file: &str, text: &str| {
        fs::create_dir_all(root.join(file).parent().unwrap()).unwrap();
        fs::write(root.join(file), text).unwrap();
    };
    write("src/main/java/shop/Service.java", "package shop;\nclass Service {}\n");
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let ids = |root: &Path| -> Vec<String> {
        let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
        listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_owned())
            .collect()
    };
    // Java sources alone aren't a mapping.
    assert!(!ids(root).contains(&"jpa-schema".to_owned()));

    write(
        "src/main/java/shop/Order.java",
        "package shop;\nimport jakarta.persistence.*;\n@Entity @Table(name = \"orders\") class Order { @Id Long id; String customerName; }\n",
    );
    write("build.gradle", "plugins { id 'org.springframework.boot' version '3.4.0' }\n");
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Map orders"]);
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let jpa = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "jpa-schema")
        .unwrap()
        .clone();
    assert_eq!(jpa["basis"]["count"], 1, "{jpa}");
    assert_eq!(jpa["basis"]["examples"], json!(["src/main/java/shop/Order.java"]));
    assert_eq!(jpa["requiresTrust"], false);
    assert_eq!(jpa["definition"]["inputs"], json!({"naming": "spring-boot"}));
    // It runs its program with the machine's Java, untrusted.
    assert!(
        crate::support::java_programs(),
        "jpa-schema's program can't be built: it needs a JDK 17 or newer"
    );
    let runner = crate::support::runner(root.to_path_buf(), false)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .with_trials(vec![jpa["definition"].clone()])
        .unwrap();
    let shown = runner.show("jpa-schema", "HEAD", None).unwrap();
    let mut labels: Vec<&str> = shown["extraction"]["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "column")
        .map(|entity| entity["label"].as_str().unwrap())
        .collect();
    labels.sort();
    assert_eq!(labels, ["customer_name", "id"]);
}

#[test]
fn explore_proposes_the_rails_schema_of_an_application_that_keeps_structure_sql() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("db")).unwrap();
    fs::write(
        root.join("db/structure.sql"),
        "CREATE TABLE public.users (id bigint NOT NULL);\nALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);\n",
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let schema = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "rails-schema")
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(schema["basis"]["examples"], json!(["db/structure.sql"]));
    let runner = crate::support::runner(root.to_path_buf(), false)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .with_trials(vec![schema["definition"].clone()])
        .unwrap();
    let shown = runner.show("rails-schema", "HEAD", None).unwrap();
    let ids: Vec<&str> = shown["extraction"]["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| entity["id"].as_str().unwrap())
        .collect();
    assert!(
        ids.contains(&"table:/users") && ids.contains(&"column:table%3A%2Fusers/id"),
        "{ids:?}"
    );
}

#[test]
fn a_go_public_api_proposal_grants_home_so_go_finds_its_module_cache() {
    let repo = repository(None);
    let root = repo.path();
    fs::write(root.join("go.mod"), "module example.com/m\n\ngo 1.24\n").unwrap();
    fs::write(root.join("m.go"), "package m\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let go = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "go-public-api")
        .unwrap();
    let grants = json!(["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "GOPATH", "GOCACHE", "GOMODCACHE"]);
    assert_eq!(go["definition"]["execution"]["environment"], grants);
    // Type-checking with a cold build cache outlasts the static 30 s: the extractor's own default gives it longer, and
    // explore shows it without writing it into the definition.
    assert!(go["definition"]["execution"]["timeoutMs"].is_null(), "{go}");
    assert_eq!(go["timeoutMs"], 600000);
    succeed(cli(root, &["adopt", "go-public-api", "--bookmarks", "0"]));
    let written: Value =
        serde_json::from_str(&fs::read_to_string(root.join(".github/projections/go-public-api/projection.json")).unwrap()).unwrap();
    assert_eq!(written["execution"]["environment"], grants);
    assert!(written["execution"]["timeoutMs"].is_null(), "{written}");

    // Initializing an existing definition with it keeps the definition's own execution settings.
    fs::write(
        root.join(".github/projections/mine.json"),
        serde_json::to_vec(&json!({"id": "mine", "renderer": "api", "extractor": "go-public-api",
            "execution": {"timeoutMs": 300000, "environment": ["GOMODCACHE", "HOME"]}}))
        .unwrap(),
    )
    .unwrap();
    succeed(cli(root, &["init", "mine", "--extractor", "go-public-api"]));
    let mine: Value = serde_json::from_str(&fs::read_to_string(root.join(".github/projections/mine.json")).unwrap()).unwrap();
    assert_eq!(mine["execution"]["timeoutMs"], 300000, "{mine}");
    assert_eq!(
        mine["execution"]["environment"],
        json!(["GOMODCACHE", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "GOPATH", "GOCACHE"]),
        "{mine}"
    );
}

#[test]
fn explore_proposes_go_public_api_for_a_module_below_the_root() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("samples/golang-api")).unwrap();
    fs::write(root.join("samples/golang-api/go.mod"), "module example.com/api\n\ngo 1.24\n").unwrap();
    fs::write(root.join("samples/golang-api/api.go"), "package api\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let go = |root: &Path| -> Vec<Value> {
        let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
        listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["extractor"] == "go-public-api")
            .cloned()
            .collect()
    };
    let found = go(root);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["id"], "go-public-api-golang-api");
    assert_eq!(found[0]["definition"]["inputs"], json!({"module": "samples/golang-api"}));
    assert!(found[0]["adopted"].is_null());
    succeed(cli(root, &["adopt", "go-public-api-golang-api", "--bookmarks", "0"]));
    let written: Value =
        serde_json::from_str(&fs::read_to_string(root.join(".github/projections/go-public-api-golang-api/projection.json")).unwrap())
            .unwrap();
    assert_eq!(written["inputs"]["module"], "samples/golang-api");
    assert_eq!(go(root)[0]["adopted"], "go-public-api-golang-api");
}

#[test]
fn explore_proposes_a_tagged_go_module_below_a_root_program_before_it() {
    let repo = repository(None);
    let root = repo.path();
    for (path, text) in [
        ("go.mod", "module example.com/server\n\ngo 1.24\n"),
        ("main.go", "package main\n\nfunc main() {}\n"),
        ("api/types.go", "package api\n"),
        ("sdk/go.mod", "module example.com/server/sdk\n\ngo 1.24\n"),
        ("sdk/sdk.go", "package sdk\n"),
        ("tools/go.mod", "module example.com/server/tools\n\ngo 1.24\n"),
    ] {
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        fs::write(root.join(path), text).unwrap();
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let go = |root: &Path| -> Vec<String> {
        let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
        listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["extractor"] == "go-public-api")
            .map(|item| item["id"].as_str().unwrap().to_owned())
            .collect()
    };
    // Nothing requires the modules below the root, and they have no tags.
    assert_eq!(go(root), ["go-public-api"]);
    git(root, &["tag", "sdk/v0.4.0"]);
    assert_eq!(go(root), ["go-public-api-sdk", "go-public-api"]);
}

/// Whether Node and the built TypeScript helper are here, which `typescript-public-api` runs.
fn typescript_helper() -> bool {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../extractors/typescript-support/dist/extractor.mjs")
        .is_file()
        && Command::new("node")
            .arg("--version")
            .output()
            .is_ok_and(|output| output.status.success())
}

/// Code a package's API imports from its own committed test fixtures is listed by Git, so it needs nothing generated;
/// and a root script that writes something else isn't proposed as a generated file's prepare step.
#[test]
fn explore_reads_committed_fixtures_as_listed_and_proposes_only_a_plausible_generator() {
    let repo = repository(None);
    let root = repo.path();
    let write = |path: &str, text: &str| {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    write(
        "package.json",
        r#"{"private": true, "workspaces": ["packages/*"], "scripts": {"i-gen-env": "infisical secrets generate-example-env --tags=app > .env.app.example"}}"#,
    );
    write(".gitignore", "node_modules/\npackages/db/generated/\n");
    write(
        "packages/testing/package.json",
        r#"{"name": "@acme/testing", "exports": {".": "./src/index.ts"}}"#,
    );
    write("packages/testing/tsconfig.json", "{}");
    write("packages/testing/src/index.ts", "export * from './lib/scenario/test';\n");
    write(
        "packages/testing/src/lib/scenario/test.ts",
        "export { booking } from '../fixtures/fixtures';\n",
    );
    write("packages/testing/src/lib/fixtures/fixtures.ts", "export const booking = 1;\n");
    write(
        "packages/db/package.json",
        r#"{"name": "@acme/db", "exports": {".": "./index.ts"}}"#,
    );
    write("packages/db/tsconfig.json", "{}");
    write("packages/db/index.ts", "export type { User } from './generated/types';\n");
    write("packages/db/generated/types.ts", "export type User = { id: string };\n");
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Packages"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let candidates = listed["candidates"].as_array().unwrap_or_else(|| panic!("{listed}"));
    let needs: Vec<&str> = candidates
        .iter()
        .flat_map(|candidate| candidate["needs"].as_array().into_iter().flatten())
        .filter_map(|need| need["message"].as_str())
        .collect();
    assert!(!needs.iter().any(|need| need.contains("fixtures")), "{needs:#?}");
    let db = needs
        .iter()
        .find(|need| need.contains("packages/db/generated/types"))
        .unwrap_or_else(|| panic!("{needs:#?}"));
    assert!(
        db.contains("generated only in this working tree") && !db.contains("i-gen-env"),
        "{db}"
    );
}

/// A package whose public API imports gitignored generated code (a Prisma client) keeps its own proposal with what it
/// needs generated, so the grouped proposal of the others extracts at a commit, where the generated code isn't.
#[test]
fn a_grouped_typescript_proposal_leaves_out_a_package_that_imports_generated_code() {
    if !typescript_helper() {
        eprintln!("skipped: typescript-public-api needs Node.js and the built TypeScript helper (npm run build)");
        return;
    }
    let repo = repository(None);
    let root = repo.path();
    let write = |path: &str, text: &str| {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    write("package.json", r#"{"private": true, "workspaces": ["packages/*"]}"#);
    write(".gitignore", "node_modules/\npackages/db/generated/\n");
    for (name, source) in [
        (
            "auth",
            "export function signIn(user: string): boolean {\n  return user.length > 0;\n}\n",
        ),
        ("ui", "export function button(label: string): string {\n  return label;\n}\n"),
    ] {
        write(
            &format!("packages/{name}/package.json"),
            &format!(r#"{{"name": "@acme/{name}", "exports": {{".": "./src/index.ts"}}}}"#),
        );
        write(&format!("packages/{name}/tsconfig.json"), "{}");
        write(&format!("packages/{name}/src/index.ts"), source);
    }
    write(
        "packages/db/package.json",
        r#"{"name": "@acme/db", "exports": {".": "./index.ts"}, "scripts": {"generate": "prisma generate"}}"#,
    );
    write("packages/db/tsconfig.json", "{}");
    write("packages/db/index.ts", "export type { User } from './generated/types';\n");
    // Generated in the working tree, as `prisma generate` writes it, and ignored.
    write("packages/db/generated/types.ts", "export type User = { id: string };\n");
    // The repository's own TypeScript, installed.
    fs::create_dir_all(root.join("node_modules")).unwrap();
    let typescript = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../node_modules/typescript");
    let copied = Command::new("cp")
        .arg("-R")
        .arg(&typescript)
        .arg(root.join("node_modules/typescript"))
        .status();
    assert!(copied.is_ok_and(|status| status.success()));
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Packages"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let candidates = listed["candidates"].as_array().unwrap_or_else(|| panic!("{listed}"));
    let group = candidates
        .iter()
        .find(|candidate| candidate["id"] == "typescript-public-api")
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(
        group["definition"]["inputs"],
        json!({"tsconfigs": ["packages/auth/tsconfig.json", "packages/ui/tsconfig.json"]})
    );
    assert_eq!(group["needs"], json!([]));
    let db = candidates
        .iter()
        .find(|candidate| candidate["id"] == "typescript-public-api-db")
        .unwrap_or_else(|| panic!("{listed}"));
    let message = db["needs"][0]["message"].as_str().unwrap_or_default();
    assert!(
        message.contains("which Git doesn't list, generated only in this working tree") && message.contains("its generate script"),
        "{db}"
    );

    // The two packages extract at the commit, where the generated code isn't.
    succeed(cli(root, &["adopt", "typescript-public-api", "--bookmarks", "0"]));
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Adopt the packages' API"]);
    let shown: Value = serde_json::from_str(&succeed(cli(
        root,
        &["show", "HEAD", "-p", "typescript-public-api", "--trust", "--json"],
    )))
    .unwrap();
    let labels: Vec<&str> = shown["extraction"]["entities"]
        .as_array()
        .or_else(|| shown["entities"].as_array())
        .unwrap_or_else(|| panic!("{shown}"))
        .iter()
        .filter_map(|entity| entity["label"].as_str())
        .collect();
    assert!(labels.contains(&"signIn") && labels.contains(&"button"), "{labels:?}");
}

#[test]
fn a_root_go_module_proposal_cites_only_the_root_go_mod() {
    let repo = repository(None);
    let root = repo.path();
    for (path, text) in [
        ("go.mod", "module example.com/cli\n\ngo 1.24\n"),
        ("main.go", "package main\n\nfunc main() {}\n"),
        ("client/client.go", "package client\n"),
        ("script/mock/go.mod", "module example.com/cli/script/mock\n\ngo 1.24\n"),
        ("tools/lint/go.mod", "module example.com/cli/tools/lint\n\ngo 1.24\n"),
    ] {
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        fs::write(root.join(path), text).unwrap();
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    // Nothing requires the modules below the root and they have no tags: one proposal each, for the root module, which
    // reads the root go.mod alone.
    for extractor in ["go-public-api", "go-dependencies"] {
        let found: Vec<&Value> = listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["extractor"] == extractor)
            .collect();
        assert_eq!(found.len(), 1, "{extractor}: {found:?}");
        assert_eq!(found[0]["basis"]["count"], 1, "{extractor}: {}", found[0]["basis"]);
        assert_eq!(found[0]["basis"]["examples"], json!(["go.mod"]), "{extractor}");
    }
}

#[test]
fn a_candidate_with_a_long_path_gets_a_short_id_and_fails_nothing_else() {
    let repo = repository(None);
    let root = repo.path();
    let deep = "src/installer/managed/Microsoft.NET.HostModel/templates/application-host/apphost-native/App.csproj";
    for project in ["a/App.csproj", "b/App.csproj", deep] {
        fs::create_dir_all(root.join(project).parent().unwrap()).unwrap();
        fs::write(root.join(project), "<Project Sdk=\"Microsoft.NET.Sdk\" />\n").unwrap();
    }
    fs::create_dir_all(root.join("db")).unwrap();
    fs::write(root.join("db/schema.prisma"), "model User {\n  id Int @id\n}\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(root.join("db/schema.prisma"), "model User {\n  id Int @id\n  name String\n}\n").unwrap();
    git(root, &["commit", "--quiet", "-am", "Name users"]);
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let ids: Vec<&str> = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|item| item["id"].as_str())
        .collect();
    let long = *ids
        .iter()
        .find(|id| id.starts_with("dotnet-public-api-src-installer"))
        .unwrap_or_else(|| panic!("{ids:?}"));
    assert!(long.len() <= 100, "{long}");
    // Trying another candidate sweeps with every candidate as a trial, the shortened one included.
    succeed(cli(root, &["adopt", "prisma-schema", "--dry-run", "--last", "1"]));
    succeed(cli(root, &["adopt", long, "--dry-run", "--bookmarks", "0"]));
}

#[test]
fn explore_proposes_one_workflow_projection_per_workflow_and_skips_vendored_trees() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    for name in ["ci.yml", "release.yaml"] {
        fs::write(
            root.join(".github/workflows").join(name),
            "on: push\njobs:\n  build:\n    runs-on: x\n",
        )
        .unwrap();
    }
    fs::create_dir_all(root.join(".repos/upstream")).unwrap();
    fs::write(root.join(".repos/upstream/tsconfig.json"), "{}").unwrap();
    fs::write(root.join(".gitattributes"), ".repos/** linguist-vendored\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let candidates = listed["candidates"].as_array().unwrap();
    let ids: Vec<&str> = candidates.iter().map(|item| item["id"].as_str().unwrap()).collect();
    assert!(!ids.contains(&"github-actions-jobs"), "{ids:?}");
    // Vendored code proposes nothing.
    assert!(!ids.contains(&"typescript-public-api"), "{ids:?}");
    let release = candidates.iter().find(|item| item["id"] == "github-actions-jobs-release").unwrap();
    assert_eq!(release["extractor"], "github-actions-jobs");
    assert_eq!(release["definition"]["inputs"]["workflowPath"], ".github/workflows/release.yaml");
    assert_eq!(release["title"], "GitHub Actions jobs: release.yaml");

    // The trial runs with its input, and adopting it writes the input.
    succeed(cli(root, &["adopt", "github-actions-jobs-ci", "--bookmarks", "0"]));
    let written: Value =
        serde_json::from_str(&fs::read_to_string(root.join(".github/projections/github-actions-jobs-ci/projection.json")).unwrap())
            .unwrap();
    assert_eq!(written["inputs"]["workflowPath"], ".github/workflows/ci.yml");
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let adopted = |id: &str| {
        listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == id)
            .unwrap()["adopted"]
            .clone()
    };
    assert_eq!(adopted("github-actions-jobs-ci"), "github-actions-jobs-ci");
    assert!(adopted("github-actions-jobs-release").is_null());
}

#[test]
fn a_sweep_tries_the_most_touched_of_an_extractors_candidates_and_lists_the_rest() {
    let repo = repository(None);
    let root = repo.path();
    let workflow = |name: &str, job: &str| {
        fs::write(
            root.join(".github/workflows").join(format!("{name}.yml")),
            format!("on: push\njobs:\n  {job}:\n    runs-on: x\n"),
        )
        .unwrap();
    };
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    for number in 1..=7 {
        workflow(&format!("w{number}"), "build");
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    merge(root, "one", 1, "Test w6 and w7", || {
        workflow("w6", "test");
        workflow("w7", "test");
    });
    merge(root, "two", 2, "Lint w5 and w7", || {
        workflow("w5", "lint");
        workflow("w7", "lint");
    });

    // Of seven, the five whose files the changes touched most, ties in explore's order; the rest are listed.
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json"]))).unwrap();
    let workflows = |swept: &Value| -> Vec<String> {
        swept["projections"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["projection"].as_str().unwrap().starts_with("github-actions-jobs-"))
            .map(|row| row["projection"].as_str().unwrap().to_owned())
            .collect()
    };
    let mut tried = workflows(&swept);
    tried.sort();
    assert_eq!(
        tried,
        ["w1", "w2", "w5", "w6", "w7"].map(|name| format!("github-actions-jobs-{name}"))
    );
    assert_eq!(
        swept["notSwept"],
        json!([
            {"projection": "github-actions-jobs-w3", "extractor": "github-actions-jobs", "touched": 0},
            {"projection": "github-actions-jobs-w4", "extractor": "github-actions-jobs", "touched": 0},
        ])
    );
    let row = |id: &str| {
        swept["projections"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["projection"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(row("github-actions-jobs-w7")["touched"], 2);
    assert_eq!(row("github-actions-jobs-w6")["touched"], 1);
    // The stream says which were left out from its start, and each finished candidate's count.
    let lines: Vec<Value> = succeed(cli(root, &["explore", "--sweep", "--json-lines"]))
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines[0]["notSwept"], swept["notSwept"]);
    let streamed = lines
        .iter()
        .find(|line| line["type"] == "projection" && line["projection"] == "github-actions-jobs-w7")
        .unwrap();
    assert_eq!(streamed["touched"], 2, "{streamed}");
    assert!(
        swept["notes"].to_string().contains("not swept: 2 github-actions-jobs"),
        "{}",
        swept["notes"]
    );
    let text = succeed(cli(root, &["explore", "--sweep"]));
    assert!(
        text.contains("Not swept:") && text.contains("github-actions-jobs-w3  0 of 2 changes touched it"),
        "{text}"
    );
    assert!(text.contains("projections explore --sweep --all"), "{text}");

    // --all and -p include them.
    let all: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "--all"]))).unwrap();
    assert_eq!(workflows(&all).len(), 7);
    assert_eq!(all["notSwept"], json!([]));
    let named: Value = serde_json::from_str(&succeed(cli(
        root,
        &["explore", "--sweep", "--json", "-p", "github-actions-jobs-w3"],
    )))
    .unwrap();
    assert_eq!(workflows(&named), ["github-actions-jobs-w3"]);
    assert_eq!(named["notSwept"], json!([]));
    let listed = succeed(cli(root, &["explore"]));
    assert!(listed.contains("A sweep tries 5 candidates per extractor"), "{listed}");
}

#[test]
fn explore_proposes_generated_subjects_and_contexts_by_their_base_class() {
    let repo = repository(None);
    let root = repo.path();
    // Rails marks the schema dump generated in every new application; it is still the schema rails-schema reads.
    fs::create_dir_all(root.join("db")).unwrap();
    fs::write(
        root.join("db/schema.rb"),
        "ActiveRecord::Schema[7.1].define(version: 1) do\n  create_table \"users\" do |t|\n  end\nend\n",
    )
    .unwrap();
    // A context in a file not named *DbContext.cs.
    fs::create_dir_all(root.join("src/Data")).unwrap();
    fs::write(root.join("src/Data/Data.csproj"), "<Project />\n").unwrap();
    fs::write(
        root.join("src/Data/DatabaseContext.cs"),
        "public class DatabaseContext(DbContextOptions<DatabaseContext> options) : DbContext(options) {}\n",
    )
    .unwrap();
    fs::write(root.join("src/Data/Users.cs"), "public class Users {}\n").unwrap();
    // Vendored code still proposes nothing, generated or not.
    fs::create_dir_all(root.join("engines/upstream/db")).unwrap();
    fs::write(root.join("engines/upstream/db/structure.sql"), "CREATE TABLE t (id int);\n").unwrap();
    fs::write(
        root.join(".gitattributes"),
        "db/schema.rb linguist-generated\nengines/** linguist-vendored linguist-generated\n",
    )
    .unwrap();
    // A scaffolding template's Xcode project proposes nothing: its name is an unrendered placeholder.
    let template = root.join("templates/plugin/ios-xcode/tauri-plugin-{{ plugin_name }}.xcodeproj");
    fs::create_dir_all(&template).unwrap();
    fs::write(template.join("project.pbxproj"), "// !$*UTF8*$!\n{\n}\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let candidates = listed["candidates"].as_array().unwrap();
    let by = |extractor: &str| candidates.iter().find(|item| item["extractor"] == extractor);
    assert!(by("xcode-modules").is_none(), "{candidates:?}");
    let schema = by("rails-schema").unwrap_or_else(|| panic!("{candidates:?}"));
    assert_eq!(schema["basis"]["examples"], json!(["db/schema.rb"]));
    assert_eq!(schema["basis"]["count"], 1);
    let context = by("efcore-schema").unwrap_or_else(|| panic!("{candidates:?}"));
    // Proposed per project (#416): the context's project is the example.
    assert_eq!(context["basis"]["examples"], json!(["src/Data/Data.csproj"]));
    assert_eq!(context["basis"]["count"], 1);
}

#[test]
fn a_candidate_is_shown_and_compared_before_it_is_adopted() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    let workflow = "on: push\njobs:\n  build:\n    runs-on: x\n";
    fs::write(root.join(".github/workflows/ci.yml"), workflow).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(
        root.join(".github/workflows/ci.yml"),
        format!("{workflow}  test:\n    runs-on: x\n"),
    )
    .unwrap();
    git(root, &["commit", "--quiet", "-am", "Test"]);

    let adopt = "github-actions-jobs-ci isn't adopted here; this uses the built-in definition that projections explore proposes";
    let compared = succeed(cli(root, &["compare", "HEAD~1..HEAD", "-p", "github-actions-jobs-ci"]));
    assert!(compared.contains(adopt), "{compared}");
    assert!(compared.contains("Added entity"), "{compared}");
    let json: Value = serde_json::from_str(&succeed(cli(
        root,
        &["compare", "HEAD~1..HEAD", "-p", "github-actions-jobs-ci", "--json"],
    )))
    .unwrap();
    assert!(json.to_string().contains(adopt), "{json}");
    let shown = succeed(cli(root, &["show", "-p", "github-actions-jobs-ci"]));
    assert!(shown.contains(adopt), "{shown}");
    // Nothing was written, and an ID that is neither defined nor proposed still fails.
    assert!(!root.join(".github/projections").exists());
    let output = cli(root, &["compare", "HEAD~1..HEAD", "-p", "github-actions-jobs-release"]);
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("not defined"));

    // A revision that defines it uses its own definition, without the note, even once the working tree no longer does,
    // and so does a bare clone, which proposes nothing.
    succeed(cli(root, &["adopt", "github-actions-jobs-ci", "--bookmarks", "0"]));
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Adopt"]);
    git(root, &["rm", "--quiet", "-r", ".github/projections"]);
    git(root, &["commit", "--quiet", "-m", "Drop"]);
    let shown = succeed(cli(root, &["show", "HEAD~1", "-p", "github-actions-jobs-ci"]));
    assert!(!shown.contains(adopt), "{shown}");
    let compared = succeed(cli(
        root,
        &["compare", "HEAD~2..HEAD~1", "-p", "github-actions-jobs-ci", "--definition", "head"],
    ));
    assert!(!compared.contains(adopt), "{compared}");
    let clones = tempfile::tempdir().unwrap();
    git(
        clones.path(),
        &["clone", "--quiet", "--bare", &root.display().to_string(), "bare.git"],
    );
    let bare = clones.path().join("bare.git");
    let output = cli(&bare, &["show", "HEAD~1", "-p", "github-actions-jobs-ci", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!stderr.contains("work tree") && !stderr.contains(adopt), "{stderr}");
}

#[test]
fn an_invalid_definition_file_named_with_p_is_an_error_and_never_falls_back_to_a_candidate() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    let workflow = "on: push\njobs:\n  build:\n    runs-on: x\n";
    fs::write(root.join(".github/workflows/ci.yml"), workflow).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(
        root.join(".github/workflows/ci.yml"),
        format!("{workflow}  test:\n    runs-on: x\n"),
    )
    .unwrap();
    git(root, &["commit", "--quiet", "-am", "Test"]);
    // The working tree, not yet committed, defines the candidate's ID with a definition that fails validation: explore
    // proposes the same ID, which the commands must never fall back to.
    let id = "github-actions-jobs-ci";
    let file = format!(".github/projections/{id}.json");
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    let definition = json!({"id": id, "title": "CI jobs", "extractor": "github-actions-jobs", "renderer": "dag",
        "inputs": {"workflowPath": ".github/workflows/ci.yml"}, "comparator": "ci"});
    fs::write(root.join(&file), format!("{definition:#}\n")).unwrap();

    for command in [
        &["compare", "HEAD~1..HEAD", "-p", id][..],
        &["show", "HEAD~1", "-p", id],
        &["show", "-p", id],
        &["enforce", "-p", id],
    ] {
        let output = cli(root, &[command, &["--json"]].concat());
        assert!(!output.status.success(), "{command:?} succeeded");
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        // Only the error: nothing was extracted.
        let document: Value = serde_json::from_str(&stdout).unwrap_or_else(|error| panic!("{command:?}: {error}: {stdout}"));
        assert_eq!(document["format"], "projections.error", "{command:?}: {document}");
        let error = &document["error"];
        assert_eq!(error["code"], "INVALID_DEFINITION", "{command:?}: {error}");
        let diagnostic = &error["diagnostics"][0];
        assert_eq!(diagnostic["path"], file.as_str(), "{command:?}: {error}");
        assert_eq!(diagnostic["pointer"], "/comparator", "{command:?}: {error}");
        assert!(
            stderr.contains(&format!("INVALID_DEFINITION /comparator at {file}:")),
            "{command:?}: {stderr}"
        );
        assert!(!stderr.contains("isn't adopted here"), "{command:?}: {stderr}");
    }
}

fn merge(root: &Path, branch: &str, number: u32, title: &str, change: impl FnOnce()) {
    git(root, &["checkout", "--quiet", "-b", branch]);
    change();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", title]);
    git(root, &["checkout", "--quiet", "-"]);
    let subject = format!("Merge pull request #{number} from acme/{branch}");
    git(root, &["merge", "--quiet", "--no-ff", branch, "-m", &subject, "-m", title]);
}

#[test]
fn explore_sweeps_recent_merges_with_each_projection() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let schema = "model User {\n  id Int @id\n}\n";
    fs::write(root.join("prisma/schema.prisma"), schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    merge(root, "posts", 7, "Add posts", || {
        fs::write(
            root.join("prisma/schema.prisma"),
            format!("{schema}model Post {{\n  id Int @id\n}}\n"),
        )
        .unwrap();
    });
    merge(root, "docs", 8, "Write docs", || {
        fs::write(root.join("README.md"), "# Docs\n").unwrap();
    });

    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "prisma-schema"]))).unwrap();
    assert_eq!(swept["format"], "projections.sweep");
    let changes = swept["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 2, "{changes:?}");
    assert_eq!(changes[0]["number"], 8);
    assert_eq!(changes[0]["title"], "Write docs");
    assert_eq!(changes[1]["kind"], "merge");
    let cell = |number: usize| {
        swept["cells"]
            .as_array()
            .unwrap()
            .iter()
            .find(|cell| cell["after"] == changes[number]["after"])
            .unwrap()
            .clone()
    };
    assert_eq!(cell(0)["status"], "unchanged");
    assert_eq!(cell(1)["status"], "changed");
    assert_eq!(cell(1)["counts"]["entities"]["added"].as_u64().map(|count| count > 0), Some(true));
    // The new table, its column and its primary key, and the key constraining the column; the two `contains`
    // relationships placing the column and the key in the table are counted with them, never on their own.
    assert_eq!(
        cell(1)["counts"],
        json!({"entities": {"added": 3}, "relationships": {"added": 1}}),
        "{}",
        cell(1)
    );
    assert_eq!(cell(1)["changes"], 4, "{}", cell(1));
    assert!(cell(1)["steps"].as_u64().unwrap() >= 1);
    let text = succeed(cli(root, &["explore", "--sweep", "-p", "prisma-schema"]));
    // #8 only touched the README: outside its relevance hints, it checks them rather than counting toward its signal.
    assert!(
        text.contains("prisma-schema: changed in 1 of 1 (sampled 1 of 1 touching, 1 outside its relevance hints): #7 ("),
        "{text}"
    );

    // A projection that runs repository code is skipped without --trust; the others still sweep.
    succeed(cli(root, &["init", "tool", "--language", "node"]));
    let swept: Value = serde_json::from_str(&succeed(cli(
        root,
        &["explore", "--sweep", "--json", "--last", "1", "-p", "tool", "-p", "prisma-schema"],
    )))
    .unwrap();
    let rows = swept["projections"].as_array().unwrap();
    let tool = rows.iter().find(|row| row["projection"] == "tool").unwrap();
    assert_eq!(tool["status"], "trust");
    assert!(
        swept["cells"]
            .as_array()
            .unwrap()
            .iter()
            .all(|cell| cell["projection"] == "prisma-schema")
    );
    assert_eq!(swept["changes"].as_array().unwrap().len(), 1);

    // Without merge commits, the latest commits are the changes.
    let linear = repository(None);
    let root = linear.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    fs::write(root.join("prisma/schema.prisma"), schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(root.join("prisma/schema.prisma"), format!("{schema}enum Role {{\n  ADMIN\n}}\n")).unwrap();
    git(root, &["commit", "--quiet", "-am", "Add roles (#3)"]);
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "prisma-schema"]))).unwrap();
    let changes = swept["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1, "the root commit has nothing before it: {changes:?}");
    assert_eq!(changes[0]["kind"], "commit");
    assert_eq!(changes[0]["number"], 3);
    assert_eq!(swept["cells"][0]["status"], "changed");
}

#[test]
fn explore_sweep_counts_only_the_changes_its_projections_sampled_not_those_of_one_it_skipped() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let schema = "model User {\n  id Int @id\n}\n";
    fs::write(root.join("prisma/schema.prisma"), schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(
        root.join("prisma/schema.prisma"),
        format!("{schema}model Post {{\n  id Int @id\n}}\n"),
    )
    .unwrap();
    git(root, &["commit", "--quiet", "-am", "Add posts (#7)"]);
    for (file, title) in [("README.md", "Write docs (#8)"), ("GUIDE.md", "Write a guide (#9)")] {
        fs::write(root.join(file), "# Docs\n").unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", title]);
    }
    fs::write(root.join("versions.txt"), "b 2.1.0\n").unwrap();
    git(root, &["add", "-A"]);
    let renovate = "--author=renovate[bot] <29139614+renovate[bot]@users.noreply.github.com>";
    git(root, &["commit", "--quiet", "-m", "Bump b to 2.1.0 (#10)", renovate]);
    // A projection that may read any file samples every change, but without --trust it is skipped.
    succeed(cli(root, &["init", "tool", "--language", "node"]));

    let swept: Value = serde_json::from_str(&succeed(cli(
        root,
        &["explore", "--sweep", "--json", "-p", "tool", "-p", "prisma-schema"],
    )))
    .unwrap();
    let rows = swept["projections"].as_array().unwrap();
    let tool = rows.iter().find(|row| row["projection"] == "tool").unwrap();
    assert_eq!(tool["status"], "trust", "{tool}");
    assert!(tool.get("sampled").is_none() && tool.get("touching").is_none(), "{tool}");
    // prisma-schema sampled #7, which touched its schema, and one of the people's changes outside its hints: those are
    // the changes swept, every one with its cell, and none of them a bot's.
    let changes: std::collections::BTreeSet<&str> = swept["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| change["after"].as_str().unwrap())
        .collect();
    let cells: std::collections::BTreeSet<&str> = swept["cells"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cell| cell["after"].as_str().unwrap())
        .collect();
    assert_eq!(changes.len(), 2, "{swept}");
    assert_eq!(changes, cells, "{swept}");
    assert_eq!(swept["botChanges"], 0, "{swept}");
    let text = succeed(cli(
        root,
        &["explore", "--sweep", "--last", "4", "-p", "tool", "-p", "prisma-schema"],
    ));
    assert!(text.contains("Swept 2 recent changes:\n"), "{text}");
    assert!(!text.contains("bot updates"), "{text}");

    // A sweep that ran no projection records no range, so adopt still reads the one before it.
    succeed(cli(root, &["explore", "--sweep", "--json", "--last", "1", "-p", "tool"]));
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "prisma-schema", "--dry-run", "--json"]))).unwrap();
    let notes = adopted["notes"].to_string();
    assert!(
        notes.contains("Bookmarks are from the 2 changes the latest sweep swept (--last 4)"),
        "{notes}"
    );
}

/// Two merges into a prisma schema's repository: #7 changes the schema, #8 only the docs.
fn swept_repository() -> tempfile::TempDir {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let schema = "model User {\n  id Int @id\n}\n";
    fs::write(root.join("prisma/schema.prisma"), schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    merge(root, "posts", 7, "Add posts", || {
        fs::write(
            root.join("prisma/schema.prisma"),
            format!("{schema}model Post {{\n  id Int @id\n}}\n"),
        )
        .unwrap();
    });
    merge(root, "docs", 8, "Write docs", || {
        fs::write(root.join("README.md"), "# Docs\n").unwrap();
    });
    repo
}

#[test]
fn a_json_sweep_reports_progress_and_adopt_bookmarks_across_its_range() {
    let repo = swept_repository();
    let root = repo.path();
    let output = cli(root, &["explore", "--sweep", "--json", "-p", "prisma-schema"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    succeed(output);
    assert!(stderr.contains("Swept 1 of 2 changes\nSwept 2 of 2 changes\n"), "{stderr}");

    // Adopt looks for bookmarks across the latest sweep's range: here only #8, which touched none of the schema's
    // relevance hints. The sweep checked them on it, and adopt reads that result too, in case it changed the schema.
    succeed(cli(root, &["explore", "--sweep", "--json", "--last", "1", "-p", "prisma-schema"]));
    let output = cli(root, &["adopt", "prisma-schema", "--dry-run", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    let notes = adopted["notes"].to_string();
    assert!(
        notes.contains("Bookmarks are from the 1 change the latest sweep swept (--last 1)"),
        "{notes}"
    );
    assert!(
        notes.contains(
            "prisma-schema showed no change in the 1 change of the last 1 change sampled outside its relevance hints, so nothing was bookmarked"
        ),
        "{notes}"
    );
    assert!(
        notes.contains("results for prisma-schema on the 1 change, extracting nothing again"),
        "{notes}"
    );
    assert!(!stderr.contains("Swept "), "{stderr}");
    // A wider range: the second sweep kept its result for #8 beside the first's for #7, so adopt sweeps nothing.
    let output = cli(root, &["adopt", "prisma-schema", "--dry-run", "--json", "--last", "2"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    assert!(!stderr.contains("Swept "), "{stderr}");
    let reused = "Reused the latest `explore --sweep` results for prisma-schema on all 2 changes, extracting nothing again";
    assert_eq!(adopted["notes"], json!([reused]), "{adopted}");
    assert!(adopted["bookmarked"].to_string().contains("prisma-schema-pr-7"), "{adopted}");
}

/// Adopting projections from two sweeps, a later one of only some of them over the same window: the note says the
/// others' bookmarks come from their samples of that window, not from the few changes the later sweep swept.
#[test]
fn adopt_across_two_sweeps_says_where_each_projections_bookmarks_come_from() {
    let repo = swept_repository();
    let root = repo.path();
    fs::write(
        root.join("package.json"),
        r#"{"name":"shop","version":"1.0.0","dependencies":{"left-pad":"1.0.0"}}"#,
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Add a manifest"]);
    merge(root, "odd", 9, "Add is-odd", || {
        fs::write(
            root.join("package.json"),
            r#"{"name":"shop","version":"1.0.0","dependencies":{"left-pad":"1.0.0","is-odd":"3.0.1"}}"#,
        )
        .unwrap();
    });
    succeed(cli(root, &["explore", "--sweep", "--json", "--since", "1d"]));
    succeed(cli(
        root,
        &[
            "explore",
            "--sweep",
            "--json",
            "--since",
            "1d",
            "--last",
            "1",
            "-p",
            "prisma-schema",
        ],
    ));
    let adopted: Value = serde_json::from_str(&succeed(cli(
        root,
        &["adopt", "prisma-schema", "workspace-dependencies", "--dry-run", "--json"],
    )))
    .unwrap();
    let notes = adopted["notes"].to_string();
    assert!(!notes.contains("the latest sweep swept"), "{notes}");
    assert!(
        notes.contains("changes since 20")
            && notes.contains(
                "(--since 1d, as the latest sweep of prisma-schema resolved it): prisma-schema on the changes that sweep sampled for it, the other projections on their own samples of the same range; use --last or --since to choose others"
            ),
        "{notes}"
    );
    let bookmarked = adopted["bookmarked"].to_string();
    assert!(bookmarked.contains("workspace-dependencies-pr-9"), "{adopted}");
}

#[test]
fn adopt_reuses_the_latest_sweeps_results_while_they_match() {
    let repo = swept_repository();
    let root = repo.path();
    let cache = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        crate::support::projections()
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PROJECTIONS_CACHE_DIR", cache.path())
            .output()
            .unwrap()
    };
    succeed(run(&["explore", "--sweep", "--json", "-p", "prisma-schema"]));
    let reused = "Reused the latest `explore --sweep` results for prisma-schema on all 2 changes, extracting nothing again";
    let output = run(&["adopt", "prisma-schema", "--dry-run", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    assert!(stderr.contains(&format!("projections: note: {reused}\n")), "{stderr}");
    // Nothing was swept, so no progress is reported: the note says what was reused, once.
    assert!(!stderr.contains("Swept "), "{stderr}");
    assert_eq!(adopted["notes"], json!([reused]), "{adopted}");
    // The reused results bookmark what a sweep would: #7, which changed the schema.
    assert!(adopted["bookmarked"].to_string().contains("prisma-schema-pr-7"), "{adopted}");
    // In text, the note is said once, on stderr.
    let output = run(&["adopt", "prisma-schema", "--dry-run"]);
    assert!(String::from_utf8_lossy(&output.stderr).contains(reused), "{output:?}");
    assert!(!succeed(output).contains(reused));

    // Results another CLI version kept are swept again.
    let kept = fs::read_dir(cache.path().join("sweeps"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.to_string_lossy().ends_with(".results.json"))
        .unwrap();
    let mut results: Value = serde_json::from_slice(&fs::read(&kept).unwrap()).unwrap();
    results["cliVersion"] = json!("0.0.0-older");
    fs::write(&kept, results.to_string()).unwrap();
    let output = run(&["adopt", "prisma-schema", "--dry-run", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    assert!(stderr.contains("Swept 2 of 2 changes"), "{stderr}");
    let notes = adopted["notes"].to_string();
    assert!(notes.contains("ran with projections 0.0.0-older, not "), "{notes}");
    assert!(adopted["bookmarked"].to_string().contains("prisma-schema-pr-7"), "{adopted}");
}

#[test]
fn adopt_counts_failed_changes_as_failures_not_as_no_change() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/lib.rs"), "").unwrap();
    let manifest = "[package]\nname = \"probe\"\nversion = \"0.1.0\"\nedition = \"2021\"\n";
    fs::write(root.join("Cargo.toml"), manifest).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    // Cargo can't read the manifest #7 leaves, so #7 and #8 fail; #9 changes no dependency.
    merge(root, "break", 7, "Break the manifest", || {
        fs::write(root.join("Cargo.toml"), "[package\n").unwrap()
    });
    merge(root, "fix", 8, "Fix the manifest", || {
        fs::write(root.join("Cargo.toml"), manifest).unwrap()
    });
    merge(root, "comment", 9, "Comment the manifest", || {
        fs::write(root.join("Cargo.toml"), format!("# The probe crate\n{manifest}")).unwrap()
    });
    let cargo = std::path::PathBuf::from(std::env::var("CARGO").unwrap());
    let path = std::env::join_paths(
        std::iter::once(cargo.parent().unwrap().to_path_buf()).chain(std::env::split_paths(&std::env::var("PATH").unwrap())),
    )
    .unwrap();
    let cache = tempfile::tempdir().unwrap();
    let output = crate::support::projections()
        .args(["adopt", "cargo-dependencies", "--trust", "--dry-run", "--json"])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("PROJECTIONS_CACHE_DIR", cache.path())
        .env("PATH", path)
        .output()
        .unwrap();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    let notes = adopted["notes"].to_string();
    assert!(notes.contains("cargo-dependencies has no bookmarks: it failed on 2 of "), "{notes}");
    assert!(notes.contains("), and showed no change on the other 1"), "{notes}");
    assert!(!notes.contains("showed no change in"), "{notes}");
}

/// A candidate explore says fails as the working tree stands, because no package there declares its public API, is
/// still swept: an older revision that declared one extracts.
#[test]
fn a_candidate_that_fails_in_the_working_tree_is_still_swept_where_an_older_revision_extracts() {
    if !typescript_helper() {
        eprintln!("skipped: typescript-public-api needs Node.js and the built TypeScript helper (npm run build)");
        return;
    }
    let repo = repository(None);
    let root = repo.path();
    fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
    fs::write(
        root.join("package.json"),
        r#"{"name": "lib", "version": "1.0.0", "exports": {".": "./index.ts"}}"#,
    )
    .unwrap();
    fs::write(root.join("tsconfig.json"), "{}").unwrap();
    fs::write(root.join("index.ts"), "export const x = 1;\n").unwrap();
    fs::create_dir_all(root.join("node_modules")).unwrap();
    let typescript = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../node_modules/typescript");
    let copied = Command::new("cp")
        .arg("-R")
        .arg(&typescript)
        .arg(root.join("node_modules/typescript"))
        .status();
    assert!(copied.is_ok_and(|status| status.success()));
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(root.join("index.ts"), "export const x = 1;\nexport const y = 2;\n").unwrap();
    git(root, &["commit", "--quiet", "-am", "Add y"]);
    // HEAD drops the last declaration of its public API.
    fs::write(root.join("package.json"), r#"{"name": "lib", "version": "1.0.0"}"#).unwrap();
    fs::write(root.join("index.ts"), "export const x = 1;\nexport const y = 3;\n").unwrap();
    git(root, &["commit", "--quiet", "-am", "Drop exports"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let candidate = listed["candidates"]
        .as_array()
        .unwrap_or_else(|| panic!("{listed}"))
        .iter()
        .find(|candidate| candidate["id"] == "typescript-public-api")
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(candidate["needs"][0]["fails"], true, "{candidate}");

    let output = cli(root, &["explore", "--sweep", "--json", "--trust"]);
    let swept: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&output.stderr)));
    let row = swept["projections"]
        .as_array()
        .unwrap_or_else(|| panic!("{swept}"))
        .iter()
        .find(|row| row["projection"] == "typescript-public-api")
        .unwrap_or_else(|| panic!("{swept}"));
    assert_ne!(row["status"], "blocked", "{row}");
    let cells: Vec<&Value> = swept["cells"]
        .as_array()
        .unwrap_or_else(|| panic!("{swept}"))
        .iter()
        .filter(|cell| cell["projection"] == "typescript-public-api")
        .collect();
    assert!(cells.iter().any(|cell| cell["status"] != "failed"), "{cells:?}");
}

#[test]
#[cfg(unix)]
fn adopt_after_a_sweep_extracts_an_environmental_projection_from_the_cache() {
    use std::os::unix::fs::PermissionsExt;
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/lib.rs"), "").unwrap();
    // Each change adds a local crate as a dependency, so Cargo needs no network.
    let manifest = |dependencies: &[&str]| {
        let mut text = "[package]\nname = \"probe\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n".to_owned();
        for name in dependencies {
            text.push_str(&format!("{name} = {{ path = \"{name}\" }}\n"));
        }
        text
    };
    let add = |dependencies: &[&str]| {
        let name = dependencies.last().unwrap();
        fs::create_dir_all(root.join(name).join("src")).unwrap();
        fs::write(root.join(name).join("src/lib.rs"), "").unwrap();
        fs::write(
            root.join(name).join("Cargo.toml"),
            format!("[package]\nname = \"{name}\"\nversion = \"0.1.0\"\nedition = \"2021\"\n"),
        )
        .unwrap();
        fs::write(root.join("Cargo.toml"), manifest(dependencies)).unwrap();
    };
    fs::write(root.join("Cargo.toml"), manifest(&[])).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    merge(root, "one", 7, "Add one", || add(&["one"]));
    merge(root, "two", 8, "Add two", || add(&["one", "two"]));
    // cargo-dependencies runs Cargo, so it is environmental: a `cargo` first on PATH counts its runs.
    let cache = tempfile::tempdir().unwrap();
    let bin = tempfile::tempdir().unwrap();
    let log = bin.path().join("runs.log");
    let cargo = bin.path().join("cargo");
    fs::write(
        &cargo,
        format!(
            "#!/bin/sh\necho run >> '{}'\nexec '{}' \"$@\"\n",
            log.display(),
            std::env::var("CARGO").unwrap()
        ),
    )
    .unwrap();
    fs::set_permissions(&cargo, fs::Permissions::from_mode(0o755)).unwrap();
    let path = format!("{}:{}", bin.path().display(), std::env::var("PATH").unwrap());
    let runs = || fs::read_to_string(&log).map_or(0, |text| text.lines().count());
    let run = |args: &[&str]| {
        crate::support::projections()
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PROJECTIONS_CACHE_DIR", cache.path())
            .env("PATH", &path)
            .output()
            .unwrap()
    };
    succeed(run(&["explore", "--sweep", "--json", "--trust", "-p", "cargo-dependencies"]));
    let swept = runs();
    assert!(swept > 0, "the sweep ran Cargo");
    // Its kept results aren't reused, but the sweep's extractions are: adopt extracts nothing again.
    let output = run(&["adopt", "cargo-dependencies", "--trust", "--dry-run", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    assert_eq!(runs(), swept, "{stderr}");
    assert!(
        stderr.contains("extracting only what wasn't cached in this same environment"),
        "{stderr}"
    );
    assert!(adopted["bookmarked"].to_string().contains("cargo-dependencies-pr-"), "{adopted}");
}

#[test]
fn a_json_lines_sweep_writes_a_line_per_candidate_and_change_then_the_summary() {
    let repo = swept_repository();
    let root = repo.path();
    succeed(cli(root, &["init", "tool", "--language", "node"]));
    let streamed = succeed(cli(
        root,
        &["explore", "--sweep", "--json-lines", "-p", "tool", "-p", "prisma-schema"],
    ));
    let lines: Vec<Value> = streamed.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    let kinds: Vec<&str> = lines.iter().map(|line| line["type"].as_str().unwrap()).collect();
    // The candidate that needs --trust is finished at once; the other once both its changes are swept.
    assert_eq!(
        kinds,
        ["start", "projection", "cell", "cell", "projection", "summary"],
        "{streamed}"
    );
    assert_eq!(lines[0]["changes"].as_array().unwrap().len(), 2, "{streamed}");
    assert_eq!(
        (lines[1]["projection"].as_str(), lines[1]["status"].as_str()),
        (Some("tool"), Some("trust"))
    );
    assert!(lines[2..4].iter().all(|cell| cell["projection"] == "prisma-schema"), "{streamed}");
    let finished = &lines[4];
    assert_eq!(
        (finished["projection"].as_str(), finished["changed"].as_u64()),
        (Some("prisma-schema"), Some(1))
    );
    assert_eq!(finished["signal"], "unknown", "{finished}");
    let summary = &lines[5];
    assert_eq!(summary["format"], "projections.sweep");
    assert_eq!(summary["cells"].as_array().unwrap().len(), 2, "{summary}");
    let mut row = finished.clone();
    row.as_object_mut().unwrap().remove("type");
    assert!(summary["projections"].as_array().unwrap().contains(&row), "{summary}");

    // --json is still the one document, unchanged.
    let document = succeed(cli(root, &["explore", "--sweep", "--json", "-p", "tool", "-p", "prisma-schema"]));
    assert_eq!(document.lines().count(), 1, "{document}");
    let mut document: Value = serde_json::from_str(&document).unwrap();
    assert!(document.get("type").is_none(), "{document}");
    let mut summary = summary.clone();
    for value in [&mut document, &mut summary] {
        value.as_object_mut().unwrap().remove("type");
        value.as_object_mut().unwrap().remove("cells");
    }
    assert_eq!(document, summary);
}

/// A repository with `commits` commits after its first, each `Change (#N)`
/// unless `subject` names it, and a trusted projection per `(id, script)`.
#[cfg(unix)]
fn scripted_repository(projections: &[(&str, &str)], commits: u32, subject: Option<&str>) -> tempfile::TempDir {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    for (id, script) in projections {
        fs::write(
            root.join(format!(".github/projections/{id}.json")),
            serde_json::to_vec(&json!({"id": id, "renderer": "graph", "extractor": {"command": ["/bin/sh", "-c", script]}})).unwrap(),
        )
        .unwrap();
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    for number in 1..=commits {
        fs::write(root.join("README.md"), format!("# {number}\n")).unwrap();
        git(root, &["add", "-A"]);
        let message = subject.map_or_else(|| format!("Change (#{number})"), str::to_owned);
        git(root, &["commit", "--quiet", "-m", &message]);
    }
    repo
}

/// `explore --sweep --json-lines` in `root`, its stdout piped.
#[cfg(unix)]
fn stream(root: &Path, args: &[&str]) -> std::process::Child {
    crate::support::projections()
        .args(["explore", "--sweep", "--json-lines", "--trust"])
        .args(args)
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap()
}

/// Each projection's cell is written and flushed as soon as that projection
/// has both of its change's revisions, while another still runs, so a sweep
/// killed partway leaves whole lines for what it finished.
#[test]
#[cfg(unix)]
fn a_killed_json_lines_sweep_leaves_whole_lines_for_what_it_finished() {
    use std::io::{BufRead, BufReader, Read};
    let fail = "echo 'cannot read the schema' >&2; exit 3";
    let repo = scripted_repository(&[("fast", fail), ("hang", "sleep 60")], 1, None);
    // Two workers take the change's two revisions at once: each finishes `fast`, then hangs on `hang`.
    let started = std::time::Instant::now();
    let mut child = stream(repo.path(), &["--concurrency", "2", "--last", "1", "-p", "fast", "-p", "hang"]);
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut lines: Vec<Value> = Vec::new();
    while lines.last().is_none_or(|line| line["type"] != "projection") {
        let mut line = String::new();
        assert!(stdout.read_line(&mut line).unwrap() > 0, "the sweep ended early: {lines:?}");
        lines.push(serde_json::from_str(&line).unwrap());
    }
    assert!(started.elapsed().as_secs() < 30, "fast waited for hang: {lines:?}");
    child.kill().unwrap();
    child.wait().unwrap();
    let mut rest = String::new();
    stdout.read_to_string(&mut rest).unwrap();
    assert!(rest.is_empty() || rest.ends_with('\n'), "a partial line: {rest:?}");
    lines.extend(rest.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()));
    let kinds: Vec<(&str, &str)> = lines
        .iter()
        .map(|line| (line["type"].as_str().unwrap(), line["projection"].as_str().unwrap_or_default()))
        .collect();
    assert_eq!(kinds, [("start", ""), ("cell", "fast"), ("projection", "fast")], "{lines:?}");
    assert_eq!(lines[1]["error"], "cannot read the schema");
    assert_eq!(lines[2]["failed"], 1, "{lines:?}");
}

/// A line longer than a pipe takes whole can be cut off when the sweep is
/// killed while writing it: what's left has no newline, so a reader keeps the
/// lines that end in one and discards the rest.
#[test]
#[cfg(unix)]
fn a_sweep_killed_while_writing_a_long_line_leaves_it_without_its_newline() {
    use std::io::Read;
    // A 100 KB title makes the start line longer than the pipe holds, so, unread, the sweep blocks partway through it.
    let title = format!("{} (#1)", "x".repeat(100_000));
    let repo = scripted_repository(&[("fast", "exit 3")], 1, Some(&title));
    let mut child = stream(repo.path(), &["--last", "1", "-p", "fast"]);
    let mut stdout = child.stdout.take().unwrap();
    let mut output = vec![0; 1024];
    let read = stdout.read(&mut output).unwrap();
    output.truncate(read);
    child.kill().unwrap();
    child.wait().unwrap();
    stdout.read_to_end(&mut output).unwrap();
    assert!(output.len() > 1 && output.len() < title.len(), "{} bytes", output.len());
    assert!(!output.contains(&b'\n'), "the start line was finished");
    assert!(serde_json::from_slice::<Value>(&output).is_err());
}

/// Once its reader goes away, a sweep stops rather than running every
/// remaining extractor for nothing, and fails.
#[test]
#[cfg(unix)]
fn a_json_lines_sweep_whose_reader_went_away_stops() {
    use std::io::{BufRead, BufReader};
    let counter = tempfile::tempdir().unwrap();
    let count = counter.path().join("count");
    let script = format!(
        "n=$(cat '{0}' 2>/dev/null || echo 0); echo $((n + 1)) > '{0}'; sleep 1; exit 3",
        count.display()
    );
    let repo = scripted_repository(&[("slow", &script)], 3, None);
    // Four revisions, one at a time: the first change's cell comes after two, and finds no reader.
    let mut child = stream(repo.path(), &["--concurrency", "1", "--last", "3", "-p", "slow"]);
    let mut start = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut start).unwrap();
    assert!(start.contains(r#""type":"start""#), "{start}");
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("Couldn't write the sweep's lines, so it stopped"), "{stderr}");
    assert_eq!(fs::read_to_string(&count).unwrap().trim(), "2", "{stderr}");
}

#[test]
fn a_sweep_since_a_date_spreads_its_changes_across_the_window_and_adopt_keeps_it() {
    let repo = swept_repository();
    let root = repo.path();
    let output = cli(
        root,
        &[
            "explore",
            "--sweep",
            "--json",
            "--since",
            "1d",
            "--last",
            "1",
            "-p",
            "prisma-schema",
        ],
    );
    let swept: Value = serde_json::from_str(&succeed(output)).unwrap();
    // #7, the one change of the window that touched the schema, and #8 outside its relevance hints, to check them.
    let numbers: Vec<&Value> = swept["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| &change["number"])
        .collect();
    assert_eq!(numbers, [8, 7], "{swept}");
    let row = &swept["projections"][0];
    assert_eq!(
        (&row["sampled"], &row["touching"], &row["outsideHints"]),
        (&json!(1), &json!(1), &json!(1)),
        "{swept}"
    );
    let note = swept["notes"][0].as_str().unwrap();
    assert!(
        note.starts_with("Each projection sampled up to 1 of the 2 changes since 20")
            && note.ends_with("Z (--since 1d), people's changes before bots', spread across those that touched its files"),
        "{swept}"
    );
    // Adopt looks across the same window.
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "prisma-schema", "--dry-run", "--json"]))).unwrap();
    let notes = adopted["notes"].to_string();
    assert!(
        notes.contains("Bookmarks are from the 2 changes the latest sweep swept, since 20")
            && notes.contains("(--since 1d, resolved when it swept)"),
        "{notes}"
    );
    // It bookmarks the change sampled from the window that changed it, reusing the sweep's results.
    assert!(adopted["bookmarked"].to_string().contains("prisma-schema-pr-7"), "{adopted}");
    assert!(
        notes.contains("results for prisma-schema on all 2 changes, extracting nothing again"),
        "{notes}"
    );
    // A window with no changes, and a --since that is neither a date nor a duration, say so.
    let output = cli(root, &["explore", "--sweep", "--since", "2099-01-01", "-p", "prisma-schema"]);
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("No changes since 2099-01-01"),
        "{output:?}"
    );
    // A shallow clone may be missing the window's history: fetching it, not a longer window, helps.
    let url = format!("file://{}", root.display());
    let clones = tempfile::tempdir().unwrap();
    git(clones.path(), &["clone", "--quiet", "--depth", "1", &url, "one"]);
    let output = cli(
        &clones.path().join("one"),
        &["explore", "--sweep", "--since", "1d", "-p", "prisma-schema"],
    );
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("git fetch --unshallow"),
        "{output:?}"
    );
    let output = cli(root, &["explore", "--sweep", "--since", "soon", "-p", "prisma-schema"]);
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("a date (2026-11-01) or a duration"),
        "{output:?}"
    );
}

#[test]
fn a_sweep_of_a_shallow_clone_says_to_fetch_its_history() {
    let repo = swept_repository();
    let url = format!("file://{}", repo.path().display());
    let clones = tempfile::tempdir().unwrap();
    git(clones.path(), &["clone", "--quiet", "--depth", "1", &url, "one"]);
    let output = cli(&clones.path().join("one"), &["explore", "--sweep", "-p", "prisma-schema"]);
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("shallow") && stderr.contains("git fetch --unshallow"), "{stderr}");

    git(clones.path(), &["clone", "--quiet", "--depth", "2", &url, "two"]);
    let output = cli(&clones.path().join("two"), &["explore", "--sweep", "--json", "-p", "prisma-schema"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let swept: Value = serde_json::from_str(&succeed(output)).unwrap();
    assert_eq!(swept["changes"].as_array().unwrap().len(), 1, "{swept}");
    assert!(
        swept["notes"][0].as_str().unwrap().contains("only 1 of the last 20 changes"),
        "{swept}"
    );
    assert!(stderr.contains("git fetch --unshallow"), "{stderr}");
}

/// A sweep whose every extraction failed shows nothing, so it says so and
/// fails, rather than reporting `ready` rows that look merely unjudged.
#[test]
#[cfg(unix)]
fn a_sweep_where_every_extraction_failed_says_so_and_fails() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    fs::write(
        root.join(".github/projections/broken.json"),
        serde_json::to_vec(&json!({"id": "broken", "renderer": "graph",
            "extractor": {"command": ["/bin/sh", "-c", "echo 'cannot read the schema' >&2; exit 3"]}}))
        .unwrap(),
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    for number in 1..=2 {
        fs::write(root.join("README.md"), format!("# {number}\n")).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Change (#{number})")]);
    }
    let output = cli(root, &["explore", "--sweep", "--json", "--trust", "-p", "broken"]);
    assert!(!output.status.success());
    let swept: Value = serde_json::from_slice(&output.stdout).unwrap();
    let row = &swept["projections"][0];
    // Every extraction failed, so it can't run here: blocked, with its first error, never a signal.
    assert_eq!(
        (row["status"].as_str(), row["failed"].as_u64()),
        (Some("blocked"), Some(2)),
        "{row}"
    );
    assert_eq!(
        (row["error"].as_str(), row.get("signal")),
        (Some("cannot read the schema"), None),
        "{row}"
    );
    // A failed cell says why in the extractor's own words, not only how it exited.
    assert_eq!(swept["cells"][0]["error"], "cannot read the schema", "{swept}");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("Every extraction failed (2 of 2), so this sweep shows nothing. The first, broken: cannot read the schema"),
        "{stderr}"
    );
    let output = cli(root, &["explore", "--sweep", "--trust", "-p", "broken"]);
    assert!(!output.status.success());
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("Every extraction failed (2 of 2)"), "{text}");

    // A timeout keeps the runner's reason, not progress the extractor wrote before it.
    fs::write(
        root.join(".github/projections/slow.json"),
        serde_json::to_vec(&json!({"id": "slow", "renderer": "graph", "execution": {"timeoutMs": 300},
            "extractor": {"command": ["/bin/sh", "-c", "echo 'Loading schema' >&2; sleep 5"]}}))
        .unwrap(),
    )
    .unwrap();
    let output = cli(root, &["explore", "--sweep", "--json", "--trust", "--last", "1", "-p", "slow"]);
    let swept: Value = serde_json::from_slice(&output.stdout).unwrap();
    let error = swept["cells"][0]["error"].as_str().unwrap();
    assert!(error.contains("timed out") && error.contains("execution.timeoutMs"), "{error}");
}

/// A `-p` ID that names no projection fails the sweep before it starts, saying which ID and what it most likely
/// meant. It used to fail only its own row, and a sweep that extracted nothing exited 0, as one whose every projection
/// needs --trust still does.
#[test]
#[cfg(unix)]
fn a_sweep_of_an_unknown_projection_fails_and_suggests_the_nearest() {
    let repo = repository(None);
    let root = repo.path();
    let workflow = |job: &str| {
        fs::write(
            root.join(".github/workflows/ci.yml"),
            format!("on: push\njobs:\n  {job}:\n    runs-on: x\n"),
        )
        .unwrap();
    };
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    workflow("build");
    fs::create_dir_all(root.join(".github/projections/custom")).unwrap();
    fs::write(
        root.join(".github/projections/custom/projection.json"),
        serde_json::to_vec(&json!({"id": "custom", "renderer": "graph",
            "extractor": {"command": ["/bin/sh", "-c", "exit 3"]}}))
        .unwrap(),
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    for job in ["test", "lint"] {
        workflow(job);
        git(root, &["commit", "--quiet", "-am", &format!("Run {job}")]);
    }

    // The extractor's ID fails before anything is swept, naming the extractor's projection: in text on stderr, and
    // with --json as the error document.
    let unknown = "github-actions-jobs is neither a projection this repository defines nor one explore proposes for it; did you mean `github-actions-jobs-ci`?";
    let output = cli(root, &["explore", "--sweep", "-p", "github-actions-jobs"]);
    assert!(output.stdout.is_empty(), "{}", String::from_utf8_lossy(&output.stdout));
    let stderr = fail(output);
    assert!(stderr.contains(unknown), "{stderr}");
    assert!(!stderr.contains("Swept"), "{stderr}");
    let output = cli(root, &["explore", "--sweep", "--json", "-p", "github-actions-jobs"]);
    assert!(!output.status.success());
    let error: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(error["format"], "projections.error", "{error}");
    assert!(error["error"]["message"].as_str().unwrap().starts_with(unknown), "{error}");
    // Far from any, it is named alone; a known ID beside it doesn't hide it.
    let output = cli(
        root,
        &["explore", "--sweep", "-p", "github-actions-jobs-ci", "-p", "no-such-projection"],
    );
    let stderr = fail(output);
    assert!(
        stderr.contains("no-such-projection is neither a projection this repository defines nor one explore proposes for it\n"),
        "{stderr}"
    );
    assert!(!stderr.contains("github-actions-jobs-ci is neither"), "{stderr}");

    // A candidate still sweeps.
    let swept: Value = serde_json::from_str(&succeed(cli(
        root,
        &["explore", "--sweep", "--json", "-p", "github-actions-jobs-ci"],
    )))
    .unwrap();
    assert_eq!(swept["projections"][0]["projection"], "github-actions-jobs-ci", "{swept}");
    assert_eq!(swept["projections"][0]["status"], "ready", "{swept}");
    // A defined projection that needs --trust is skipped, extracting nothing, and the sweep still succeeds.
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "custom"]))).unwrap();
    assert_eq!(swept["projections"][0]["status"], "trust", "{swept}");
    assert_eq!(swept["cells"], json!([]), "{swept}");
}

/// A projection whose subject a change adds, and whose extractor fails once it is there, ran only on nothing at the
/// change's parent and on an older change without it: that doesn't show it can run here, so every extraction failed
/// and it is blocked, as one that failed at both revisions is, never ready with the failed signal.
#[test]
#[cfg(unix)]
fn a_projection_that_fails_wherever_its_subject_exists_is_blocked() {
    let script = r#"root=$(/usr/bin/sed -n 's/.*"root":"\([^"]*\)".*/\1/p')
if test -f "$root/adapter.ts"; then echo "Cannot find module 'core'" >&2; exit 2; fi
printf '%s' '{"protocolVersion":0,"schema":"graph/v0","presence":"absent","missingInputs":["adapter.ts"],"entities":[],"relationships":[]}'"#;
    let repo = scripted_repository(&[("adapter", script)], 1, None);
    let root = repo.path();
    fs::write(root.join("adapter.ts"), "export const adapter = 1;\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Add the adapter (#1)"]);
    let output = cli(root, &["explore", "--sweep", "--json", "--trust", "-p", "adapter"]);
    let swept: Value = serde_json::from_slice(&output.stdout).unwrap();
    let cells = swept["cells"].as_array().unwrap();
    let failed = cells
        .iter()
        .find(|cell| cell["status"] == "failed")
        .unwrap_or_else(|| panic!("{swept}"));
    assert_eq!(failed["extracted"].as_u64(), Some(0), "{failed}");
    assert!(cells.iter().any(|cell| cell["presence"] == "absent"), "{swept}");
    let row = &swept["projections"][0];
    assert_eq!(
        (row["status"].as_str(), row["error"].as_str(), row.get("signal")),
        (Some("blocked"), Some("Cannot find module 'core'"), None),
        "{row}"
    );
}

/// A spring-di sweep of a Spring Boot application whose context can't reach its database (#676): every extraction
/// fails with the helper's diagnosis, not with what the application logged before it, cut to its end, or the compiler
/// warnings and notes the build wrote, which come after it (a synthetic JDK and Gradle wrapper write what the real
/// ones do). The synthetic JDK's `java` runs spring-di's program with the real JDK's `java` (the program is built here
/// first, with `packages/extractors/sdk-java/scripts/publish.mjs`, which needs a JDK 17 or newer: `java_programs`), and
/// answers as the helper does otherwise.
#[test]
#[cfg(unix)]
fn a_spring_di_failure_is_summarized_by_its_diagnosis_not_the_builds_warnings() {
    use std::os::unix::fs::PermissionsExt;
    let executable = |path: &Path, script: &str| {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    };
    assert!(
        crate::support::java_programs(),
        "spring-di's program can't be built: it needs a JDK 17 or newer"
    );
    let java = std::env::var_os("JAVA_HOME")
        .map(|home| Path::new(&home).join("bin/java"))
        .filter(|java| java.is_file())
        .or_else(|| {
            std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                .map(|directory| directory.join("java"))
                .find(|java| java.is_file())
        })
        .expect("a JDK's java");
    let diagnosis = "com.example.App's application context can't start without a service it connects to while starting (java.net.ConnectException: Connection refused). spring-di starts the application without its services: no Docker Compose, migrations or SQL scripts. Activate a profile that uses an embedded database or other in-process alternatives (inputs.profiles), or set inputs.properties to reach a running service.";
    let jdk = tempfile::tempdir().unwrap();
    executable(&jdk.path().join("bin/javac"), "#!/bin/sh\nexit 0\n");
    executable(
        &jdk.path().join("bin/java"),
        &format!(
            "#!/bin/sh\ncase \" $* \" in *' -jar '*) exec '{}' \"$@\" ;; esac\ncat >&2 <<'EOF'\n\
             2026-12-08T10:00:00.000Z ERROR 1 --- [main] o.s.boot.SpringApplication : Application run failed\n\
             org.springframework.beans.factory.BeanCreationException: Error creating bean with name 'client'\nEOF\n\
             i=0; while [ $i -lt 100 ]; do printf '\\tat com.example.Client.connect(Client.java:%s)\\n' $i >&2; i=$((i+1)); done\n\
             cat >&2 <<'EOF'\nCaused by: java.net.ConnectException: Connection refused\n\n\
             Projections.Spring failure:\n{diagnosis}\nEOF\nexit 1\n",
            java.display()
        ),
    );
    let repo = repository(None);
    let root = repo.path();
    executable(
        &root.join("gradlew"),
        concat!(
            "#!/bin/sh\n",
            "for argument in \"$@\"; do\n",
            "  case \"$argument\" in -Pprojections.output=*) printf '/deps/spring-boot.jar\\n/build/classes\\n' > \"${argument#*=}\" ;; esac\n",
            "done\n",
            "echo 'src/main/java/com/example/Client.java:31: warning: Not generating getKey(): A method with that name already exists' >&2\n",
            "echo 'Note: Recompile with -Xlint:deprecation for details.' >&2\n",
            "echo '2 warnings' >&2\n",
        ),
    );
    fs::write(root.join("build.gradle"), "plugins { id 'java' }\n").unwrap();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    fs::write(
        root.join(".github/projections/beans.json"),
        serde_json::to_vec(&json!({"id": "beans", "extractor": "spring-di", "renderer": "dependency-injection",
            "execution": {"environment": ["JAVA_HOME"]}}))
        .unwrap(),
    )
    .unwrap();
    let source = root.join("src/main/java/com/example/App.java");
    fs::create_dir_all(source.parent().unwrap()).unwrap();
    for (number, message) in ["Start", "Change (#1)", "Change (#2)"].iter().enumerate() {
        fs::write(&source, format!("package com.example;\n// {number}\nclass App {{}}\n")).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", message]);
    }
    let cache = tempfile::tempdir().unwrap();
    let output = crate::support::projections()
        .args(["explore", "--sweep", "--json", "--trust", "-p", "beans"])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("JAVA_HOME", jdk.path())
        .env("PROJECTIONS_CACHE_DIR", cache.path())
        .output()
        .unwrap();
    assert!(!output.status.success());
    let swept: Value = serde_json::from_slice(&output.stdout).unwrap();
    // spring-di reports the diagnosis as its first error, and a sweep, read where it runs, says it whole.
    let reported = format!(
        "spring-di couldn't start the application's context; its diagnosis, with what to do, is in the run's log. First: {diagnosis}"
    );
    assert_eq!(swept["cells"][0]["error"], reported, "{swept}");
    assert_eq!(swept["cells"][0]["reason"], reported, "{swept}");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains(&format!(
            "Every extraction failed (2 of 2), so this sweep shows nothing. The first, beans: {reported}\n"
        )),
        "{stderr}"
    );
}

/// A linear history of seven revisions, and two projections: `slow`, whose
/// extractor outlives its timeout on the revisions `slow` marks (the oldest
/// first), and `fast`, which never does. The second directory lists the slow
/// revisions, outside the repository.
#[cfg(unix)]
fn timing_out_repository(slow: [bool; 7]) -> (tempfile::TempDir, tempfile::TempDir) {
    let repo = repository(None);
    let root = repo.path();
    let listed = tempfile::tempdir().unwrap();
    let list = listed.path().join("slow");
    fs::write(&list, "").unwrap();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    let extraction =
        r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
    let wait = format!(
        "request=$(cat); if printf '%s' \"$request\" | grep -qFf '{}'; then sleep 5; fi; ",
        list.display()
    );
    for (id, wait) in [("slow", wait.as_str()), ("fast", "")] {
        fs::write(
            root.join(format!(".github/projections/{id}.json")),
            serde_json::to_vec(&json!({"id": id, "renderer": "graph", "execution": {"timeoutMs": 300},
                "extractor": {"command": ["/bin/sh", "-c", format!("{wait}printf '%s' '{extraction}'")]}}))
            .unwrap(),
        )
        .unwrap();
    }
    let mut revisions = String::new();
    for (number, slow) in slow.into_iter().enumerate() {
        fs::write(root.join("README.md"), format!("# {number}\n")).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Change (#{number})")]);
        if slow {
            let head = Command::new("git").args(["rev-parse", "HEAD"]).current_dir(root).output().unwrap();
            revisions.push_str(&String::from_utf8_lossy(&head.stdout));
        }
    }
    fs::write(&list, revisions).unwrap();
    (repo, listed)
}

/// A projection whose extraction times out on three consecutive revisions has
/// the rest skipped, and says it timed out rather than looking quiet; the
/// others sweep as before.
#[test]
#[cfg(unix)]
fn a_sweep_skips_the_rest_of_a_projection_that_times_out_three_times_running() {
    let (repo, _listed) = timing_out_repository([true; 7]);
    let root = repo.path();
    let sweep = [
        "explore",
        "--sweep",
        "--trust",
        "--concurrency",
        "1",
        "--last",
        "6",
        "-p",
        "slow",
        "-p",
        "fast",
    ];
    let output = cli(root, &[&sweep[..], &["--json"]].concat());
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let swept: Value = serde_json::from_str(&succeed(output)).unwrap();
    let rows = swept["projections"].as_array().unwrap();
    let slow = rows.iter().find(|row| row["projection"] == "slow").unwrap();
    // The 3 newest of its 7 revisions timed out, so the other 4 were skipped.
    assert_eq!(slow["status"], "timedOut", "{slow}");
    assert_eq!((slow["timeouts"].as_u64(), slow["skipped"].as_u64()), (Some(3), Some(4)), "{slow}");
    assert!(slow["signal"].is_null(), "not judged quiet: {slow}");
    let error = slow["error"].as_str().unwrap();
    assert!(
        error.starts_with("It timed out on 3 consecutive revisions, so its other 4 were skipped. The first: ")
            && error.contains("execution.timeoutMs"),
        "{error}"
    );
    let cells: Vec<&Value> = swept["cells"].as_array().unwrap().iter().collect();
    let mine: Vec<&&Value> = cells.iter().filter(|cell| cell["projection"] == "slow").collect();
    assert_eq!(mine.len(), 6);
    assert!(mine.iter().all(|cell| cell["status"] == "failed"), "{mine:?}");
    // Changes 6 and 5 compare revisions that timed out; 4 to 1 one that was skipped.
    assert_eq!(mine.iter().filter(|cell| cell["skipped"] == true).count(), 4, "{mine:?}");
    assert!(
        stderr.contains(
            "projections: warning: slow timed out on 3 consecutive revisions, so the sweep skipped its other 4: raise its execution.timeoutMs to sweep it"
        ),
        "{stderr}"
    );
    // A projection that never times out sweeps as it would alone.
    let fast = rows.iter().find(|row| row["projection"] == "fast").unwrap();
    assert_eq!(
        (fast["status"].as_str(), fast["signal"].as_str()),
        (Some("ready"), Some("quiet")),
        "{fast}"
    );
    assert!(fast.get("skipped").is_none(), "{fast}");
    let theirs: Vec<&&Value> = cells.iter().filter(|cell| cell["projection"] == "fast").collect();
    assert_eq!(theirs.len(), 6);
    assert!(
        theirs
            .iter()
            .all(|cell| cell["status"] == "unchanged" && cell.get("skipped").is_none()),
        "{theirs:?}"
    );
    // The stream writes slow's cells as they come, and its one projection line as timedOut once the sweep ends.
    let streamed: Vec<Value> = succeed(cli(root, &[&sweep[..], &["--json-lines"]].concat()))
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let mine = |kind: &str| -> Vec<&Value> {
        streamed
            .iter()
            .filter(|line| line["type"] == kind && line["projection"] == "slow")
            .collect()
    };
    assert_eq!(mine("cell").len(), 6);
    assert_eq!(mine("projection").len(), 1, "{streamed:?}");
    let line = mine("projection")[0];
    assert_eq!(
        (line["status"].as_str(), line["skipped"].as_u64()),
        (Some("timedOut"), Some(4)),
        "{line}"
    );
    assert_eq!(streamed.last().unwrap()["type"], "summary");

    let output = cli(root, &sweep);
    assert!(String::from_utf8_lossy(&output.stderr).contains("slow timed out on 3 consecutive revisions"));
    let text = succeed(output);
    assert!(
        text.contains("  slow: timed out. It timed out on 3 consecutive revisions, so its other 4 were skipped."),
        "{text}"
    );
    assert!(
        text.contains("Never changed here: fast.") && !text.contains("Never changed here: fast, slow"),
        "{text}"
    );
}

/// Timeouts on revisions that aren't three in a row skip nothing.
#[test]
#[cfg(unix)]
fn a_sweep_keeps_extracting_a_projection_whose_timeouts_are_not_consecutive() {
    // Newest first, the revisions time out, time out, don't, time out, time out, don't, don't.
    let (repo, _listed) = timing_out_repository([false, false, true, true, false, true, true]);
    let root = repo.path();
    let output = cli(
        root,
        &[
            "explore",
            "--sweep",
            "--json",
            "--trust",
            "--concurrency",
            "1",
            "--last",
            "6",
            "-p",
            "slow",
        ],
    );
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let swept: Value = serde_json::from_str(&succeed(output)).unwrap();
    let row = &swept["projections"][0];
    assert_eq!((row["status"].as_str(), row["failed"].as_u64()), (Some("ready"), Some(5)), "{row}");
    let cells = swept["cells"].as_array().unwrap();
    assert!(cells.iter().all(|cell| cell.get("skipped").is_none()), "{cells:?}");
    assert_eq!(cells.iter().filter(|cell| cell["status"] == "unchanged").count(), 1, "{cells:?}");
    assert!(!stderr.contains("timed out on 3 consecutive"), "{stderr}");
}

/// A projection whose extraction fails the same way on three consecutive revisions has the rest skipped, saying why,
/// rather than extracted only to fail again; the others sweep as before.
#[test]
#[cfg(unix)]
fn a_sweep_skips_the_rest_of_a_projection_that_fails_the_same_way_three_times_running() {
    let (repo, _listed) = timing_out_repository([false; 7]);
    let root = repo.path();
    fs::write(
        root.join(".github/projections/broken.json"),
        serde_json::to_vec(&json!({"id": "broken", "renderer": "graph",
            "extractor": {"command": ["/bin/sh", "-c", "cat >/dev/null; echo 'error: no API to read here' >&2; exit 1"]}}))
        .unwrap(),
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Add broken"]);
    let sweep = [
        "explore",
        "--sweep",
        "--trust",
        "--concurrency",
        "1",
        "--last",
        "6",
        "-p",
        "broken",
        "-p",
        "fast",
    ];
    let output = cli(root, &[&sweep[..], &["--json"]].concat());
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let swept: Value = serde_json::from_str(&String::from_utf8_lossy(&output.stdout)).unwrap();
    let cells: Vec<&Value> = swept["cells"].as_array().unwrap().iter().collect();
    let mine: Vec<&&Value> = cells.iter().filter(|cell| cell["projection"] == "broken").collect();
    assert_eq!(mine.len(), 6);
    assert!(mine.iter().all(|cell| cell["status"] == "failed"), "{mine:?}");
    // Its 3 newest revisions failed, so the other 4 of its 7 were skipped, each saying why.
    let skipped: Vec<&&&Value> = mine.iter().filter(|cell| cell["skipped"] == true).collect();
    assert_eq!(skipped.len(), 4, "{mine:?}");
    let error = skipped[0]["error"].as_str().unwrap();
    assert!(
        error.starts_with("Skipped: it failed the same way on 3 consecutive revisions before this one: ")
            && error.contains("no API to read here"),
        "{error}"
    );
    assert!(
        stderr.contains("projections: note: broken failed the same way on 3 consecutive revisions, so the sweep skipped its other 4: "),
        "{stderr}"
    );
    // Its row says what it failed on, not that it was skipped.
    let row = swept["projections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["projection"] == "broken")
        .unwrap();
    assert!(row["error"].as_str().unwrap().contains("no API to read here"), "{row}");
    // A projection that never fails sweeps as it would alone.
    let theirs: Vec<&&Value> = cells.iter().filter(|cell| cell["projection"] == "fast").collect();
    assert_eq!(theirs.len(), 6);
    assert!(theirs.iter().all(|cell| cell["status"] == "unchanged"), "{theirs:?}");
}

/// Without a browser to draw a change, adopt can't ask what its picture draws, so it judges the change by the items it
/// changes (`snapshot.rs` has the case where the picture says).
#[test]
fn adopting_without_a_browser_passes_over_a_change_with_too_many_changed_items() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let schema = "model User {\n  id Int @id\n}\n";
    fs::write(root.join("prisma/schema.prisma"), schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let posts = format!("{schema}model Post {{\n  id Int @id\n}}\n");
    merge(root, "posts", 7, "Add posts", || {
        fs::write(root.join("prisma/schema.prisma"), &posts).unwrap();
    });
    // A generated schema: far more models than a picture can show readably.
    merge(root, "generated", 8, "Generate tables", || {
        let generated: String = (0..250).map(|index| format!("model Table{index} {{\n  id Int @id\n}}\n")).collect();
        fs::write(root.join("prisma/schema.prisma"), format!("{posts}{generated}")).unwrap();
    });

    let output = crate::support::projections()
        .args(["adopt", "prisma-schema", "--bookmarks", "1", "--json"])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("PROJECTIONS_BROWSER", root.join("no-browser"))
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    // The most-changed readable change is bookmarked instead.
    assert_eq!(adopted["bookmarked"][0]["id"], "prisma-schema-pr-7", "{adopted}");
    assert_eq!(adopted["bookmarked"].as_array().unwrap().len(), 1);
    let skipped = &adopted["skipped"][0];
    assert_eq!(
        (
            skipped["projection"].as_str(),
            skipped["change"]["number"].as_u64(),
            skipped["reason"].as_str()
        ),
        (Some("prisma-schema"), Some(8), Some("changes")),
        "{adopted}"
    );
    assert!(skipped["changes"].as_u64().unwrap() > 200, "{adopted}");
    assert!(stderr.contains("skipped #8 for prisma-schema: it changed "), "{stderr}");
}

#[test]
fn adopting_writes_definitions_and_bookmarks_and_ci_is_left_to_the_person() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let schema = "model User {\n  id Int @id\n}\n";
    fs::write(root.join("prisma/schema.prisma"), schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    merge(root, "posts", 7, "Add posts", || {
        fs::write(
            root.join("prisma/schema.prisma"),
            format!("{schema}model Post {{\n  id Int @id\n}}\n"),
        )
        .unwrap();
    });

    let preview = succeed(cli(root, &["adopt", "prisma-schema", "--dry-run"]));
    assert!(
        preview.contains("Would create .github/projections/prisma-schema/projection.json"),
        "{preview}"
    );
    assert!(!root.join(".github").exists());
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "prisma-schema", "--json"]))).unwrap();
    assert_eq!(adopted["written"], true);
    assert_eq!(adopted["bookmarked"][0]["id"], "prisma-schema-pr-7");
    assert!(adopted["skipped"].as_array().unwrap().is_empty(), "{adopted}");
    let definition = read(root, ".github/projections/prisma-schema/projection.json");
    assert_eq!(definition["extractor"], "prisma-schema");
    // The bookmark runs like any other.
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["bookmark", "list", "--json"]))).unwrap();
    assert_eq!(listed["bookmarks"][0]["title"], "#7 Add posts");
    // Adopting again never replaces the file; unknown IDs name the candidates.
    assert!(fail(cli(root, &["adopt", "prisma-schema"])).contains("already adopted"));
    assert!(fail(cli(root, &["adopt", "nope", "--bookmarks", "0"])).contains("prisma-schema"));
    // A built-in extractor explore doesn't propose is adopted by name, from its template.
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "repository-map", "--json"]))).unwrap();
    assert_eq!(adopted["bookmarked"][0]["id"], "repository-map-pr-7", "{adopted}");
    let map = read(root, ".github/projections/repository-map/projection.json");
    assert_eq!(
        (map["extractor"].as_str(), map["renderer"].as_str()),
        (Some("repository-map"), Some("file-packing"))
    );
    assert!(fail(cli(root, &["adopt", "repository-map"])).contains("already adopted"));
    // An extractor that reads one file is adopted for its template's file even when another file's is defined.
    fs::write(
        root.join(".github/projections/release-jobs.json"),
        r#"{"id": "release-jobs", "title": "Release jobs", "extractor": "github-actions-jobs", "renderer": "dag", "inputs": {"workflowPath": ".github/workflows/release.yml"}}"#,
    )
    .unwrap();
    let preview = succeed(cli(root, &["adopt", "github-actions-jobs", "--bookmarks", "0", "--dry-run"]));
    assert!(
        preview.contains("Would create .github/projections/github-actions-jobs/projection.json"),
        "{preview}"
    );
    // So is one that reads a .NET project or a TypeScript configuration (the root one when unset).
    for (id, extractor, inputs) in [
        ("lib-api", "dotnet-public-api", r#"{"project": "src/Lib/Lib.csproj"}"#),
        ("sdk-api", "typescript-public-api", r#"{"tsconfig": "packages/sdk/tsconfig.json"}"#),
    ] {
        fs::write(
            root.join(format!(".github/projections/{id}.json")),
            format!(r#"{{"id": "{id}", "title": "{id}", "extractor": "{extractor}", "renderer": "api", "inputs": {inputs}}}"#),
        )
        .unwrap();
        let preview = succeed(cli(root, &["adopt", extractor, "--bookmarks", "0", "--dry-run"]));
        assert!(
            preview.contains(&format!("Would create .github/projections/{extractor}/projection.json")),
            "{preview}"
        );
    }
    fs::write(
        root.join(".github/projections/app-api.json"),
        r#"{"id": "app-api", "title": "App API", "extractor": "dotnet-public-api", "renderer": "api", "inputs": {"project": "src/App/App.csproj"}}"#,
    )
    .unwrap();
    let error = fail(cli(root, &["adopt", "dotnet-public-api", "--bookmarks", "0", "--dry-run"]));
    assert!(error.contains("already adopted"), "{error}");
    // Explore's own candidates match the same way: with a DbContext in its project and a root tsconfig.json present,
    // so explore proposes efcore-schema and the TypeScript fallback, other projects' definitions don't block them.
    fs::create_dir_all(root.join("src/App")).unwrap();
    fs::write(root.join("src/App/App.csproj"), "<Project />\n").unwrap();
    fs::write(root.join("src/App/AppDbContext.cs"), "class AppDbContext : DbContext {}\n").unwrap();
    fs::write(root.join("tsconfig.json"), "{}\n").unwrap();
    fs::write(
        root.join(".github/projections/library.json"),
        r#"{"id": "library", "title": "Library", "extractor": "efcore-schema", "renderer": "database", "inputs": {"project": "src/Lib/Lib.csproj"}}"#,
    )
    .unwrap();
    // A TypeScript definition with its own entrypoints is another program than the root tsconfig.json's.
    fs::write(
        root.join(".github/projections/cli-api.json"),
        r#"{"id": "cli-api", "title": "CLI API", "extractor": "typescript-public-api", "renderer": "api", "inputs": {"entrypoints": ["src/cli.ts"]}}"#,
    )
    .unwrap();
    for extractor in ["efcore-schema", "typescript-public-api"] {
        let preview = succeed(cli(root, &["adopt", extractor, "--bookmarks", "0", "--dry-run"]));
        assert!(
            preview.contains(&format!("Would create .github/projections/{extractor}/projection.json")),
            "{preview}"
        );
    }
    // The root program, named as a list of configurations, is the one the template reads.
    fs::write(
        root.join(".github/projections/root-api.json"),
        r#"{"id": "root-api", "title": "Root API", "extractor": "typescript-public-api", "renderer": "api", "inputs": {"tsconfigs": ["tsconfig.json"]}}"#,
    )
    .unwrap();
    let error = fail(cli(root, &["adopt", "typescript-public-api", "--bookmarks", "0", "--dry-run"]));
    assert!(error.contains("already adopted"), "{error}");
    // Explore counts its proposals the same way, so it never offers an adoption that adopt refuses: a root package
    // declaring its API is the program root-api already reads.
    fs::write(root.join("package.json"), r#"{"name": "lib", "types": "index.d.ts"}"#).unwrap();
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let lib = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["id"] == "typescript-public-api-lib")
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(lib["adopted"], "root-api", "{lib}");
    assert!(fail(cli(root, &["adopt", "typescript-public-api-lib", "--bookmarks", "0", "--dry-run"])).contains("already adopted"));

    // Where the CI step goes is the person's decision: nothing writes a workflow, and
    // the removed command says where its guide is.
    let removed = fail(cli(root, &["publish", "--dry-run"]));
    assert!(removed.contains("projections help agents ci"), "{removed}");
    assert!(!root.join(".github/workflows").exists());
    let guide = succeed(cli(root, &["help", "agents", "ci"]));
    assert!(guide.starts_with("# Add Projections to CI"), "{guide}");
    // CI produces the commit's extractions; consumers compare them.
    assert!(guide.contains("projections compare --remote"), "{guide}");
}

#[test]
fn a_nested_project_keeps_its_own_definitions() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".projections")).unwrap();
    fs::write(
        root.join(".projections/whole.json"),
        r#"{"id":"whole","extractor":"repository-map","renderer":"file-packing"}"#,
    )
    .unwrap();
    let app = root.join("packages/app");
    fs::create_dir_all(app.join(".github/projections")).unwrap();
    fs::create_dir_all(app.join("src")).unwrap();
    fs::write(app.join("src/index.ts"), "export {}\n").unwrap();
    // Its paths are relative to the project, as if it were the repository's root.
    fs::write(
        app.join(".github/projections/app.json"),
        r#"{"id":"app","extractor":"repository-map","renderer":"file-packing","inputs":{"include":["src/**"]}}"#,
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let ids = |cwd: &Path, extra: &[&str]| -> Vec<String> {
        let mut args = vec!["list", "--json"];
        args.extend(extra);
        let listed: Value = serde_json::from_str(&succeed(cli(cwd, &args))).unwrap();
        listed["projections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(ids(root, &[]), ["whole"]);
    // From inside the nested project, its definitions are the ones found.
    assert_eq!(ids(&app.join("src"), &[]), ["app"]);
    assert_eq!(ids(root, &["--root", "packages/app"]), ["app"]);
    let shown: Value = serde_json::from_str(&succeed(cli(&app, &["show", "-p", "app", "--json"]))).unwrap();
    let files: Vec<&str> = entity_ids(&shown);
    assert!(
        files.iter().any(|id| id.ends_with("src/index.ts")) && !files.iter().any(|id| id.contains("packages/app")),
        "a built-in sees the project as its root: {files:?}"
    );
    // Init writes into the project.
    succeed(cli(&app, &["init", "more", "--extractor", "repository-map"]));
    assert!(app.join(".github/projections/more/projection.json").is_file());
    assert!(fail(cli(root, &["list", "--root", "/"])).contains("outside the repository"));
}

#[test]
fn a_root_outside_the_working_directory_s_repository_is_its_own_repository() {
    // A folder that is no repository, holding a clone; and another repository beside it.
    let folder = tempfile::tempdir().unwrap();
    let clone = folder.path().join("superego");
    fs::create_dir_all(&clone).unwrap();
    git(&clone, &["init", "--template=", "--quiet"]);
    git(&clone, &["config", "user.name", "Authoring fixture"]);
    git(&clone, &["config", "user.email", "authoring@example.invalid"]);
    fs::create_dir_all(clone.join(".projections")).unwrap();
    fs::write(
        clone.join(".projections/map.json"),
        r#"{"id":"map","extractor":"repository-map","renderer":"file-packing"}"#,
    )
    .unwrap();
    git(&clone, &["add", "-A"]);
    git(&clone, &["commit", "--quiet", "-m", "Start"]);
    let other = repository(None);
    git(other.path(), &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    let absolute = clone.to_str().unwrap();
    for (cwd, root) in [(folder.path(), "superego"), (folder.path(), absolute), (other.path(), absolute)] {
        let listed: Value = serde_json::from_str(&succeed(cli(cwd, &["--root", root, "list", "--json"]))).unwrap();
        assert_eq!(listed["projections"][0]["id"], "map", "--root {root} from {}", cwd.display());
    }
    assert!(fail(cli(folder.path(), &["--root", ".", "list"])).contains("not a git repository"));
}

fn entity_ids(document: &Value) -> Vec<&str> {
    document["extraction"]["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|entity| entity["id"].as_str())
        .collect()
}

#[test]
fn a_nested_project_s_paths_are_relative_to_it_and_its_extractors_run_there() {
    let repo = repository(Some("package.json"));
    let root = repo.path();
    let app = root.join("packages/app");
    fs::create_dir_all(app.join("src")).unwrap();
    fs::create_dir_all(root.join("packages/shared")).unwrap();
    fs::write(app.join("src/index.ts"), "export {}\n").unwrap();
    fs::write(app.join("package.json"), "{}\n").unwrap();
    fs::write(root.join("packages/shared/README.md"), "shared\n").unwrap();
    // A starter extractor, written by init with paths relative to the project.
    succeed(cli(root, &["--root", "packages/app", "init", "tool", "--language", "node"]));
    let tool: Value = serde_json::from_str(&fs::read_to_string(app.join(".github/projections/tool/projection.json")).unwrap()).unwrap();
    assert_eq!(
        tool["extractor"]["command"],
        json!(["node", ".github/projections/tool/extract.mjs"])
    );
    assert_eq!(tool["extractor"]["sources"], json!([".github/projections/tool/extract.mjs"]));
    // An extractor that reports where it runs and what its request says.
    fs::create_dir_all(app.join(".github/projections/probe")).unwrap();
    fs::write(
        app.join(".github/projections/probe/extract.mjs"),
        r#"import {readFileSync, realpathSync} from 'node:fs'
import {relative, sep} from 'node:path'
const request = JSON.parse(readFileSync(0, 'utf8'))
const cwd = relative(realpathSync(request.repository.root), realpathSync(process.cwd())).split(sep).join('/')
const data = {cwd, project: request.repository.project, scope: request.repository.scope ?? []}
process.stdout.write(JSON.stringify({protocolVersion: 0, schema: 'graph/v0', relationships: [],
  entities: [{id: 'probe', kind: 'probe', label: 'probe', data}]}))
"#,
    )
    .unwrap();
    let probe = |id: &str, scope: Option<Value>| {
        let mut definition = json!({"id": id, "renderer": "graph", "extractor": {
            "command": ["node", ".github/projections/probe/extract.mjs"],
            "sources": [".github/projections/probe/extract.mjs"]}});
        if let Some(scope) = scope {
            definition["execution"] = json!({"scope": scope});
        }
        fs::write(app.join(format!(".github/projections/{id}.json")), definition.to_string()).unwrap();
    };
    probe("probe", None);
    // A nested project reads outside itself only by widening its scope.
    probe("wide", Some(json!([".", "../shared"])));
    // A path that leaves the repository is refused, naming the field.
    let escape = json!({"id": "escape", "renderer": "graph",
        "extractor": {"command": ["node", "x.mjs"], "sources": [format!("{}outside", "../".repeat(3))]}});
    fs::write(app.join(".github/projections/escape.json"), escape.to_string()).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let data = |id: &str| -> Value {
        let shown: Value = serde_json::from_str(&succeed(cli(&app, &["show", "-p", id, "--trust", "--json"]))).unwrap();
        shown["extraction"]["entities"][0]["data"].clone()
    };
    assert_eq!(
        data("probe"),
        json!({"cwd": "packages/app", "project": "packages/app", "scope": ["packages/app"]})
    );
    assert_eq!(data("wide")["scope"], json!(["packages/app", "packages/shared"]));
    // A commit that isn't checked out runs in a copy (or workspace), from the project there too.
    let first = String::from_utf8(
        Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(root)
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    fs::write(app.join("src/other.ts"), "export {}\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "More"]);
    let shown: Value = serde_json::from_str(&succeed(cli(&app, &["show", first.trim(), "-p", "probe", "--trust", "--json"]))).unwrap();
    let data = &shown["extraction"]["entities"][0]["data"];
    assert_eq!(
        (&data["cwd"], &data["project"]),
        (&json!("packages/app"), &json!("packages/app")),
        "{shown}"
    );
    let output = cli(&app, &["list", "--json"]);
    assert!(!output.status.success());
    let listed: Value = serde_json::from_slice(&output.stdout).unwrap();
    let invalid = &listed["invalid"][0];
    assert_eq!(invalid["id"], "escape");
    let message = invalid["diagnostics"][0]["message"].as_str().unwrap();
    assert!(message.contains("leaves the repository"), "{message}");
    assert_eq!(invalid["diagnostics"][0]["pointer"], "/extractor/sources/0");
    // The starter describes the project's directories.
    let starter: Value = serde_json::from_str(&succeed(cli(&app, &["show", "-p", "tool", "--trust", "--json"]))).unwrap();
    assert_eq!(entity_ids(&starter), ["directory:src"]);
}

#[test]
fn definitions_in_two_projects_with_the_same_paths_do_not_share_cached_extractions() {
    let repo = repository(None);
    let root = repo.path();
    for (project, file) in [("a", "one.ts"), ("b", "two.ts")] {
        let directory = root.join(project);
        fs::create_dir_all(directory.join(".projections")).unwrap();
        fs::create_dir_all(directory.join("src")).unwrap();
        fs::write(directory.join("src").join(file), "export {}\n").unwrap();
        fs::write(
            directory.join(".projections/map.json"),
            r#"{"id":"map","extractor":"repository-map","renderer":"file-packing"}"#,
        )
        .unwrap();
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let cache = root.join(".git/test-cache");
    let show = |project: &str, reference: &str| -> Vec<String> {
        let output = crate::support::projections()
            .args(["show", reference, "-p", "map", "--json"])
            .current_dir(root.join(project))
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PROJECTIONS_CACHE_DIR", &cache)
            .output()
            .unwrap();
        let shown: Value = serde_json::from_str(&succeed(output)).unwrap();
        entity_ids(&shown).into_iter().map(str::to_owned).collect()
    };
    for reference in ["working-tree", "HEAD"] {
        let a = show("a", reference);
        let b = show("b", reference);
        assert!(
            a.iter().any(|id| id.ends_with("src/one.ts")) && !a.iter().any(|id| id.contains("two")),
            "{a:?}"
        );
        assert!(
            b.iter().any(|id| id.ends_with("src/two.ts")) && !b.iter().any(|id| id.contains("one")),
            "{b:?}"
        );
    }
}

#[test]
fn a_package_manifest_or_lockfile_among_the_definitions_says_to_move_it_into_a_subfolder() {
    let repo = repository(None);
    let root = repo.path();
    let definitions = root.join(".github/projections");
    fs::create_dir_all(&definitions).unwrap();
    fs::write(
        definitions.join("map.json"),
        r#"{"id":"map","extractor":"repository-map","renderer":"file-packing"}"#,
    )
    .unwrap();
    fs::write(
        definitions.join("package.json"),
        r#"{"type":"module","devDependencies":{"typescript":"^5"}}"#,
    )
    .unwrap();
    fs::write(
        definitions.join("package-lock.json"),
        r#"{"name":"x","lockfileVersion":3,"packages":{}}"#,
    )
    .unwrap();
    // A definition with a stray field gets the field's own diagnostic, not the advice to move it.
    fs::write(
        definitions.join("stray.json"),
        r#"{"id":"stray","extractor":"repository-map","renderer":"file-packing","lockfileVersion":3}"#,
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let output = cli(root, &["list", "--json"]);
    let listed: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(listed["projections"][0]["id"], "map");
    let messages: Vec<&str> = listed["invalid"]
        .as_array()
        .unwrap()
        .iter()
        .map(|invalid| invalid["diagnostics"][0]["message"].as_str().unwrap())
        .collect();
    assert_eq!(messages.len(), 3, "{listed}");
    assert!(
        messages
            .iter()
            .any(|message| message.contains("lockfileVersion") && !message.contains("subfolder")),
        "{messages:?}"
    );
    assert!(
        messages
            .iter()
            .any(|message| message.starts_with("This looks like an npm lockfile")),
        "{messages:?}"
    );
    assert!(
        messages
            .iter()
            .any(|message| message.starts_with("This looks like an npm package manifest")),
        "{messages:?}"
    );
    let moved = messages
        .iter()
        .filter(|message| message.contains("into a subfolder such as .github/projections/<projection>/"))
        .count();
    assert_eq!(moved, 2, "{messages:?}");
}

/// An npm package `web` at `version` depending on `a`, which pulls in `b` at `transitive` and `b` each of `extra`.
fn npm_workspace(root: &Path, version: &str, transitive: &str, extra: &[&str]) {
    let manifest = json!({"name": "web", "version": version, "dependencies": {"a": "^1.0.0"}});
    fs::write(root.join("package.json"), format!("{manifest:#}\n")).unwrap();
    let mut packages = json!({
        "": {"name": "web", "version": version, "dependencies": {"a": "^1.0.0"}},
        "node_modules/a": {"version": "1.0.0", "dependencies": {"b": format!("^{transitive}")}},
        "node_modules/b": {"version": transitive, "dependencies": {}},
    });
    for name in extra {
        packages["node_modules/b"]["dependencies"][*name] = json!("^0.1.0");
        packages[format!("node_modules/{name}")] = json!({"version": "0.1.0"});
    }
    let lockfile = json!({"name": "web", "version": version, "lockfileVersion": 3, "requires": true, "packages": packages});
    fs::write(root.join("package-lock.json"), format!("{lockfile:#}\n")).unwrap();
}

#[test]
fn a_sweep_discounts_bot_updates_and_lockfile_churn_only_in_dependency_projections() {
    let repo = repository(None);
    let root = repo.path();
    // The same graph twice: as the dependencies explore proposes, which name their version attributes, and as a custom
    // projection that doesn't, whose versions are what it shows (as a projection of releases would be).
    npm_workspace(root, "1.0.0", "2.0.0", &[]);
    let candidates: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let proposed = candidates["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["id"] == "workspace-dependencies")
        .unwrap();
    assert_eq!(
        proposed["definition"]["presentation"]["versionAttributes"],
        json!(["version", "resolved"]),
        "{proposed}"
    );
    let mut deps = proposed["definition"].clone();
    deps["id"] = json!("deps");
    let releases = json!({"id": "releases", "title": "releases", "extractor": "workspace-dependencies", "renderer": "graph"});
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    for definition in [deps, releases] {
        let id = definition["id"].as_str().unwrap();
        fs::write(root.join(format!(".github/projections/{id}.json")), format!("{definition:#}\n")).unwrap();
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    // Renovate updates the lockfile alone: a transitive package moves and pulls in another.
    npm_workspace(root, "1.0.0", "2.1.0", &["c"]);
    let renovate = "--author=renovate[bot] <29139614+renovate[bot]@users.noreply.github.com>";
    git(root, &["commit", "--quiet", "-am", "Update dependency b to v2.1.0 (#2)", renovate]);
    npm_workspace(root, "1.1.0", "2.1.0", &["c"]);
    git(root, &["commit", "--quiet", "-am", "Release 1.1.0 (#3)"]);
    for number in [4, 5] {
        fs::write(root.join("README.md"), format!("# Web {number}\n")).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Write docs (#{number})")]);
    }

    let swept: Value = serde_json::from_str(&succeed(cli(
        root,
        &["explore", "--sweep", "--json", "-p", "deps", "-p", "releases"],
    )))
    .unwrap();
    assert_eq!(swept["botChanges"], 1, "{swept}");
    let changes = swept["changes"].as_array().unwrap();
    let bumped = changes.iter().find(|change| change["number"] == 2).unwrap();
    assert_eq!((&bumped["bot"], &bumped["author"]), (&json!(true), &json!("renovate[bot]")));
    let release = changes.iter().find(|change| change["number"] == 3).unwrap();
    assert_eq!(release["bot"], false);
    let cell = |projection: &str, change: &Value| {
        swept["cells"]
            .as_array()
            .unwrap()
            .iter()
            .find(|cell| cell["projection"] == projection && cell["after"] == change["after"])
            .unwrap()
            .clone()
    };
    // As dependencies, the lockfile churn and the release only moved versions: it's quiet.
    assert_eq!(
        (&cell("deps", bumped)["versionOnly"], &cell("deps", bumped)["bot"]),
        (&json!(true), &json!(true))
    );
    assert_eq!(cell("deps", release)["versionOnly"], true);
    let row = |id: &str| {
        swept["projections"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["projection"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!((&row("deps")["signal"], &row("deps")["versionOnly"]), (&json!("quiet"), &json!(2)));
    // The custom projection shows those versions: the release is a change, and it isn't degraded to quiet.
    assert_eq!(cell("releases", release)["status"], "changed");
    assert!(cell("releases", release)["versionOnly"].is_null(), "{swept}");
    assert_eq!((&row("releases")["changed"], &row("releases")["bots"]), (&json!(2), &json!(1)));
    assert_ne!(row("releases")["signal"], "quiet", "{swept}");

    let text = succeed(cli(root, &["explore", "--sweep", "-p", "deps", "-p", "releases"]));
    // Each samples #2 and #3, and checks its relevance hints on one of the README changes.
    assert!(text.contains("1 of 3 changes was a bot update"), "{text}");
    assert!(text.contains("#2 (") && text.contains(", bot update)"), "{text}");
}

/// A bump in `swept_repository`'s schema, as a bot's regenerating it would make, for a change the sweep samples.
fn bump_schema(root: &Path) {
    let schema = fs::read_to_string(root.join("prisma/schema.prisma")).unwrap();
    fs::write(root.join("prisma/schema.prisma"), format!("// Generated by b 2.1.0\n{schema}")).unwrap();
}

#[test]
fn a_merged_pull_request_is_a_bot_change_by_its_author_not_its_merger() {
    let repo = swept_repository();
    let root = repo.path();
    git(root, &["checkout", "--quiet", "-b", "bump"]);
    // It touches the schema, so the sweep samples it: people's changes come first only among those outside its hints.
    bump_schema(root);
    let dependabot = "--author=dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>";
    git(root, &["commit", "--quiet", "-am", "Bump b from 2.0.0 to 2.1.0", dependabot]);
    git(root, &["checkout", "--quiet", "-"]);
    git(
        root,
        &[
            "merge",
            "--quiet",
            "--no-ff",
            "bump",
            "-m",
            "Merge pull request #9 from acme/bump",
            "-m",
            "Bump b",
        ],
    );
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "prisma-schema"]))).unwrap();
    let bots: Vec<_> = swept["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| (change["number"].clone(), change["bot"].clone()))
        .collect();
    // #9 and #7 touch the schema; #8, a person's, is the one change outside its relevance hints it checks them on.
    assert_eq!(bots, [(json!(9), json!(true)), (json!(8), json!(false)), (json!(7), json!(false))]);
    assert_eq!(swept["changes"][0]["author"], "dependabot[bot]");
    assert_eq!(swept["botChanges"], 1);
}

#[test]
fn a_merged_bot_branch_is_a_bot_change_though_a_maintainer_updated_it() {
    let repo = swept_repository();
    let root = repo.path();
    let branch = "dependabot/npm_and_yarn/b-2.1.0";
    git(root, &["checkout", "--quiet", "-b", branch]);
    bump_schema(root);
    let dependabot = "--author=dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>";
    git(root, &["commit", "--quiet", "-am", "Bump b from 2.0.0 to 2.1.0", dependabot]);
    // A maintainer fixed up the bump on Dependabot's branch, so its head commit is theirs.
    fs::write(root.join("README.md"), "# Docs, bumped and fixed\n").unwrap();
    git(
        root,
        &["commit", "--quiet", "-am", "Fix the bump", "--author=Claire <claire@example.com>"],
    );
    git(root, &["checkout", "--quiet", "-"]);
    let subject = format!("Merge pull request #9 from acme/{branch}");
    git(root, &["merge", "--quiet", "--no-ff", branch, "-m", &subject, "-m", "Bump b"]);
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "prisma-schema"]))).unwrap();
    assert_eq!(
        (&swept["changes"][0]["number"], &swept["changes"][0]["bot"]),
        (&json!(9), &json!(true))
    );
    assert_eq!(swept["changes"][0]["author"], "Claire");
    assert_eq!(swept["botChanges"], 1);
}

#[cfg(unix)]
#[test]
fn doctor_and_explore_report_a_program_an_extractor_runs_that_isnt_on_path() {
    use std::os::unix::fs::PermissionsExt;
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("infra")).unwrap();
    fs::write(root.join("infra/providers.tf"), "provider \"aws\" {\n  region = \"us-east-1\"\n}\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    succeed(cli(root, &["adopt", "terraform-infrastructure", "--bookmarks", "0"]));
    // Only git on PATH.
    let bin = tempfile::tempdir().unwrap();
    let found = String::from_utf8(Command::new("sh").args(["-c", "command -v git"]).output().unwrap().stdout).unwrap();
    std::os::unix::fs::symlink(found.trim(), bin.path().join("git")).unwrap();
    let run = |args: &[&str]| -> (Value, String) {
        let output = crate::support::projections()
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PATH", bin.path())
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout).into_owned();
        (serde_json::from_str(&text).unwrap_or(Value::Null), text)
    };
    let missing = "terraform isn't on PATH, and terraform-infrastructure runs it: install Terraform";

    let (doctor, _) = run(&["doctor", "--json", "-p", "terraform-infrastructure"]);
    assert_eq!(doctor["ok"], false, "{doctor}");
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    let said: Vec<&Value> = items
        .iter()
        .filter(|item| item["message"].as_str().is_some_and(|message| message.contains(missing)))
        .collect();
    assert_eq!(said.len(), 1, "said once: {items:?}");
    assert_eq!(said[0]["status"], "fail");
    assert_eq!(said[0]["title"], "Extractor tools");
    let (_, text) = run(&["doctor", "-p", "terraform-infrastructure"]);
    assert!(text.contains("Something this checkout needs is missing"), "{text}");

    let (listed, _) = run(&["explore", "--list", "--json"]);
    let proposal = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["extractor"] == "terraform-infrastructure")
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(proposal["definition"]["inputs"]["directory"], "infra", "{proposal}");
    let needs = proposal["needs"].as_array().unwrap();
    assert!(
        needs
            .iter()
            .any(|need| need["kind"] == "install" && need["message"].as_str().unwrap().contains(missing)),
        "{needs:?}"
    );

    // With a terraform on PATH, neither says it.
    let terraform = bin.path().join("terraform");
    fs::write(&terraform, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&terraform, fs::Permissions::from_mode(0o755)).unwrap();
    let (doctor, _) = run(&["doctor", "--json", "-p", "terraform-infrastructure"]);
    assert!(!doctor.to_string().contains("terraform isn't on PATH"), "{doctor}");
    let (listed, _) = run(&["explore", "--list", "--json"]);
    assert!(!listed.to_string().contains("terraform isn't on PATH"), "{listed}");
}

#[test]
fn doctor_reports_the_configuration_an_adopted_definition_still_needs() {
    let repo = repository(None);
    let root = repo.path();
    // Two root configurations: which to plan is the user's to choose.
    fs::create_dir_all(root.join("infra")).unwrap();
    fs::write(root.join("infra/providers.tf"), "provider \"aws\" {\n  region = \"us-east-1\"\n}\n").unwrap();
    fs::create_dir_all(root.join("prod")).unwrap();
    fs::write(root.join("prod/backend.tf"), "terraform {\n  backend \"s3\" {}\n}\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    succeed(cli(root, &["adopt", "terraform-infrastructure", "--bookmarks", "0"]));
    let need = "several root configurations (infra, prod): set inputs.directory";
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    assert!(listed.to_string().contains(need), "explore says it: {listed}");

    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "terraform-infrastructure"]).stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap();
    let found = items
        .iter()
        .find(|item| item["title"] == "Needs configuration")
        .unwrap_or_else(|| panic!("{items:?}"));
    assert_eq!(found["status"], "warn");
    assert!(found["message"].as_str().unwrap().contains(need), "{found}");
    let text = String::from_utf8(cli(root, &["doctor", "-p", "terraform-infrastructure"]).stdout).unwrap();
    assert!(!text.contains("Nothing is missing."), "{text}");

    // Once it says which to plan, it no longer reads as proposed, and doctor says nothing of it.
    let file = root.join(".github/projections/terraform-infrastructure/projection.json");
    let mut definition: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    definition["inputs"]["directory"] = json!("infra");
    fs::write(&file, definition.to_string()).unwrap();
    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "terraform-infrastructure"]).stdout).unwrap();
    assert!(!doctor.to_string().contains(need), "{doctor}");
}

/// An install the working tree alone has (TypeScript 6's compiler API beside TypeScript 7, added but not committed) is
/// still needed: every revision a comparison reads installs its own packages from what its commit's lockfile locks.
#[test]
fn explore_and_doctor_keep_an_install_only_the_working_tree_has() {
    let repo = repository(None);
    let root = repo.path();
    let manifest = |dependencies: &str| format!(r#"{{"name": "app", "types": "./index.ts", "devDependencies": {{{dependencies}}}}}"#);
    let lockfile = |entries: &[(&str, &str)]| {
        let mut text = "lockfileVersion: '9.0'\nimporters:\n  .:\n    devDependencies:\n".to_owned();
        for (package, version) in entries {
            text.push_str(&format!(
                "      '{package}':\n        specifier: ^{version}\n        version: {version}\n"
            ));
        }
        text
    };
    fs::write(root.join("package.json"), manifest(r#""typescript": "^7.0.1""#)).unwrap();
    fs::write(root.join("pnpm-lock.yaml"), lockfile(&[("typescript", "7.0.1")])).unwrap();
    fs::write(root.join("tsconfig.json"), "{}").unwrap();
    fs::write(root.join("index.ts"), "export const app = 1;\n").unwrap();
    fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "TypeScript 7"]);
    // Then, in the working tree only, the TypeScript 6 API is added beside it and installed.
    fs::write(
        root.join("package.json"),
        manifest(r#""typescript": "^7.0.1", "@typescript/typescript6": "^6.0.2""#),
    )
    .unwrap();
    fs::write(
        root.join("pnpm-lock.yaml"),
        lockfile(&[("typescript", "7.0.1"), ("@typescript/typescript6", "6.0.2")]),
    )
    .unwrap();
    for (package, version) in [("typescript", "7.0.1"), ("@typescript/typescript6", "6.0.2")] {
        let directory = root.join("node_modules").join(package);
        fs::create_dir_all(&directory).unwrap();
        fs::write(
            directory.join("package.json"),
            format!(r#"{{"name": "{package}", "version": "{version}"}}"#),
        )
        .unwrap();
    }
    let note = "this working tree has the install, but the last commit doesn't";
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    assert!(listed.to_string().contains(note), "explore says it: {listed}");

    succeed(cli(root, &["adopt", "typescript-public-api-app", "--bookmarks", "0"]));
    let needs = || -> Vec<Value> {
        let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json", "-p", "typescript-public-api-app"]).stdout).unwrap();
        doctor["projections"][0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["title"] == "Needs an install")
            .cloned()
            .collect()
    };
    let found = needs();
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["status"], "fail");
    assert!(found[0]["message"].as_str().unwrap().contains(note), "{found:?}");

    // The manifest committed without its lockfile installs nothing new: a revision's frozen install reads the lockfile.
    git(root, &["add", "package.json"]);
    git(root, &["commit", "--quiet", "-m", "TypeScript 6 API, without its lockfile"]);
    assert_eq!(needs().len(), 1);
    // Committed with its lockfile, the revisions from then on install it, and nothing reads as missing from it.
    git(root, &["add", "pnpm-lock.yaml"]);
    git(root, &["commit", "--quiet", "-m", "Lock the TypeScript 6 API"]);
    assert_eq!(needs(), Vec::<Value>::new());
}

#[test]
fn a_sweep_row_that_failed_before_any_change_has_the_failed_signal() {
    let repo = swept_repository();
    let root = repo.path();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    fs::write(
        root.join(".github/projections/broken.json"),
        r#"{"id": "broken", "extractor": "repository-map", "renderer": 5}"#,
    )
    .unwrap();
    let swept: Value =
        serde_json::from_slice(&cli(root, &["explore", "--sweep", "--json", "-p", "prisma-schema", "-p", "broken"]).stdout).unwrap();
    let rows = swept["projections"].as_array().unwrap();
    let broken = rows.iter().find(|row| row["projection"] == "broken").unwrap();
    assert_eq!(
        (&broken["status"], &broken["signal"]),
        (&json!("failed"), &json!("failed")),
        "{broken}"
    );
    let text = String::from_utf8(cli(root, &["explore", "--sweep", "-p", "prisma-schema", "-p", "broken"]).stdout).unwrap();
    assert!(text.contains("Failed before sweeping any change: broken."), "{text}");
}

/// Commits a change to the prisma schema in `root`, dated `seconds` since the Unix epoch.
fn commit_at(root: &Path, seconds: u64, model: &str) {
    let schema = root.join("prisma/schema.prisma");
    let mut text = if schema.exists() {
        fs::read_to_string(&schema).unwrap()
    } else {
        String::new()
    };
    text.push_str(&format!("model {model} {{\n  id Int @id\n}}\n"));
    fs::create_dir_all(schema.parent().unwrap()).unwrap();
    fs::write(&schema, text).unwrap();
    git(root, &["add", "-A"]);
    let date = format!("@{seconds} +0000");
    let output = Command::new("git")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "-m",
        ])
        .arg(format!("Add {model}"))
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_AUTHOR_DATE", &date)
        .env("GIT_COMMITTER_DATE", &date)
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

#[test]
fn adopt_after_a_window_sweep_reuses_its_very_changes_though_the_window_moved_on() {
    let repo = repository(None);
    let root = repo.path();
    let cache = tempfile::tempdir().unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let month = 30 * 24 * 60 * 60;
    commit_at(root, now - month - 3600, "Start");
    // The oldest change in the window leaves it seconds after the sweep: a window resolved again would hold one fewer
    // change, and spread its picks differently.
    commit_at(root, now - month + 20, "Leaving");
    for (index, model) in ["B", "C", "D", "E", "F"].iter().enumerate() {
        commit_at(root, now - 3600 * (5 - index as u64), model);
    }
    let run = |args: &[&str]| {
        crate::support::projections()
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PROJECTIONS_CACHE_DIR", cache.path())
            .output()
            .unwrap()
    };
    let swept: Value = serde_json::from_str(&succeed(run(&[
        "explore",
        "--sweep",
        "--json",
        "--since",
        "30d",
        "--last",
        "3",
        "-p",
        "prisma-schema",
    ])))
    .unwrap();
    // The window says where it starts, as resolved.
    let window = swept["notes"].to_string();
    assert!(
        window.contains("Each projection sampled up to 3 of the 6 changes since 20"),
        "{window}"
    );
    assert!(window.contains("Z (--since 30d)"), "{window}");
    std::thread::sleep(std::time::Duration::from_secs(
        (now + 22).saturating_sub(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs(),
        ),
    ));
    let reused = "Reused the latest `explore --sweep` results for prisma-schema on all 3 changes, extracting nothing again";
    // Twice: a dry run changes nothing a later adopt reuses. The sweep's own --since, however it is written, means
    // the same changes: resolved again, the window would hold 5 changes and spread 3 differently.
    for since in [None, None, Some("30d"), Some("30 days")] {
        let mut args = vec!["adopt", "prisma-schema", "--dry-run", "--json"];
        args.extend(since.map(|since| ["--since", since]).into_iter().flatten());
        let output = run(&args);
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
        let notes = adopted["notes"].to_string();
        assert!(notes.contains(reused), "{since:?}: {notes}");
        assert!(
            notes.contains("Bookmarks are from the 3 changes the latest sweep swept, since 20")
                && notes.contains("(--since 30d, resolved when it swept)"),
            "{since:?}: {notes}"
        );
        // Nothing was swept, so there is no progress to report.
        assert!(!stderr.contains("Swept "), "{since:?}: {stderr}");
    }
    // Another window is resolved now: its 5 changes, the 3 the sweep didn't cover swept.
    let adopted: Value = serde_json::from_str(&succeed(run(&["adopt", "prisma-schema", "--dry-run", "--json", "--since", "29d"]))).unwrap();
    let notes = adopted["notes"].to_string();
    assert!(notes.contains("Bookmarks are from 5 changes since 20"), "{notes}");
    assert!(notes.contains("on 2 of 5 changes, and swept the other 3"), "{notes}");
    // So is the sweep's own once HEAD has moved.
    commit_at(root, now, "G");
    let adopted: Value = serde_json::from_str(&succeed(run(&["adopt", "prisma-schema", "--dry-run", "--json", "--since", "30d"]))).unwrap();
    let notes = adopted["notes"].to_string();
    assert!(notes.contains("Bookmarks are from 6 changes since 20"), "{notes}");
}

/// A Gemfile.lock locking Rails on `ruby`.
fn gemfile_lock(ruby: &str) -> String {
    format!(
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.3)\n\nPLATFORMS\n  ruby\n\nDEPENDENCIES\n  rails\n\nRUBY VERSION\n   ruby {ruby}\n\nBUNDLED WITH\n   2.5.16\n"
    )
}

/// A change to Bundler's Ruby, patchlevel and all, only moves a version: the sweep doesn't count it, and adopt doesn't
/// bookmark it.
#[test]
fn a_ruby_patchlevel_bump_is_only_a_version() {
    let repo = repository(None);
    let root = repo.path();
    fs::write(root.join("Gemfile"), "source \"https://rubygems.org\"\ngem \"rails\"\n").unwrap();
    fs::write(root.join("Gemfile.lock"), gemfile_lock("3.4.4p34")).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(root.join("Gemfile.lock"), gemfile_lock("3.4.13p195")).unwrap();
    git(root, &["commit", "--quiet", "-am", "Upgrade Ruby (#2)"]);
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "bundler-dependencies"]))).unwrap();
    let cell = &swept["cells"][0];
    assert_eq!(
        (cell["status"].as_str(), cell["versionOnly"].as_bool()),
        (Some("changed"), Some(true)),
        "{swept}"
    );
    assert_eq!(swept["projections"][0]["changed"], 0, "{swept}");
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "bundler-dependencies", "--dry-run", "--json"]))).unwrap();
    assert_eq!(adopted["bookmarked"], json!([]), "{adopted}");
    assert!(
        adopted["notes"].to_string().contains(
            "bundler-dependencies only moved versions in the last 1 changes (a dependency or action bump), so nothing was bookmarked"
        ),
        "{adopted}"
    );
}

/// A Gemfile.lock locking widget-rails at `rails`, which requires widget by `requirement`, at `widget`.
fn gem_bump_lock(rails: &str, requirement: &str, widget: &str) -> String {
    format!(
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    widget ({widget})\n    widget-rails ({rails})\n      widget ({requirement})\n\nPLATFORMS\n  ruby\n\nDEPENDENCIES\n  widget-rails\n\nBUNDLED WITH\n   2.5.16\n"
    )
}

/// A one-gem bump that only rewrites Gemfile.lock, where the bumped gem's requirement on another gains a lower bound,
/// only moves versions: the sweep doesn't count it, and adopt doesn't bookmark it.
#[test]
fn a_gem_bump_that_tightens_a_lockfile_requirement_is_only_a_version() {
    let repo = repository(None);
    let root = repo.path();
    fs::write(root.join("Gemfile"), "source \"https://rubygems.org\"\ngem \"widget-rails\"\n").unwrap();
    fs::write(root.join("Gemfile.lock"), gem_bump_lock("0.2.9", "~> 0.1", "0.1.13")).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(root.join("Gemfile.lock"), gem_bump_lock("0.2.10", "~> 0.1, >= 0.1.14", "0.1.14")).unwrap();
    git(root, &["commit", "--quiet", "-am", "Bump widget-rails from 0.2.9 to 0.2.10 (#2)"]);
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "bundler-dependencies"]))).unwrap();
    let cell = &swept["cells"][0];
    assert_eq!(
        (cell["status"].as_str(), cell["versionOnly"].as_bool()),
        (Some("changed"), Some(true)),
        "{swept}"
    );
    assert_eq!(swept["projections"][0]["changed"], 0, "{swept}");
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "bundler-dependencies", "--dry-run", "--json"]))).unwrap();
    assert_eq!(adopted["bookmarked"], json!([]), "{adopted}");
}

/// A Composer application's manifest and lockfile requiring Monolog by `requirement`, locked at `monolog` with psr/log at
/// `log`; each locked package pins a commit that moves with its version.
fn composer_files(requirement: &str, monolog: &str, log: &str) -> (String, String) {
    let reference = |version: &str| format!("{:0<40}", version.replace('.', ""));
    let package = |name: &str, version: &str, require: Value| json!({"name": name, "version": version, "source": {"type": "git", "url": format!("https://github.com/{name}.git"), "reference": reference(version)}, "require": require, "type": "library"});
    let manifest = json!({"name": "acme/app", "type": "project", "require": {"php": "^8.2", "monolog/monolog": requirement}});
    let lockfile = json!({
        "content-hash": reference(monolog),
        "packages": [
            package("monolog/monolog", monolog, json!({"php": ">=8.1", "psr/log": "^2.0 || ^3.0"})),
            package("psr/log", log, json!({"php": ">=8.0.0"})),
        ],
        "packages-dev": [],
        "platform": {"php": "^8.2"},
        "plugin-api-version": "2.6.0",
    });
    (
        serde_json::to_string_pretty(&manifest).unwrap(),
        serde_json::to_string_pretty(&lockfile).unwrap(),
    )
}

/// Explore proposes composer-dependencies for a PHP application, and a Dependabot-style Composer bump (a constraint
/// raised in composer.json, versions and commits moved in composer.lock) only moves versions: the sweep doesn't count
/// it, and adopt doesn't bookmark it.
#[test]
fn a_composer_bump_is_only_a_version() {
    let repo = repository(None);
    let root = repo.path();
    let write = |(manifest, lockfile): (String, String)| {
        fs::write(root.join("composer.json"), manifest).unwrap();
        fs::write(root.join("composer.lock"), lockfile).unwrap();
    };
    write(composer_files("^3.5", "3.5.0", "3.0.0"));
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let proposed = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["id"] == "composer-dependencies")
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(proposed["basis"]["examples"], json!(["composer.json"]), "{proposed}");
    write(composer_files("^3.8", "3.8.1", "3.0.2"));
    git(root, &["commit", "--quiet", "-am", "Bump monolog/monolog from 3.5.0 to 3.8.1 (#2)"]);
    let swept: Value = serde_json::from_str(&succeed(cli(
        root,
        &["explore", "--sweep", "--json", "-p", "composer-dependencies"],
    )))
    .unwrap();
    let cell = &swept["cells"][0];
    assert_eq!(
        (cell["status"].as_str(), cell["versionOnly"].as_bool()),
        (Some("changed"), Some(true)),
        "{swept}"
    );
    assert_eq!(swept["projections"][0]["changed"], 0, "{swept}");
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "composer-dependencies", "--dry-run", "--json"]))).unwrap();
    assert_eq!(adopted["bookmarked"], json!([]), "{adopted}");
}

/// A CI workflow whose build job uses actions/cache at `first`, then actions/checkout at `checkout`, then actions/cache
/// again at `second`.
fn cache_workflow(first: &str, second: &str, checkout: &str) -> String {
    format!(
        "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/cache@{first}\n      - uses: actions/checkout@{checkout}\n      - run: make\n      - uses: actions/cache@{second}\n"
    )
}

/// An action bump that unifies a job's mixed refs to one action (`v5` and `v6` to `v6`) only moves versions, though the
/// job's steps tally one entry per ref: the sweep doesn't count it. A step added in the same job still counts.
#[test]
fn an_action_bump_that_unifies_mixed_refs_is_only_a_version() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    let workflow = root.join(".github/workflows/ci.yml");
    fs::write(&workflow, cache_workflow("v5", "v6", "v4")).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(&workflow, cache_workflow("v6", "v6", "v4")).unwrap();
    git(root, &["commit", "--quiet", "-am", "Bump actions/cache from 5 to 6 (#2)"]);
    fs::write(&workflow, cache_workflow("v6", "v6", "v5") + "      - run: make test\n").unwrap();
    git(root, &["commit", "--quiet", "-am", "Test too"]);
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json"]))).unwrap();
    let projection = swept["projections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|projection| {
            projection["projection"]
                .as_str()
                .is_some_and(|id| id.starts_with("github-actions-jobs"))
        })
        .unwrap_or_else(|| panic!("{swept}"));
    assert_eq!(projection["versionOnly"], 1, "{swept}");
    assert_eq!(projection["changed"], 1, "{swept}");
}

/// Runs `args` in `root`, sends `signal` once its stderr says it swept its first change, and returns its output.
#[cfg(unix)]
fn signalled_midway(root: &Path, args: &[&str], signal: i32) -> Output {
    use std::io::{BufRead, BufReader, Read};
    let mut child = crate::support::projections()
        .args(args)
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut stderr = BufReader::new(child.stderr.take().unwrap());
    let mut said = String::new();
    loop {
        let mut line = String::new();
        assert!(
            stderr.read_line(&mut line).unwrap() > 0,
            "it ended before sweeping a change: {said}"
        );
        said.push_str(&line);
        if line.starts_with("Swept 1 of ") {
            break;
        }
    }
    assert_eq!(unsafe { libc::kill(child.id() as i32, signal) }, 0);
    stderr.read_to_string(&mut said).unwrap();
    let mut output = child.wait_with_output().unwrap();
    output.stderr = said.into_bytes();
    output
}

/// An adopt stopped partway through its sweep concludes nothing and writes nothing, and says how far it got.
#[test]
#[cfg(unix)]
fn an_interrupted_adopt_concludes_nothing_and_writes_nothing() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let mut schema = "model User {\n  id Int @id\n}\n".to_owned();
    fs::write(root.join("prisma/schema.prisma"), &schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    for number in 1..=20 {
        schema.push_str(&format!("model M{number} {{\n  id Int @id\n}}\n"));
        fs::write(root.join("prisma/schema.prisma"), &schema).unwrap();
        git(root, &["commit", "--quiet", "-am", &format!("Add M{number} (#{number})")]);
    }
    let output = signalled_midway(root, &["adopt", "prisma-schema"], libc::SIGTERM);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(143), "{stderr}");
    let interrupted = regex::Regex::new(r"projections: Interrupted after \d+ of 20 changes, so nothing was adopted or bookmarked").unwrap();
    assert!(interrupted.is_match(&stderr), "{stderr}");
    assert!(!stderr.contains("showed no change"), "{stderr}");
    assert!(output.stdout.is_empty(), "{}", String::from_utf8_lossy(&output.stdout));
    assert!(!root.join(".github/projections/prisma-schema/projection.json").exists());
    assert!(!root.join(".projections-bookmarks.json").exists());
    // So adopting again isn't refused as already adopted: it finishes, with its bookmarks.
    let adopted: Value = serde_json::from_str(&succeed(cli(root, &["adopt", "prisma-schema", "--json"]))).unwrap();
    assert_eq!(adopted["adopted"], json!(["prisma-schema"]), "{adopted}");
    assert!(root.join(".github/projections/prisma-schema/projection.json").exists());
    let bookmarks = fs::read_to_string(root.join(".projections-bookmarks.json")).unwrap();
    assert!(bookmarks.contains("prisma-schema-pr-"), "{bookmarks}");
}

/// A sweep stopped partway concludes nothing: no signals or advice, and the interrupt's exit status.
#[test]
#[cfg(unix)]
fn an_interrupted_sweep_concludes_nothing() {
    let extraction =
        r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
    let script = format!("sleep 1; printf '%s' '{extraction}'");
    let repo = scripted_repository(&[("slow", &script)], 5, None);
    let output = signalled_midway(
        repo.path(),
        &["explore", "--sweep", "--trust", "--concurrency", "1", "--last", "5", "-p", "slow"],
        libc::SIGINT,
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(130), "{stderr}");
    let interrupted = regex::Regex::new(r"projections: Interrupted after \d of 5 changes, so the sweep concludes nothing").unwrap();
    assert!(interrupted.is_match(&stderr), "{stderr}");
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(!stdout.contains("Swept 5 recent changes") && !stdout.contains("quiet"), "{stdout}");
}

/// A sweep stopped partway, or one of another projection, doesn't change the range adopt looks for a projection's
/// bookmarks across: that of the latest sweep that concluded with it.
#[test]
#[cfg(unix)]
fn adopt_looks_across_the_range_of_the_latest_sweep_that_concluded_with_its_projection() {
    let extraction =
        r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
    let script = format!("sleep 1; printf '%s' '{extraction}'");
    let repo = scripted_repository(&[("slow", &script)], 0, None);
    let root = repo.path();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let mut schema = "model User {\n  id Int @id\n}\n".to_owned();
    for number in 1..=6 {
        schema.push_str(&format!("model M{number} {{\n  id Int @id\n}}\n"));
        fs::write(root.join("prisma/schema.prisma"), &schema).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Add M{number} (#{number})")]);
    }
    succeed(cli(root, &["explore", "--sweep", "--json", "-p", "prisma-schema"]));
    let adopt = || -> Value { serde_json::from_str(&succeed(cli(root, &["adopt", "prisma-schema", "--dry-run", "--json"]))).unwrap() };
    let before = adopt();
    // A sweep of another projection across 5 changes, stopped after the first.
    let output = signalled_midway(
        root,
        &["explore", "--sweep", "--trust", "--concurrency", "1", "--last", "5", "-p", "slow"],
        libc::SIGINT,
    );
    assert_eq!(output.status.code(), Some(130), "{}", String::from_utf8_lossy(&output.stderr));
    assert_eq!(adopt(), before);
    // Concluded, it is the latest sweep of slow, not of prisma-schema.
    succeed(cli(root, &["explore", "--sweep", "--trust", "--last", "1", "-p", "slow"]));
    let after = adopt();
    assert!(!after["notes"].to_string().contains("--last"), "{after}");
    assert_eq!(after, before);
}

/// A workflow with `jobs`, each one step.
fn workflow(jobs: &[&str]) -> String {
    let mut text = "on: push\njobs:\n".to_owned();
    for job in jobs {
        text.push_str(&format!(
            "  {job}:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo {job}\n"
        ));
    }
    text
}

/// Three workflows, then six pull requests, squashed or merged: #1, #3 and #6 add a job to `a`, #4 one to `b`, #2 and
/// #5 only change the README, and none touches `c`.
fn sampled_repository() -> tempfile::TempDir {
    let repo = repository(None);
    let root = repo.path();
    let workflows = root.join(".github/workflows");
    fs::create_dir_all(&workflows).unwrap();
    let mut a = vec!["build"];
    let mut b = vec!["lint"];
    let write = |name: &str, jobs: &[&str]| fs::write(workflows.join(format!("{name}.yml")), workflow(jobs)).unwrap();
    write("a", &a);
    write("b", &b);
    write("c", &["docs"]);
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    // Squashed pull requests, and merged ones (#3, #4): a merge is compared with its first parent.
    for number in 1..=6 {
        let mut change = || match number {
            1 | 3 | 6 => {
                a.push(["", "test", "", "deploy", "", "", "e2e"][number]);
                write("a", &a);
            }
            4 => {
                b.push("fmt");
                write("b", &b);
            }
            _ => fs::write(root.join("README.md"), format!("# {number}\n")).unwrap(),
        };
        if matches!(number, 3 | 4) {
            merge(
                root,
                &format!("change-{number}"),
                number as u32,
                &format!("Change {number}"),
                change,
            );
        } else {
            change();
            git(root, &["add", "-A"]);
            git(root, &["commit", "--quiet", "-m", &format!("Change {number} (#{number})")]);
        }
    }
    repo
}

#[test]
fn each_candidate_sweeps_a_sample_of_the_changes_that_touch_its_files() {
    let repo = sampled_repository();
    let root = repo.path();
    let cache = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        crate::support::projections()
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PROJECTIONS_CACHE_DIR", cache.path())
            .output()
            .unwrap()
    };
    let ids = [
        "-p",
        "github-actions-jobs-a",
        "-p",
        "github-actions-jobs-b",
        "-p",
        "github-actions-jobs-c",
    ];
    let sweep = |format: Option<&str>| {
        let mut args = vec!["explore", "--sweep", "--since", "1d", "--last", "2"];
        args.extend(format);
        args.extend(ids);
        run(&args)
    };
    let swept: Value = serde_json::from_str(&succeed(sweep(Some("--json")))).unwrap();
    assert_eq!(swept["window"], 6, "{swept}");
    let row = |id: &str| {
        swept["projections"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["projection"] == format!("github-actions-jobs-{id}"))
            .unwrap()
            .clone()
    };
    let numbers = |id: &str| -> Vec<u64> {
        let mut numbers: Vec<u64> = swept["cells"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|cell| cell["projection"] == format!("github-actions-jobs-{id}"))
            .map(|cell| {
                let change = swept["changes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|change| change["after"] == cell["after"])
                    .unwrap();
                change["number"].as_u64().unwrap()
            })
            .collect();
        numbers.sort_unstable();
        numbers
    };
    // `a`: 2 of the 3 changes that touch it, spread across them (the newest and the oldest).
    assert_eq!((row("a")["sampled"].as_u64(), row("a")["touching"].as_u64()), (Some(2), Some(3)));
    // And one of the 3 that touch none of its relevance hints (#5, the newest), to check them.
    assert_eq!(row("a")["outsideHints"].as_u64(), Some(1));
    assert_eq!(numbers("a"), [1, 5, 6]);
    // `b`: fewer touch it than --last, so all of them; having swept every one, it is judged: 1 of 6 changes changed it.
    assert_eq!((row("b")["sampled"].as_u64(), row("b")["touching"].as_u64()), (Some(1), Some(1)));
    assert_eq!(numbers("b"), [4, 6]);
    assert_eq!(row("b")["signal"], "rare", "{}", row("b"));
    // `c`: no change touches it, so it is quiet; it is extracted only on one change outside its relevance hints, which
    // checks them and didn't change it.
    assert_eq!((row("c")["sampled"].as_u64(), row("c")["touching"].as_u64()), (Some(0), Some(0)));
    assert_eq!(
        (row("c")["outsideHints"].as_u64(), row("c")["changedOutsideHints"].as_u64()),
        (Some(1), Some(0))
    );
    assert_eq!(row("c")["signal"], "quiet");
    assert_eq!(numbers("c"), [6]);
    // The changes are those some candidate sampled, newest first: #5 only touched the README, and `a` checked its
    // hints on it; #2, which also only touched the README, none sampled.
    let changes: Vec<u64> = swept["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| change["number"].as_u64().unwrap())
        .collect();
    assert_eq!(changes, [6, 5, 4, 1]);
    let notes = swept["notes"].to_string();
    assert!(
        notes.contains("Each projection sampled up to 2 of the 6 changes since 20"),
        "{notes}"
    );

    // In text, each says what it sampled.
    let text = succeed(sweep(None));
    assert!(
        text.contains("  github-actions-jobs-a: changed in 2 of 2 (sampled 2 of 3 touching, 1 outside its relevance hints)"),
        "{text}"
    );
    assert!(
        text.contains("  github-actions-jobs-c: sampled 0 of 0 touching, 1 outside its relevance hints\n"),
        "{text}"
    );
    assert!(
        text.contains("none of these 6 changes touched its relevance hints, and it didn't change on the 1 sampled outside them"),
        "{text}"
    );

    // Streamed, `c` is finished first, after its one change, and every projection line carries its sample.
    let streamed = succeed(sweep(Some("--json-lines")));
    let lines: Vec<Value> = streamed.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(lines[0]["window"], 6);
    let first = lines.iter().find(|line| line["type"] == "projection").unwrap();
    assert_eq!(first["projection"], "github-actions-jobs-c", "{streamed}");
    let finished: Vec<&Value> = lines.iter().filter(|line| line["type"] == "projection").collect();
    assert_eq!(finished.len(), 3, "{streamed}");
    assert!(
        finished.iter().all(|line| line["sampled"].is_u64() && line["touching"].is_u64()),
        "{streamed}"
    );

    // Adopt bookmarks from each candidate's own sample, reusing the sweep's: `a` has #6 and #1, not #3.
    let output = run(&["adopt", "github-actions-jobs-a", "github-actions-jobs-c", "--dry-run", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    let bookmarked = adopted["bookmarked"].to_string();
    assert!(
        bookmarked.contains("github-actions-jobs-a-pr-6") && bookmarked.contains("github-actions-jobs-a-pr-1"),
        "{adopted}"
    );
    assert!(!bookmarked.contains("pr-3"), "{adopted}");
    assert!(!stderr.contains("Swept "), "{stderr}");
    // `c` reads the sweep's check of its relevance hints, in case it changed there.
    let notes = adopted["notes"].to_string();
    assert!(
        notes.contains("github-actions-jobs-c showed no change in the 1 change of the 6 changes since 20")
            && notes.contains("sampled outside its relevance hints, so nothing was bookmarked"),
        "{notes}"
    );
    // Over a range no sweep recorded, it has nothing to sweep, and says so.
    let alone = run(&["adopt", "github-actions-jobs-c", "--dry-run", "--json", "--last", "6"]);
    let stderr = String::from_utf8_lossy(&alone.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(alone)).unwrap();
    let notes = adopted["notes"].to_string();
    assert!(
        notes.contains("github-actions-jobs-c has no bookmarks: none of the last 6 changes touched its files"),
        "{notes}"
    );
    assert!(!stderr.contains("Swept "), "{stderr}");
}

/// A workflow added by one of four changes, the only one touching it: swept on every change that touches it, but on
/// none it could judge, so its signal is unknown, never quiet.
#[test]
fn a_projection_whose_only_change_added_it_is_not_judged() {
    let repo = repository(None);
    let root = repo.path();
    let workflows = root.join(".github/workflows");
    fs::create_dir_all(&workflows).unwrap();
    fs::write(workflows.join("a.yml"), workflow(&["build"])).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    for number in 1..=4 {
        if number == 2 {
            fs::write(workflows.join("d.yml"), workflow(&["check", "lint"])).unwrap();
        } else {
            fs::write(root.join("README.md"), format!("# {number}\n")).unwrap();
        }
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Change {number} (#{number})")]);
    }
    let cache = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        crate::support::projections()
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("PROJECTIONS_CACHE_DIR", cache.path())
            .output()
            .unwrap()
    };
    let sweep = |format: Option<&str>| {
        let mut args = vec!["explore", "--sweep", "--since", "1d", "-p", "github-actions-jobs-d"];
        args.extend(format);
        run(&args)
    };
    let swept: Value = serde_json::from_str(&succeed(sweep(Some("--json")))).unwrap();
    let row = swept["projections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["projection"] == "github-actions-jobs-d")
        .unwrap();
    assert_eq!(
        (&row["sampled"], &row["touching"], &row["presence"]["added"], &row["signal"]),
        (&json!(1), &json!(1), &json!(1), &json!("unknown")),
        "{row}"
    );
    let text = succeed(sweep(None));
    assert!(
        text.contains("what it describes isn't on both sides of any of these changes (added on 1), so it isn't judged"),
        "{text}"
    );
    assert!(!text.contains("Never changed") && !text.contains("never changed"), "{text}");
}
/// revisions, however many another projection's lie between them; and `execution.scope` is what it reads.
#[test]
#[cfg(unix)]
fn a_scoped_projection_stops_on_timeouts_among_its_own_revisions() {
    let repo = repository(None);
    let root = repo.path();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    fs::create_dir_all(root.join("slow")).unwrap();
    fs::write(root.join("slow/a"), "0\n").unwrap();
    let extraction =
        r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
    for (id, wait, scope) in [("slow", "sleep 5; ", Some(json!(["slow"]))), ("fast", "", None)] {
        let mut definition = json!({"id": id, "renderer": "graph", "execution": {"timeoutMs": 300},
            "extractor": {"command": ["/bin/sh", "-c", format!("{wait}printf '%s' '{extraction}'")]}});
        if let Some(scope) = scope {
            definition["execution"]["scope"] = scope;
        }
        fs::write(
            root.join(format!(".github/projections/{id}.json")),
            serde_json::to_vec(&definition).unwrap(),
        )
        .unwrap();
    }
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    for number in 1..=6 {
        match number {
            3 | 6 => fs::write(root.join("slow/a"), format!("{number}\n")).unwrap(),
            _ => fs::write(root.join("README.md"), format!("# {number}\n")).unwrap(),
        }
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Change (#{number})")]);
    }
    let swept: Value = serde_json::from_str(&succeed(cli(
        root,
        &[
            "explore",
            "--sweep",
            "--trust",
            "--json",
            "--concurrency",
            "1",
            "--last",
            "6",
            "-p",
            "slow",
            "-p",
            "fast",
        ],
    )))
    .unwrap();
    let rows = swept["projections"].as_array().unwrap();
    let slow = rows.iter().find(|row| row["projection"] == "slow").unwrap();
    // #6 and #3 touch its scope: 4 revisions, the third of them 2 apart from the second in the sweep's order.
    assert_eq!((slow["sampled"].as_u64(), slow["touching"].as_u64()), (Some(2), Some(2)), "{slow}");
    assert_eq!(slow["status"], "timedOut", "{slow}");
    assert_eq!((slow["timeouts"].as_u64(), slow["skipped"].as_u64()), (Some(3), Some(1)), "{slow}");
    let fast = rows.iter().find(|row| row["projection"] == "fast").unwrap();
    assert_eq!((fast["sampled"].as_u64(), fast["touching"].as_u64()), (Some(6), Some(6)), "{fast}");
}

/// A uv.lock locking `starlette` at `version`.
fn uv_lock(version: &str) -> String {
    format!(
        "version = 1\nrevision = 5\nrequires-python = \">=3.10\"\n\n[[package]]\nname = \"app\"\nversion = \"0.1.0\"\nsource = {{ virtual = \".\" }}\ndependencies = [\n    {{ name = \"starlette\" }},\n]\n\n[package.metadata]\nrequires-dist = [{{ name = \"starlette\" }}]\n\n[[package]]\nname = \"starlette\"\nversion = \"{version}\"\nsource = {{ registry = \"https://pypi.org/simple\" }}\n"
    )
}

/// A uv.lock bump from one pre-release to another (`0.65b0` to `0.66b1`) only moves a version.
#[test]
fn a_python_pre_release_bump_is_only_a_version() {
    let repo = repository(None);
    let root = repo.path();
    fs::write(
        root.join("pyproject.toml"),
        "[project]\nname = \"app\"\nversion = \"0.1.0\"\nrequires-python = \">=3.10\"\ndependencies = [\"starlette\"]\n",
    )
    .unwrap();
    fs::write(root.join("uv.lock"), uv_lock("0.65b0")).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    // A pre-release of the same minor version: below 1.0, a new minor version is a major upgrade, which counts.
    fs::write(root.join("uv.lock"), uv_lock("0.65rc1")).unwrap();
    git(root, &["commit", "--quiet", "-am", "Bump starlette (#2)"]);
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "-p", "python-dependencies"]))).unwrap();
    let cell = &swept["cells"][0];
    assert_eq!(
        (cell["status"].as_str(), cell["versionOnly"].as_bool()),
        (Some("changed"), Some(true)),
        "{swept}"
    );
    assert_eq!(swept["projections"][0]["changed"], 0, "{swept}");
}

/// A setuptools project without a pyproject.toml, a lockfile or requirements files gets python-dependencies proposed
/// when its setup.py lists dependencies, and not when it lists none.
#[test]
fn explore_proposes_python_dependencies_for_a_setuptools_project_that_lists_dependencies() {
    let proposed = |setup: &str| -> bool {
        let repo = repository(None);
        let root = repo.path();
        fs::write(root.join("setup.py"), setup).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", "Start"]);
        let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
        listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == "python-dependencies")
    };
    assert!(proposed(
        "from setuptools import setup\nsetup(name='demo', install_requires=['invoke>=2.0', 'paramiko>=2.4'])\n"
    ));
    assert!(!proposed("from setuptools import setup\nsetup(name='demo')\n"));
}

/// A definitions directory holding only the environment file (as explore's build needs ask for) defines no
/// projection: no candidate reads as adopted by the built-in defaults, and the sweep tries every one.
#[test]
fn an_environment_file_alone_leaves_every_candidate_swept() {
    let repo = repository(None);
    let root = repo.path();
    let write = |version: &str| {
        fs::write(
            root.join("package.json"),
            format!("{{\"name\": \"app\", \"version\": \"1.0.0\", \"dependencies\": {{\"left-pad\": \"{version}\"}}}}\n"),
        )
        .unwrap();
    };
    write("1.0.0");
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    fs::write(
        root.join(".github/workflows/ci.yml"),
        "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo test\n",
    )
    .unwrap();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    fs::write(
        root.join(".github/projections/environment.json"),
        "{\"format\": \"projections.environment\", \"version\": 0, \"prepare\": []}\n",
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    write("1.1.0");
    git(root, &["commit", "--quiet", "-am", "Bump left-pad (#1)"]);
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let candidates = listed["candidates"].as_array().unwrap();
    assert!(candidates.iter().all(|candidate| candidate["adopted"].is_null()), "{listed}");
    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json", "--last", "1"]))).unwrap();
    let rows: Vec<(&str, &str)> = swept["projections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["projection"].as_str().unwrap(), row["status"].as_str().unwrap()))
        .collect();
    for candidate in candidates {
        let id = candidate["id"].as_str().unwrap();
        assert!(rows.contains(&(id, "ready")), "{id}: {rows:?}");
    }
    assert!(rows.iter().any(|(id, _)| *id == "workspace-dependencies"), "{rows:?}");
}

/// A tool that warns before it fails (Django's `UserWarning` about its secret key, then the `ImportError`) is reported
/// by its error wherever the sweep says why, while its stderr keeps everything it said.
#[test]
#[cfg(unix)]
fn a_failure_after_a_warning_is_reported_by_its_error() {
    let script = "printf '%s\\n' \
        'Extractor dj: Extractor tool python3 failed: python3 exited with exit status: 1: /app/settings.py:105: UserWarning: SECRET_KEY not configured, using a random temporary key.' \
        '  warnings.warn(' \
        \"ImportError: cannot import name 'Foo' from 'shop.core'\" >&2; exit 1";
    let repo = scripted_repository(&[("dj", script)], 2, None);
    let root = repo.path();
    let error = "ImportError: cannot import name 'Foo' from 'shop.core'";
    // Every extraction failed, so the sweep exits non-zero, its document on stdout all the same.
    let output = cli(root, &["explore", "--sweep", "--trust", "--json", "--last", "1", "-p", "dj"]);
    let swept: Value = serde_json::from_slice(&output.stdout).unwrap();
    let cell = &swept["cells"][0];
    assert!(
        cell["error"]
            .as_str()
            .unwrap()
            .ends_with(&format!("exited with exit status: 1: {error}")),
        "{cell}"
    );
    assert_eq!(cell["reason"], error, "{cell}");
    assert!(cell["stderr"].as_str().unwrap().contains("UserWarning: SECRET_KEY"), "{cell}");
    let output = cli(root, &["explore", "--sweep", "--trust", "--last", "1", "-p", "dj"]);
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains(&format!("  dj: blocked: {error}")), "{text}");
}

/// A repository whose `.gitignore` ignores dotfiles (`.*`) would ignore the bookmarks adopt writes: adopt and doctor
/// say so, naming the rule and the fix, until the file is unignored.
#[test]
fn adopt_and_doctor_warn_when_git_ignores_the_bookmarks() {
    let repo = swept_repository();
    let root = repo.path();
    fs::write(root.join(".gitignore"), ".*\n!.gitignore\n!.github/\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Ignore dotfiles"]);
    let warning = ".gitignore:1 (`.*`) ignores .projections-bookmarks.json, so Git won't commit it";
    let output = cli(root, &["adopt", "prisma-schema", "--last", "3", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: Value = serde_json::from_str(&succeed(output)).unwrap();
    assert!(adopted["bookmarked"].to_string().contains("prisma-schema-pr-7"), "{adopted}");
    assert_eq!(stderr.matches(warning).count(), 1, "{stderr}");
    assert!(
        stderr.contains("Add `!.projections-bookmarks.json` to .gitignore, or commit it with `git add -f .projections-bookmarks.json`"),
        "{stderr}"
    );
    assert!(adopted["notes"].to_string().contains(warning), "{adopted}");
    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json"]).stdout).unwrap();
    let flagged = |doctor: &Value| {
        doctor["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["title"] == "Bookmarks" && item["status"] == "warn")
    };
    assert!(flagged(&doctor), "{doctor}");
    // Unignored, nothing is said.
    fs::write(
        root.join(".gitignore"),
        ".*\n!.gitignore\n!.github/\n!.projections-bookmarks.json\n",
    )
    .unwrap();
    let doctor: Value = serde_json::from_slice(&cli(root, &["doctor", "--json"]).stdout).unwrap();
    assert!(!flagged(&doctor), "{doctor}");
}

/// Adopting a candidate that fails the same way on 3 consecutive revisions skips its other revisions, as the sweep
/// does, rather than extracting each only to fail again: here a TypeScript package whose own TypeScript isn't
/// installed, which fails identically on every change.
#[test]
fn adopt_skips_the_rest_of_a_candidate_that_fails_the_same_way_three_times_running() {
    let repo = repository(None);
    let root = repo.path();
    fs::write(
        root.join("package.json"),
        r#"{"name": "lib", "version": "1.0.0", "types": "src/index.ts", "devDependencies": {"typescript": "^5.6.0"}}"#,
    )
    .unwrap();
    fs::write(
        root.join("tsconfig.json"),
        r#"{"compilerOptions": {"strict": true}, "include": ["src"]}"#,
    )
    .unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    let mut source = String::new();
    for number in 0..8 {
        source.push_str(&format!("export const value{number} = {number};\n"));
        fs::write(root.join("src/index.ts"), &source).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Add value {number} (#{})", number + 1)]);
    }
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let id = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["extractor"] == "typescript-public-api")
        .and_then(|candidate| candidate["id"].as_str())
        .unwrap_or_else(|| panic!("{listed}"))
        .to_owned();

    for _ in 0..2 {
        let adopted = fail_printing(cli(root, &["adopt", &id, "--dry-run"]));
        assert!(
            adopted.contains(&format!(
                "{id} failed the same way on 3 consecutive revisions, so the sweep skipped its other "
            )) && adopted.contains(&format!("{id} isn't adopted: every extraction of it adopt just made failed"))
                && adopted.contains("isn't installed"),
            "{adopted}"
        );
    }
}

/// A candidate explore reports an unmet need for (here, a TypeScript package whose own TypeScript isn't installed)
/// isn't extracted by a sweep: its row is `blocked` with that need. Named with `-p`, it's swept anyway.
#[test]
fn a_sweep_blocks_a_candidate_whose_need_is_unmet_without_extracting_it() {
    let repo = repository(None);
    let root = repo.path();
    let write = |version: &str| {
        fs::write(
            root.join("package.json"),
            format!(r#"{{"name": "lib", "version": "{version}", "types": "src/index.ts", "devDependencies": {{"typescript": "^5.6.0"}}}}"#),
        )
        .unwrap();
    };
    write("1.0.0");
    fs::write(
        root.join("tsconfig.json"),
        r#"{"compilerOptions": {"strict": true}, "include": ["src"]}"#,
    )
    .unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/index.ts"), "export const one = 1;\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(root.join("src/index.ts"), "export const one = 1;\nexport const two = 2;\n").unwrap();
    git(root, &["commit", "--quiet", "-am", "Add two (#2)"]);

    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let api = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["extractor"] == "typescript-public-api")
        .unwrap_or_else(|| panic!("{listed}"));
    let id = api["id"].as_str().unwrap();
    assert!(
        api["needs"].as_array().unwrap().iter().any(|need| need["kind"] == "install"),
        "{api}"
    );

    let swept: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--sweep", "--json"]))).unwrap();
    let row = swept["projections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["projection"] == id)
        .unwrap_or_else(|| panic!("{swept}"));
    assert_eq!(row["status"], "blocked", "{row}");
    assert!(row["error"].as_str().unwrap().contains("isn't installed"), "{row}");
    assert!(row["error"].as_str().unwrap().contains(&format!("-p {id}")), "{row}");
    assert_eq!(row["needs"][0]["kind"], "install", "{row}");
    assert!(
        !swept["cells"].as_array().unwrap().iter().any(|cell| cell["projection"] == id),
        "{swept}"
    );

    // Adopting it tries it, as -p does; every extraction fails, so it isn't adopted, and adopt says whose extractions
    // those were (its own: the sweep made none) and what explore reported it needs.
    let adopted = fail_printing(cli(root, &["adopt", id, "--dry-run"]));
    assert!(
        !adopted.contains("swept again")
            && adopted.contains(&format!("{id} isn't adopted: every extraction of it adopt just made failed"))
            && adopted.contains("And explore reported it needs, which may be why: the repository's own TypeScript isn't installed")
            && !adopted.contains(".."),
        "{adopted}"
    );
    // Adopting again without bookmarks sweeps nothing: it says those extractions were when it was last swept.
    let again = fail_printing(cli(root, &["adopt", id, "--dry-run", "--bookmarks", "0"]));
    assert!(
        again.contains(&format!("{id} isn't adopted: every extraction of it failed when it was last swept"))
            && again.contains("explore reported it needs"),
        "{again}"
    );

    // Its extraction fails without TypeScript, so the sweep reports it as one that failed.
    let named = cli(root, &["explore", "--sweep", "--json", "-p", id]);
    let named: Value = serde_json::from_slice(&named.stdout).unwrap();
    assert!(
        named["cells"].as_array().unwrap().iter().any(|cell| cell["projection"] == id),
        "{named}"
    );
    // Its failure is told beside the need explore reported, which may be why.
    let row = &named["projections"][0];
    assert_eq!(row["status"], "blocked", "{row}");
    assert!(
        row["error"]
            .as_str()
            .unwrap()
            .contains("explore reported it needs, which may be why: the repository's own TypeScript isn't installed"),
        "{row}"
    );
    assert_eq!(row["needs"][0]["kind"], "install", "{row}");
}

/// A Go module whose `go.mod` requires a newer Go than the one installed: the Go built-ins run it with
/// `GOTOOLCHAIN=local`, so every extraction would fail. Explore reports it as an install need naming the version and both
/// fixes, read from `go.mod` and the `go` asked only for its version, and the sweep leaves the candidate out.
#[cfg(unix)]
#[test]
fn explore_reports_a_go_older_than_the_module_requires_as_an_install_need() {
    use std::os::unix::fs::PermissionsExt;
    let repo = repository(None);
    let root = repo.path();
    fs::write(root.join("go.mod"), "module example.com/lib\n\ngo 1.27.5\n").unwrap();
    fs::write(root.join("lib.go"), "package lib\n\nfunc One() int { return 1 }\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    fs::write(
        root.join("lib.go"),
        "package lib\n\nfunc One() int { return 1 }\n\nfunc Two() int { return 2 }\n",
    )
    .unwrap();
    git(root, &["commit", "--quiet", "-am", "Add Two (#2)"]);
    // Go 1.27.4 is installed: it says so when asked, with GOTOOLCHAIN=local, and records anything else it's asked.
    let tools = tempfile::tempdir().unwrap();
    let go = tools.path().join("go");
    let asked = tools.path().join("asked");
    fs::write(
        &go,
        format!(
            "#!/bin/sh\nif [ \"$1 $2\" = 'env GOVERSION' ] && [ \"$GOTOOLCHAIN\" = local ]; then echo go1.27.4; else echo \"$@\" >> '{}'; exit 1; fi\n",
            asked.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&go, fs::Permissions::from_mode(0o755)).unwrap();
    let path =
        std::env::join_paths(std::iter::once(tools.path().to_owned()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())))
            .unwrap();
    let run = |args: &[&str]| -> Value {
        let output = cli_with(root, args, &path);
        serde_json::from_slice(&output.stdout).unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&output.stderr)))
    };

    let listed = run(&["explore", "--list", "--json"]);
    let api = listed["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["extractor"] == "go-public-api")
        .unwrap_or_else(|| panic!("{listed}"));
    let id = api["id"].as_str().unwrap();
    let install = api["needs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|need| need["kind"] == "install")
        .unwrap_or_else(|| panic!("{api}"));
    let message = install["message"].as_str().unwrap();
    assert!(
        message.starts_with(&format!("go.mod requires Go 1.27.5, but {} is Go 1.27.4", go.display())),
        "{message}"
    );
    assert!(message.contains("install Go 1.27.5 and put it first on PATH"), "{message}");
    assert!(
        message.contains("set GOTOOLCHAIN=auto and grant it through execution.environment"),
        "{message}"
    );

    let swept = run(&["explore", "--sweep", "--json"]);
    let row = swept["projections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["projection"] == id)
        .unwrap_or_else(|| panic!("{swept}"));
    assert_eq!(row["status"], "blocked", "{row}");
    let error = row["error"].as_str().unwrap();
    assert!(error.contains("requires Go 1.27.5") && !error.contains("go.sum"), "{row}");
    assert!(
        !swept["cells"].as_array().unwrap().iter().any(|cell| cell["projection"] == id),
        "{swept}"
    );
    assert!(!asked.exists(), "go was asked more than its version");
}

fn cli_with(cwd: &Path, args: &[&str], path: &std::ffi::OsStr) -> Output {
    crate::support::projections()
        .args(args)
        .current_dir(cwd)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("PATH", path)
        .output()
        .unwrap()
}

/// A repository whose `schema.sql` files leave sql-schema a need explore marks blocking, whose TypeScript package can't
/// extract without the TypeScript it never installed, and whose Prisma schema adopts.
fn repository_with_unadoptable_candidates() -> (tempfile::TempDir, String, String) {
    let repo = repository(None);
    let root = repo.path();
    fs::write(
        root.join("package.json"),
        r#"{"name": "lib", "version": "1.0.0", "types": "src/index.ts", "devDependencies": {"typescript": "^5.6.0"}}"#,
    )
    .unwrap();
    fs::write(root.join("tsconfig.json"), r#"{"include": ["src"]}"#).unwrap();
    for database in ["h2", "postgres"] {
        fs::create_dir_all(root.join(format!("db/{database}"))).unwrap();
        fs::write(
            root.join(format!("db/{database}/schema.sql")),
            "CREATE TABLE owners (id INT PRIMARY KEY);\n",
        )
        .unwrap();
    }
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join("prisma")).unwrap();
    let mut models = String::new();
    let mut source = String::new();
    for number in 0..4 {
        models.push_str(&format!("model Model{number} {{\n  id Int @id\n}}\n"));
        source.push_str(&format!("export const value{number} = {number};\n"));
        fs::write(root.join("prisma/schema.prisma"), &models).unwrap();
        fs::write(root.join("src/index.ts"), &source).unwrap();
        git(root, &["add", "-A"]);
        git(root, &["commit", "--quiet", "-m", &format!("Add model {number} (#{})", number + 1)]);
    }
    let listed: Value = serde_json::from_str(&succeed(cli(root, &["explore", "--list", "--json"]))).unwrap();
    let id = |extractor: &str| {
        listed["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|candidate| candidate["extractor"] == extractor)
            .unwrap_or_else(|| panic!("{listed}"))
    };
    let sql = id("sql-schema");
    assert!(
        sql["needs"].as_array().unwrap().iter().any(|need| need["blocking"] == true),
        "{sql}"
    );
    let sql = sql["id"].as_str().unwrap().to_owned();
    let api = id("typescript-public-api")["id"].as_str().unwrap().to_owned();
    (repo, sql, api)
}

/// A candidate with a need explore marks blocking is left out as one whose every extraction failed is: adopt adopts the
/// others, says which it left out and why, and exits with status 1.
#[test]
fn adopt_skips_a_candidate_with_an_unmet_need_and_adopts_the_others() {
    let (repo, sql, _) = repository_with_unadoptable_candidates();
    let root = repo.path();
    let output = cli(root, &["adopt", "prisma-schema", &sql, "--dry-run"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let text = fail_printing(output);
    assert!(
        text.contains("Would create .github/projections/prisma-schema/projection.json"),
        "{text}"
    );
    assert!(
        text.contains(&format!(
            "note: {sql} isn't adopted: as explore proposes it, it can't extract, because the repository has several schema.sql files (db/h2/schema.sql, db/postgres/schema.sql)"
        )),
        "{text}"
    );
    assert!(!text.contains(&format!("Would create .github/projections/{sql}/")), "{text}");
    assert!(
        stderr.contains(&format!(
            "Not adopted: {sql}, which can't be adopted as proposed; the others would be"
        )),
        "{stderr}"
    );
    assert!(text.contains("Nothing was written."), "{text}");
}

/// A candidate whose every extraction failed is left out too, and adopt exits with status 1 for it, not 0.
#[test]
fn adopt_skips_a_candidate_whose_every_extraction_failed_and_exits_with_status_1() {
    let (repo, _, api) = repository_with_unadoptable_candidates();
    let root = repo.path();
    let text = fail_printing(cli(root, &["adopt", "prisma-schema", &api, "--dry-run"]));
    assert!(
        text.contains("Would create .github/projections/prisma-schema/projection.json"),
        "{text}"
    );
    assert!(
        text.contains(&format!("note: {api} isn't adopted: every extraction of it adopt just made failed")),
        "{text}"
    );
    assert!(
        text.contains(&format!(
            "Not adopted: {api}, which can't be adopted as proposed; the others would be"
        )),
        "{text}"
    );
}

/// Both together, the --json document lists what it adopted and what it left out, and why; and with nothing left to
/// adopt, it's still the one document, with nothing written.
#[test]
fn adopts_json_reports_what_it_adopted_and_what_it_left_out() {
    let (repo, sql, api) = repository_with_unadoptable_candidates();
    let root = repo.path();
    let output = cli(root, &["adopt", &sql, "prisma-schema", &api, "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    assert_eq!(output.status.code(), Some(1), "{stderr}");
    let adopted: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|_| panic!("{stderr}"));
    assert_eq!(adopted["format"], "projections.adopt", "{adopted}");
    assert_eq!(adopted["adopted"], json!(["prisma-schema"]), "{adopted}");
    assert_eq!(adopted["written"], true, "{adopted}");
    let left_out = adopted["notAdopted"].as_array().unwrap_or_else(|| panic!("{adopted}"));
    let reasons: Vec<(&str, &str)> = left_out
        .iter()
        .map(|left_out| (left_out["projection"].as_str().unwrap(), left_out["reason"].as_str().unwrap()))
        .collect();
    assert_eq!(reasons, [(sql.as_str(), "needs"), (api.as_str(), "blocked")], "{adopted}");
    assert!(
        left_out[0]["message"]
            .as_str()
            .unwrap()
            .contains("set inputs.schema to the one to read"),
        "{adopted}"
    );
    assert!(
        left_out[1]["message"]
            .as_str()
            .unwrap()
            .contains("every extraction of it adopt just made failed"),
        "{adopted}"
    );
    assert!(!adopted["notes"].to_string().contains("isn't adopted"), "{adopted}");
    assert!(
        stderr.contains(&format!(
            "Not adopted: {sql}, {api}, which can't be adopted as proposed; the others were"
        )),
        "{stderr}"
    );
    assert!(root.join(".github/projections/prisma-schema/projection.json").is_file());
    assert!(!root.join(format!(".github/projections/{sql}")).exists());
    assert!(!root.join(format!(".github/projections/{api}")).exists());

    let output = cli(root, &["adopt", &sql, "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    assert_eq!(output.status.code(), Some(1), "{stderr}");
    let nothing: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|_| panic!("{stderr}"));
    assert_eq!(nothing["adopted"], json!([]), "{nothing}");
    assert_eq!(nothing["files"], json!([]), "{nothing}");
    assert_eq!(nothing["written"], false, "{nothing}");
    assert_eq!(nothing["notAdopted"][0]["projection"], sql.as_str(), "{nothing}");
    assert!(
        stderr.contains(&format!("Nothing was adopted: {sql} can't be adopted as proposed")),
        "{stderr}"
    );
}

#[test]
fn tokens_estimates_a_file_with_the_newest_estimator_and_says_which() {
    let root = tempfile::tempdir().unwrap();
    let text = "You are a careful reviewer. Read the change and say what it does.\n".repeat(40);
    fs::write(root.path().join("prompt.md"), &text).unwrap();
    let estimate: Value =
        serde_json::from_str(&succeed(cli(root.path(), &["tokens", "prompt.md", "--family", "claude", "--json"]))).unwrap();
    let expected = projections_tokens::estimate(&text, projections_tokens::latest(), Some("claude")).unwrap();
    assert_eq!(estimate["estimate"], expected.estimate);
    assert_eq!(estimate["estimator"], projections_tokens::latest());
    assert_eq!(estimate["family"], "claude");
    let line = succeed(cli(root.path(), &["tokens", "prompt.md"]));
    assert!(
        line.contains(&format!("typical, estimator {}", projections_tokens::latest())),
        "{line}"
    );
    let all: Value = serde_json::from_str(&succeed(cli(root.path(), &["tokens", "prompt.md", "--all", "--json"]))).unwrap();
    assert_eq!(
        all.as_array().map(Vec::len),
        Some(projections_tokens::estimator("1").unwrap().order.len())
    );
    assert!(fail(cli(root.path(), &["tokens", "prompt.md", "--estimator", "999"])).contains("unknown token estimator"));
    // A relative file is in the -C directory, as every other path is.
    let elsewhere = tempfile::tempdir().unwrap();
    let from_elsewhere = succeed(cli(elsewhere.path(), &["-C", root.path().to_str().unwrap(), "tokens", "prompt.md"]));
    assert_eq!(from_elsewhere, line);
}

/// Publishes the Java extractor SDK's jar into this checkout, where a source build of the CLI runs with it; `false`
/// without Node or a JDK 22 or newer, which packing it needs (the jar keeps classes for Java 22), as `publish.mjs` finds
/// one.
fn java_sdk_published() -> bool {
    if Command::new("node").arg("--version").output().is_err() {
        eprintln!("skipping the Java starter's run: publishing the SDK needs Node");
        return false;
    }
    let published = Command::new("node")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../extractors/sdk-java/scripts/publish.mjs"))
        .args(["--only", "sdk"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&published.stderr);
    if !published.status.success() && stderr.contains("requires a JDK 22 or newer") {
        eprintln!("skipping the Java starter's run: {stderr}");
        return false;
    }
    assert!(published.status.success(), "publishing the SDK failed: {stderr}");
    true
}

/// The `bin` directory of the JDK 17 setup-java installed beside a newer default (`JAVA_HOME_17_X64` or
/// `JAVA_HOME_17_ARM64`), so the starter runs on the SDK's floor wherever CI has one.
fn java_17_bin() -> Option<std::path::PathBuf> {
    ["JAVA_HOME_17_X64", "JAVA_HOME_17_ARM64"]
        .into_iter()
        .find_map(std::env::var_os)
        .map(|home| Path::new(&home).join("bin"))
}

#[test]
fn the_java_starter_runs_as_scaffolded() {
    let repo = repository(Some("pom.xml"));
    let root = repo.path();
    git(root, &["commit", "--quiet", "--allow-empty", "-m", "Start"]);
    // pom.xml selects Java. The starter is one file: the CLI puts the SDK on its class path, so nothing of it is
    // copied into the repository.
    succeed(
        crate::support::projections()
            .args(["init", "layout", "--no-skill"])
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap(),
    );
    let definition = read(root, ".github/projections/layout/projection.json");
    assert_eq!(
        definition["extractor"]["command"],
        json!([
            "java",
            "--enable-native-access=ALL-UNNAMED",
            ".github/projections/layout/Extract.java"
        ])
    );
    assert_eq!(
        definition["extractor"]["sources"],
        json!([".github/projections/layout/Extract.java"])
    );
    let mut written: Vec<String> = fs::read_dir(root.join(".github/projections/layout"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    written.sort();
    assert_eq!(written, ["Extract.java", "projection.json"]);
    let starter = fs::read_to_string(root.join(".github/projections/layout/Extract.java")).unwrap();
    assert!(starter.contains("Extractor.run(") && !starter.contains("{{"), "{starter}");
    if !Command::new("java")
        .arg("-version")
        .output()
        .is_ok_and(|output| output.status.success())
    {
        eprintln!("skipping the Java starter's run: no java on PATH runs");
        return;
    }
    if !java_sdk_published() {
        return;
    }
    let mut show = crate::support::projections();
    show.args(["show", "-p", "layout", "--trust", "--json"])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null");
    if let Some(bin) = java_17_bin() {
        let path = std::env::var_os("PATH").unwrap_or_default();
        show.env(
            "PATH",
            std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&path))).unwrap(),
        );
    }
    let saved: Value = serde_json::from_str(&succeed(show.output().unwrap())).unwrap();
    assert_eq!(saved["extraction"]["entities"][0]["id"], "directory:services", "{saved}");
    assert_eq!(
        saved["extraction"]["entities"][0]["data"]["extensions"],
        json!([".yaml"]),
        "{saved}"
    );
}

/// `doctor` reports a custom extractor's program as the trusted run will find it, the repository's own
/// `node_modules/.bin` included, but never starts it: it runs without `--trust`.
#[test]
#[cfg(unix)]
fn doctor_reports_a_trusted_commands_program_in_the_repository_without_running_it() {
    let repo = repository(None);
    let root = repo.path();
    let bin = root.join("node_modules/.bin");
    fs::create_dir_all(&bin).unwrap();
    let ran = root.join("ran.txt");
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(bin.join("tool"), format!("#!/bin/sh\necho ran > '{}'\n", ran.display())).unwrap();
        fs::set_permissions(bin.join("tool"), fs::Permissions::from_mode(0o755)).unwrap();
    }
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    fs::write(root.join("extract.mjs"), "").unwrap();
    fs::write(
        root.join(".github/projections/tooled.json"),
        serde_json::to_vec(&json!({"id": "tooled", "renderer": "graph", "extractor": {"command": ["tool", "extract.mjs"]}})).unwrap(),
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let path = std::env::join_paths(std::iter::once(bin.clone()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap()))).unwrap();
    let output = cli_with(root, &["doctor", "--json", "-p", "tooled"], &path);
    let doctor: Value = serde_json::from_slice(&output.stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap_or_else(|| panic!("{doctor}"));
    let extractor = items
        .iter()
        .find(|item| item["title"] == "Extractor")
        .unwrap_or_else(|| panic!("{items:?}"));
    assert_eq!(extractor["status"], "pass", "{extractor}");
    assert!(
        extractor["message"]
            .as_str()
            .is_some_and(|message| message.contains("node_modules/.bin/tool")),
        "{extractor}"
    );
    assert!(!ran.exists(), "doctor ran the repository's tool");
}

/// `doctor` checks a built-in that runs under `--trust` (`command-output`) for its programs as that run finds them,
/// the repository's own `node_modules/.bin` included, and never starts them.
#[test]
#[cfg(unix)]
fn doctor_checks_a_trusted_built_ins_program_as_its_run_finds_it_without_running_it() {
    use std::os::unix::fs::PermissionsExt;
    let repo = repository(None);
    let root = repo.path();
    let bin = root.join("node_modules/.bin");
    fs::create_dir_all(&bin).unwrap();
    let ran = root.join("ran.txt");
    fs::write(bin.join("report-tool"), format!("#!/bin/sh\necho ran > '{}'\n", ran.display())).unwrap();
    fs::set_permissions(bin.join("report-tool"), fs::Permissions::from_mode(0o755)).unwrap();
    fs::create_dir_all(root.join(".github/projections")).unwrap();
    let commands = json!([{"id": "a", "label": "A", "command": ["report-tool"]}]);
    fs::write(
        root.join(".github/projections/reported.json"),
        serde_json::to_vec(
            &json!({"id": "reported", "renderer": "graph", "extractor": "command-output", "inputs": {"commands": commands}}),
        )
        .unwrap(),
    )
    .unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let path = std::env::join_paths(std::iter::once(bin.clone()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap()))).unwrap();
    let doctor: Value = serde_json::from_slice(&cli_with(root, &["doctor", "--json", "-p", "reported"], &path).stdout).unwrap();
    let items = doctor["projections"][0]["items"].as_array().unwrap_or_else(|| panic!("{doctor}"));
    assert!(items.iter().all(|item| item["title"] != "Extractor tools"), "{items:?}");
    assert!(!ran.exists(), "doctor ran the repository's tool");
}
