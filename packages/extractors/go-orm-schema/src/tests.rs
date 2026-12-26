use super::*;
use projections_extractor_sdk::{Output, testing};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::sync::{Arc, Mutex};

fn scratch(files: &[(&str, &str)]) -> PathBuf {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/go-orm-schema-unit-tests")
        .join(format!(
            "{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
    fs::create_dir_all(&root).unwrap();
    for (path, text) in files {
        fs::write(root.join(path), text).unwrap();
    }
    projections_extractor_sdk::canonical(&root).unwrap()
}

/// An untrusted run of the built-in over `root` with `inputs`, as the runner gives it.
fn context(root: &Path, inputs: Value) -> Context {
    let definition = json!({"id": "schema", "extractor": ID, "inputs": inputs});
    testing::context(root, definition).with_files(projections_extractor_sdk::repository_files(root).unwrap())
}

/// A directory, outside every repository, holding a `go` that may run, for a `PATH` that finds it.
#[cfg(unix)]
fn machine_go() -> PathBuf {
    let tools = scratch(&[]);
    for name in ["go", "git"] {
        executable(&tools.join(name));
    }
    tools
}

/// A script at `file` that may run.
#[cfg(unix)]
fn executable(file: &Path) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(file, "#!/bin/sh\n").unwrap();
    fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A tool the built-in ran: its argv, its environment and the request it read.
#[cfg(unix)]
type Call = (Vec<String>, BTreeMap<String, String>, Option<Value>);

/// The built-in is the Go SDK's program, run untrusted with the machine's Go in the module's directory, isolated from
/// the user's Go settings: it gets the extractor request on stdin, with the revision's files listed, as an extension
/// would, and its extraction is the built-in's, unchanged.
#[cfg(unix)]
#[test]
fn the_program_runs_untrusted_with_the_machines_go_and_its_extraction_is_the_built_ins() {
    let root = scratch(&[("main.go", "package main\n")]);
    let tools = machine_go();
    let extraction = json!({"protocolVersion": 0, "schema": "database/v0", "presence": "present",
        "entities": [{"id": "table:users", "kind": "table", "label": "users", "data": {"name": "users"}}], "relationships": [],
        "metadata": {"framework": "gorm"}});
    let returned = extraction.clone();
    let calls: Arc<Mutex<Vec<Call>>> = Arc::default();
    let recorded = calls.clone();
    // The repository's own `git`, first on PATH, never runs: the program's PATH is the machine's `git`'s directory.
    let repository_bin = root.join("bin");
    fs::create_dir_all(&repository_bin).unwrap();
    executable(&repository_bin.join("git"));
    let path = std::env::join_paths([&repository_bin, &tools]).unwrap();
    let environment = BTreeMap::from([
        ("PATH".to_owned(), path.to_string_lossy().into_owned()),
        ("GOFLAGS".to_owned(), "-mod=vendor".to_owned()),
        ("GOWORK".to_owned(), "/elsewhere/go.work".to_owned()),
        ("GOCACHE".to_owned(), "/runner/go-build".to_owned()),
        ("HOME".to_owned(), "/home/dev".to_owned()),
    ]);
    let cx = context(&root, json!({"inferForeignKeys": false}))
        .with_environment(environment)
        .with_tools(move |call| {
            let stdin = call.stdin.map(|stdin| serde_json::from_str(stdin).unwrap());
            recorded.lock().unwrap().push((call.argv.to_vec(), call.environment.clone(), stdin));
            let stdout = if call.argv[1] == "env" {
                "go1.24.3\n".to_owned()
            } else {
                returned.to_string()
            };
            Ok(Output {
                stdout,
                stderr: String::new(),
            })
        });
    assert!(!cx.trusted());
    assert_eq!(collect(&cx).unwrap(), extraction);
    let calls = calls.lock().unwrap();
    let go = tools.join("go").to_string_lossy().into_owned();
    assert_eq!(calls[0].0, [go.as_str(), "env", "GOVERSION"]);
    assert_eq!(calls[1].0, [go.as_str(), "run", "-mod=mod", "-buildvcs=false", PROGRAM]);
    let (_, environment, request) = &calls[1];
    for (name, value) in [
        ("GOWORK", "off"),
        ("GOTOOLCHAIN", "local"),
        ("GOFLAGS", ""),
        ("GOENV", "off"),
        ("GOPROXY", "off"),
        ("GOCACHE", "/runner/go-build"),
        ("PATH", tools.to_str().unwrap()),
    ] {
        assert_eq!(environment.get(name).map(String::as_str), Some(value), "{name}");
    }
    // Nothing of the user's: no home, so no `go env -w` file, and a private GOPATH.
    assert!(!environment.contains_key("HOME"));
    assert!(!environment["GOPATH"].starts_with("/home/dev"));
    let request = request.as_ref().unwrap();
    assert_eq!(request["projection"]["definition"]["inputs"]["inferForeignKeys"], false);
    let listing = request["repository"]["files"]["file"].as_str().unwrap();
    assert!(!Path::new(listing).exists(), "the run's own directory is removed after it");
    drop(calls);
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&tools).unwrap();
}

/// Without Go on PATH outside the repository, it fails saying to install Go, and runs nothing the repository holds.
#[cfg(unix)]
#[test]
fn without_the_machines_go_it_fails_and_never_runs_the_repositorys() {
    let root = scratch(&[("main.go", "package main\n")]);
    let bin = root.join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(bin.join("go"), "#!/bin/sh\n").unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(bin.join("go"), fs::Permissions::from_mode(0o755)).unwrap();
    }
    let environment = BTreeMap::from([("PATH".to_owned(), bin.to_string_lossy().into_owned())]);
    let cx = context(&root, json!({}))
        .with_environment(environment)
        .with_tools(|_| unreachable!("no Go runs"));
    let failed = projections_extractor_sdk::Failed::summarized(&collect(&cx).unwrap_err(), projections_extractor_sdk::Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "go-orm-schema needs Go 1.24 or newer on PATH, which runs its program: install Go"
    );
    assert!(failed.first.unwrap().message.contains("only inside the repository"));
    fs::remove_dir_all(&root).unwrap();
}

/// A commit read from Git objects has no root or checkout on disk, but its repository's working tree is still the
/// repository's: a `go` there, on PATH, never runs.
#[cfg(unix)]
#[test]
fn from_git_objects_a_go_in_the_working_tree_never_runs() {
    use std::process::Command;
    let root = scratch(&[("main.go", "package main\n")]);
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.invalid",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .current_dir(&root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--quiet", "--template="]);
    git(&["add", "--all"]);
    git(&["commit", "--quiet", "-m", "models"]);
    let tree = git(&["rev-parse", "HEAD^{tree}"]);
    let bin = root.join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(bin.join("go"), "#!/bin/sh\n").unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(bin.join("go"), fs::Permissions::from_mode(0o755)).unwrap();
    }
    let request = json!({"protocolVersion": 0,
        "projection": {"id": "schema", "definition": {"id": "schema", "extractor": ID, "inputs": {}}},
        "repository": {"mode": "git-objects", "git": {"directory": root.join(".git"), "tree": tree},
            "revision": {"kind": "commit", "ref": "HEAD", "commit": "0".repeat(40), "dirty": false}},
        "capabilities": {"trusted": false, "network": false}});
    let cx = Context::new(ID, request)
        .unwrap()
        .with_environment(BTreeMap::from([("PATH".to_owned(), bin.to_string_lossy().into_owned())]))
        .with_tools(|_| unreachable!("no Go runs"));
    let failed = projections_extractor_sdk::Failed::summarized(&collect(&cx).unwrap_err(), projections_extractor_sdk::Summaries::Sdk);
    assert!(failed.first.unwrap().message.contains("only inside the repository"));
    fs::remove_dir_all(&root).unwrap();
}

/// A revision without Go source, or without the paths the definition names, has no schema, and the program, which would
/// need Go, never runs, unless the inputs leave it to the program.
#[test]
fn a_revision_without_what_it_reads_is_absent_without_go() {
    let root = scratch(&[("README.md", "# Shop\n")]);
    // As the program writes it for a revision whose Go source registers no models.
    let program: Value = serde_json::from_str(
        &fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/goldens/absent.json")).unwrap(),
    )
    .unwrap();
    let cx = context(&root, json!({})).with_tools(|_| unreachable!("Go never runs"));
    let extraction = collect(&cx).and_then(|extraction| cx.finish(extraction)).unwrap();
    assert_eq!(extraction, program);
    let cx = context(&root, json!({"paths": ["server/models", "./cmd/"]})).with_tools(|_| unreachable!("Go never runs"));
    let extraction = collect(&cx).and_then(|extraction| cx.finish(extraction)).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["cmd", "server/models"]));
    assert_eq!(extraction["metadata"], program["metadata"]);
    // A path that's there, or other inputs: the program runs.
    for inputs in [
        json!({"paths": ["README.md"]}),
        json!({"paths": "README.md", "exclude": "vendor", "inferForeignKeys": false}),
    ] {
        let cx = context(&root, inputs.clone())
            .with_environment(BTreeMap::from([("PATH".to_owned(), String::new())]))
            .with_tools(|_| anyhow::bail!("Go ran"));
        assert!(format!("{:#}", collect(&cx).unwrap_err()).contains("needs Go"), "{inputs}");
    }
    fs::remove_dir_all(&root).unwrap();
}

/// Inputs the program rejects fail as it fails them (the goldens are its failures), without Go.
#[test]
fn invalid_inputs_fail_as_the_program_fails_them_without_go() {
    let root = scratch(&[("main.go", "package main\n")]);
    let golden = |name: &str| {
        fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/goldens")
                .join(format!("{name}.txt")),
        )
        .unwrap()
    };
    for (inputs, failure) in [
        (json!({"inferForeignKeys": "yes"}), golden("forge-v2-invalid-infer")),
        (json!({"paths": []}), golden("forge-v2-paths-none")),
        (
            json!({"paths": ["models", " "]}),
            "inputs.paths isn't a list of paths: name each directory or file, relative to the project. First: inputs.paths must be a nonempty string without NULs\n".to_owned(),
        ),
        (
            json!({"exclude": 7}),
            "inputs.exclude isn't a list of paths: name each directory or file, relative to the project. First: inputs.exclude must be an array\n".to_owned(),
        ),
        (
            json!({"paths": [""]}),
            "inputs.paths isn't a list of paths: name each directory or file, relative to the project. First: inputs.paths must be a nonempty string without NULs\n".to_owned(),
        ),
    ] {
        let cx = context(&root, inputs.clone()).with_tools(|_| unreachable!("Go never runs"));
        assert_eq!(format!("{:#}\n", collect(&cx).unwrap_err()), failure, "{inputs}");
    }
    fs::remove_dir_all(&root).unwrap();
}

/// The Rust side's limitations and authority are the Go SDK's.
#[test]
fn the_limitations_and_authority_are_the_go_sdks() {
    let go = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-go/goorm/extract.go")).unwrap();
    // A long literal is split over lines, joined with `+`.
    let go = go.replace("\" +\n\t\t\"", "");
    for text in LIMITATIONS.iter().chain([&AUTHORITY]) {
        assert!(go.contains(&format!("\"{text}\"")), "{text}");
    }
}

#[test]
fn conventions_are_checked_when_the_definition_loads() {
    assert!(check_inputs(&json!({"conventions": {"naming": {"tables": {"prefix": "shop_"}}}})).is_ok());
    let problems = check_inputs(&json!({"conventions": {"naming": {"columns": {"case": "snake"}}, "fields": {}}})).unwrap_err();
    let found: Vec<String> = problems.0.iter().map(|p| format!("{}: {}", p.pointer, p.message)).collect();
    assert!(
        found
            .iter()
            .any(|p| p.starts_with("/inputs/conventions/naming/columns: ") && p.contains("tables only")),
        "{found:?}"
    );
    assert!(found.iter().any(|p| p.starts_with("/inputs/conventions/fields: ")), "{found:?}");
    // So is it by the built-in run as a command, even on a revision without Go source, which needs no Go.
    let root = scratch(&[("README.md", "# Shop\n")]);
    let cx = context(&root, json!({"conventions": {"naming": {"tables": {"name": "name"}}}})).with_tools(|_| unreachable!("no Go runs"));
    let failed = projections_extractor_sdk::Failed::summarized(&collect(&cx).unwrap_err(), projections_extractor_sdk::Summaries::Sdk);
    assert_eq!(failed.summary, projections_extractor_conventions::INVALID);
    fs::remove_dir_all(&root).unwrap();
    // A CEL hook is refused, pointing at a stage of the team's own.
    let problems = check_inputs(&json!({"conventions": {"naming": {"tables": {"name": "'sales_' + name"}}}})).unwrap_err();
    assert_eq!(problems.0[0].pointer, "/inputs/conventions/naming/tables/name");
    assert!(problems.0[0].message.contains("use a stage"), "{problems}");
    // The program, run by hand, refuses it in the same words.
    let go = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-go/goorm/conventions.go")).unwrap();
    assert!(go.contains(&problems.0[0].message.replace("`name`", "`%s`")), "{problems}");
}

#[test]
fn relevance_hints_are_the_go_sources_it_reads() {
    assert_eq!(relevance(&json!({})), ["**/*.go"]);
    assert_eq!(relevance(&json!({"paths": ["server/models"]})), ["server/models"]);
}

#[test]
fn it_needs_no_trust_and_reads_files_only() {
    let descriptor = descriptor();
    assert!(matches!(descriptor.trust, Trust::None));
    assert!(matches!(descriptor.access, projections_extractor_sdk::Access::Files));
    assert!(!requires_trust(&json!({})));
    // What doctor says to install names the oldest Go the module builds with.
    let (major, minor) = projections_extractor_go_support::MINIMUM_GO;
    assert!(INSTALL_GO.contains(&format!("Go {major}.{minor} or newer")), "{INSTALL_GO}");
}
