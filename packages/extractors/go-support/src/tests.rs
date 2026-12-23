/// An absolute home directory on this platform.
const FAKE_HOME: &str = if cfg!(windows) { r"C:\home\dev" } else { "/home/dev" };

/// An absolute path to a fake `go` on this platform.
const FAKE_GO: &str = if cfg!(windows) {
    r"C:\go\bin\go.exe"
} else {
    "/usr/local/go/bin/go"
};

use super::*;
use anyhow::bail;
use projections_extractor_sdk::{Failed, Output, Summaries, TooMuchOutput, testing};
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

fn sdk() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-go")
}

/// Every Go source below `directory` that the module builds: Go ignores `testdata`, which holds modules of its own.
fn go_sources(directory: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() && path.file_name().is_some_and(|name| name == "testdata") {
            continue;
        }
        if path.is_dir() {
            go_sources(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "go") {
            found.push(path);
        }
    }
}

#[test]
fn the_go_sdk_uses_only_the_standard_library() {
    let go_mod = fs::read_to_string(sdk().join("go.mod")).unwrap();
    let directive = go_mod.lines().find_map(|line| line.strip_prefix("go ")).unwrap();
    assert_eq!(go_version(&format!("go{directive}")), Some(MINIMUM_GO));
    assert!(!go_mod.contains("require"), "{go_mod}");
    let module = go_mod.lines().find_map(|line| line.strip_prefix("module ")).unwrap().trim();
    assert!(!sdk().join("go.sum").exists());
    assert!(!sdk().join("vendor").exists());
    let mut sources = vec![];
    go_sources(&sdk(), &mut sources);
    for file in &sources {
        let source = fs::read_to_string(file).unwrap();
        // An import block, or single imports, or none.
        let imports = match source.split_once("import (") {
            Some((_, block)) => block.split_once(')').unwrap().0.to_owned(),
            None => source
                .lines()
                .filter_map(|line| line.strip_prefix("import "))
                .collect::<Vec<_>>()
                .join("\n"),
        };
        // A path is quoted either way Go allows: "x" or `x`.
        for import in imports.split_whitespace().filter(|word| word.starts_with(['"', '`'])) {
            let path = import.trim_matches(['"', '`']);
            assert!(
                path == module || path.starts_with(&format!("{module}/")) || !path.split('/').next().unwrap().contains('.'),
                "{path} in {} is not a standard library package",
                file.display()
            );
        }
    }
    assert!(sdk().join(LEGACY_HELPER).join("main.go").is_file());
    assert!(sources.len() >= 2);
}

#[test]
fn patterns_default_to_every_package_and_reject_flags() {
    assert_eq!(patterns(&json!({"inputs":{}})).unwrap(), ["./..."]);
    assert_eq!(patterns(&json!({"inputs":{"patterns":["./api/..."]}})).unwrap(), ["./api/..."]);
    for bad in [json!([]), json!(["-toolexec=x"])] {
        assert!(patterns(&json!({"inputs":{"patterns":bad}})).is_err());
    }
}

#[test]
fn the_module_defaults_to_the_root_and_stays_inside_the_repository() {
    let module_of = |value: Value| module(&json!({"inputs":{"module":value}}));
    assert_eq!(module(&json!({"inputs":{}})).unwrap(), None);
    for root in [json!(null), json!("."), json!("./")] {
        assert_eq!(module_of(root).unwrap(), None);
    }
    assert_eq!(
        module_of(json!("./samples/golang-api/")).unwrap().as_deref(),
        Some("samples/golang-api")
    );
    for bad in [json!("../sibling"), json!("samples/../../x"), json!("/etc"), json!(""), json!(3)] {
        assert!(module_of(bad.clone()).is_err(), "{bad}");
    }
}

#[test]
fn go_versions_parse_major_and_minor() {
    assert_eq!(go_version("go1.24.0\n"), Some((1, 24)));
    assert_eq!(go_version("go1.25rc1"), Some((1, 25)));
    assert_eq!(go_version("go1.21"), Some((1, 21)));
    assert_eq!(go_version("devel go1.27-abcdef Tue"), Some((1, 27)));
    assert_eq!(go_version("unknown"), None);
}

type Run = (Vec<String>, BTreeMap<String, String>);

struct Fake {
    version: Option<&'static str>,
    granted: BTreeMap<String, String>,
    runs: Arc<Mutex<Vec<Run>>>,
    /// What `go run` fails with, if it fails.
    failure: Option<&'static str>,
    /// Whether the program `go run` runs reports that failure itself, as its first error (`go list failed`).
    reported: bool,
}

impl Fake {
    /// A trusted context whose environment is the granted variables and whose
    /// `go` answers from the fake toolchain.
    fn context(&self, root: &Path, definition: Value) -> Context {
        let (version, runs, failure, reported) = (self.version, self.runs.clone(), self.failure, self.reported);
        testing::trusted(root, definition)
            .with_environment(self.granted.clone())
            .with_tools(move |call| {
                let (argv, environment) = (call.argv, call.environment);
                runs.lock().unwrap().push((argv.to_vec(), environment.clone()));
                let version = version.with_context(|| format!("No such file: {}", argv[0]))?;
                if let Some(failure) = failure.filter(|_| argv[1] == "run") {
                    if reported {
                        let first = Some(projections_extractor_sdk::Diagnostic::new(failure));
                        let report = projections_extractor_sdk::failure_report(
                            &Failed {
                                summary: "go list failed".into(),
                                first,
                            },
                            &[],
                        );
                        return Err(projections_extractor_sdk::Failure {
                            message: "go exited with exit code 1".into(),
                            stdout: report.to_string().into_bytes(),
                            stderr: failure.as_bytes().to_vec(),
                        }
                        .into());
                    }
                    bail!("go exited with exit code 1: {failure}");
                }
                let stdout = if argv[1..] == ["env", "GOVERSION"] {
                    format!("{version}\n")
                } else if argv[1..] == ["env", "GOMODCACHE"] {
                    match environment.get("HOME") {
                        Some(home) => format!("{home}/go/pkg/mod\n"),
                        None => "\n".into(),
                    }
                } else if argv[1..] == ["env", "GOPROXY"] {
                    let proxy = environment.get("GOPROXY").map_or("https://proxy.golang.org,direct", String::as_str);
                    format!("{proxy}\n")
                } else if argv[1..] == ["env", "GOCACHE"] {
                    match environment.get("HOME") {
                        Some(home) => format!("{home}/.cache/go-build\n"),
                        None => "off\n".into(),
                    }
                } else {
                    r#"{"packages":[]}"#.into()
                };
                if stdout.len() > call.max_stdout {
                    let (tool, limit, written) = (argv[0].clone(), call.max_stdout, Some(stdout.len()));
                    return Err(TooMuchOutput {
                        tool,
                        limit,
                        written,
                        extraction_limit: None,
                    }
                    .into());
                }
                Ok(Output {
                    stdout,
                    stderr: String::new(),
                })
            })
    }
}

fn scratch() -> PathBuf {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/go-support-unit-tests")
        .join(format!(
            "{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
    fs::create_dir_all(&root).unwrap();
    // As the context resolves it: without the `\\?\` prefix Windows' canonicalize adds.
    projections_extractor_sdk::canonical(&root).unwrap()
}

fn collect_with(fake: &Fake, environment: &[&str]) -> Result<Value> {
    let root = scratch();
    let definition = json!({"id":"go","extractor":"go-example","inputs":{"goPath":FAKE_GO},
        "execution":{"environment":environment}});
    let result = run_helper(&fake.context(&root, definition), "packages", vec!["./...".into()]);
    fs::remove_dir_all(&root).unwrap();
    result
}

fn fake(version: Option<&'static str>, granted: &[(&str, &str)]) -> Fake {
    Fake {
        version,
        granted: granted.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(),
        runs: Arc::default(),
        failure: None,
        reported: false,
    }
}

#[test]
fn missing_or_old_go_reports_the_toolchain_requirement() {
    for version in [None, Some("go1.23.9")] {
        let go = fake(version, &[]);
        let error = collect_with(&go, &[]).unwrap_err();
        assert_eq!(
            Failed::summarized(&error, Summaries::Sdk).summary,
            "Go 1.24 or newer isn't installed: install it on PATH, or name its go executable in inputs.goPath"
        );
        let error = format!("{error:#}");
        assert!(error.contains(&requirement("go-example")), "{error}");
        assert_eq!(go.runs.lock().unwrap().len(), 1);
    }
}

#[test]
fn helper_runs_with_local_toolchain_and_the_users_caches() {
    let go = fake(Some("go1.24.0"), &[("HOME", FAKE_HOME)]);
    collect_with(&go, &["HOME"]).unwrap();
    let runs = go.runs.lock().unwrap();
    for (index, name) in [(1, "GOMODCACHE"), (2, "GOCACHE")] {
        let (query, query_env) = &runs[index];
        assert_eq!(query[1..], ["env", name]);
        assert_eq!(query_env["HOME"], FAKE_HOME);
        assert!(!query_env.contains_key("GOPATH"));
    }
    let (argv, env) = &runs[3];
    assert_eq!(argv[1..5], ["run", "-mod=mod", LEGACY_HELPER, "packages"]);
    assert_eq!(argv[5], "-dir");
    assert_eq!(argv[7], "./...");
    assert_eq!(env["GOTOOLCHAIN"], "local");
    assert_eq!(env["GOMODCACHE"], format!("{FAKE_HOME}/go/pkg/mod"));
    assert_eq!(env["GOCACHE"], format!("{FAKE_HOME}/.cache/go-build"));
    assert!(env["GOPATH"].contains(".projections-go-"));
    // Go's build directories go in a private directory, removed afterwards.
    let work = Path::new(&env["GOTMPDIR"]);
    let temporary = projections_extractor_sdk::canonical(&std::env::temp_dir()).unwrap();
    assert!(work.starts_with(&temporary), "{}", work.display());
    assert!(!work.exists(), "{}", work.display());
    assert!(
        runs.iter()
            .all(|(_, environment)| environment.get("GOTMPDIR") == Some(&env["GOTMPDIR"]))
    );
    assert!(!env.contains_key("GOFLAGS"));
    assert!(!env.contains_key("HOME"));
    assert!(env["PATH"].starts_with(Path::new(FAKE_GO).parent().unwrap().to_str().unwrap()));
    assert!(!env.contains_key("GOPROXY"));
    drop(runs);

    let go = fake(Some("go1.24.0"), &[]);
    let error = format!("{:#}", collect_with(&go, &[]).unwrap_err());
    assert!(error.contains("Cannot determine the Go module cache"), "{error}");

    // A granted module cache needs no query; a build cache Go reports as off
    // falls back to a private one.
    let granted = [
        ("GOMODCACHE", "/ci/modules"),
        ("GOTOOLCHAIN", "auto"),
        ("GOFLAGS", "-mod=mod"),
        ("GOPROXY", "off"),
    ];
    let go = fake(Some("go1.27.1"), &granted);
    collect_with(&go, &granted.map(|(name, _)| name)).unwrap();
    let runs = go.runs.lock().unwrap();
    assert_eq!(runs.len(), 3);
    assert_eq!(runs[1].0[1..], ["env", "GOCACHE"]);
    let (_, env) = &runs[2];
    assert_eq!(env["GOMODCACHE"], "/ci/modules");
    assert_eq!(env["GOTOOLCHAIN"], "auto");
    assert_eq!(env["GOFLAGS"], "-mod=mod");
    assert_eq!(env["GOPROXY"], "off");
    assert!(env["GOCACHE"].contains(".projections-go-"));
    drop(runs);

    let granted = [("GOMODCACHE", "/ci/modules"), ("GOCACHE", "/ci/build")];
    let go = fake(Some("go1.27.1"), &granted);
    collect_with(&go, &granted.map(|(name, _)| name)).unwrap();
    let runs = go.runs.lock().unwrap();
    assert_eq!(runs.len(), 2, "granted caches need no query");
    assert_eq!(runs[1].1["GOCACHE"], "/ci/build");
}

#[test]
fn the_build_cache_the_runner_gives_is_used_without_a_grant() {
    let runner = "/home/dev/.cache/projections/toolchains/go-build";
    let go = fake(Some("go1.27.1"), &[("HOME", FAKE_HOME), ("GOCACHE", runner)]);
    collect_with(&go, &["HOME"]).unwrap();
    let runs = go.runs.lock().unwrap();
    assert!(
        runs.iter().all(|(argv, _)| argv[1..] != ["env", "GOCACHE"]),
        "the user's build cache isn't asked for"
    );
    let (_, env) = runs.last().unwrap();
    assert_eq!(env["GOCACHE"], runner);
}

#[test]
fn the_runners_module_cache_is_given_what_the_users_holds_of_the_versions_go_sum_names() {
    let home = scratch();
    let home_text = home.to_string_lossy().into_owned();
    // Where the fake `go env GOMODCACHE` puts the user's module cache, holding two versions of a module, one only
    // as its go.mod, and a checksum database record Go cached when the user downloaded them.
    let downloads = Path::new(&format!("{home_text}/go/pkg/mod")).join("cache").join("download");
    let versions = downloads.join("example.test").join("!dep").join("@v");
    fs::create_dir_all(&versions).unwrap();
    for file in [
        "v1.0.0.info",
        "v1.0.0.mod",
        "v1.0.0.zip",
        "v1.0.0.ziphash",
        "v0.9.0.info",
        "v0.9.0.mod",
        "v0.9.0.zip",
        "list",
    ] {
        fs::write(versions.join(file), file).unwrap();
    }
    // The toolchain go.mod asks for, which the user's Go downloaded when it switched to it, and another.
    let toolchains = downloads.join("golang.org").join("toolchain").join("@v");
    fs::create_dir_all(&toolchains).unwrap();
    for file in [
        "v0.0.1-go1.27.4.linux-amd64.zip",
        "v0.0.1-go1.27.4.linux-amd64.mod",
        "v0.0.1-go1.27.40.linux-amd64.zip",
    ] {
        fs::write(toolchains.join(file), file).unwrap();
    }
    let record = Path::new("sum.golang.org").join("lookup").join("example.test").join("!dep@v1.0.0");
    fs::create_dir_all(downloads.join("sumdb").join(record.parent().unwrap())).unwrap();
    fs::write(downloads.join("sumdb").join(&record), "checksums").unwrap();
    let runner = home.join("toolchains").join("go-modules");
    let runner_text = runner.to_string_lossy().into_owned();
    let settings = [
        ("GOPROXY", "https://proxy.corp.example,direct"),
        ("GOPRIVATE", "corp.example/*"),
        ("GONOSUMDB", "corp.example/*"),
        ("GOSUMDB", "sum.golang.org"),
        ("GOFLAGS", "-mod=mod"),
    ];
    let mut granted = vec![
        ("HOME", home_text.as_str()),
        ("GOMODCACHE", runner_text.as_str()),
        ("GOCACHE", "/home/dev/.cache/projections/toolchains/go-build"),
        (projections_extractor_sdk::TOOLCHAIN_CACHES, "GOCACHE,GOMODCACHE"),
    ];
    granted.extend(settings);
    let names: Vec<&str> = ["HOME"].into_iter().chain(settings.map(|(name, _)| name)).collect();
    // Lines naming anything outside a module cache are not followed there.
    let go_sum = "example.test/Dep v1.0.0 h1:x=\nexample.test/Dep v1.0.0/go.mod h1:y=\nexample.test/Dep v0.9.0/go.mod h1:z=\n\
                  ../../../mod/cache/download/example.test/!dep v1.0.0 h1:x=\nexample.test/Dep ../../v1.0.0 h1:x=\n";
    let linked = runner.join("cache").join("download").join("example.test").join("!dep").join("@v");
    let check = |runs: &[Run]| {
        // The user's module cache is asked for without the runner's in the way.
        let (_, lookup) = runs.iter().find(|(argv, _)| argv[1..] == ["env", "GOMODCACHE"]).unwrap();
        assert!(!lookup.contains_key("GOMODCACHE"));
        // Nor does asking switch toolchains, even for a prebuilt helper whose Go may.
        assert_eq!(lookup["GOTOOLCHAIN"], "local");
        let (_, env) = runs.last().unwrap();
        assert_eq!(env["GOMODCACHE"], runner_text);
        // Nothing that decides which versions exist, or how a module is fetched, changes: a private module is
        // still fetched directly.
        for (name, value) in &settings {
            assert_eq!(env[*name], *value, "{name}");
        }
        assert!(!env.contains_key("GONOPROXY"));
        // The whole version, only the go.mod of the one named for its go.mod, and never the version list.
        for file in [
            "v1.0.0.info",
            "v1.0.0.mod",
            "v1.0.0.zip",
            "v1.0.0.ziphash",
            "v0.9.0.info",
            "v0.9.0.mod",
        ] {
            assert_eq!(fs::read_to_string(linked.join(file)).unwrap(), file);
        }
        assert!(!linked.join("v0.9.0.zip").exists() && !linked.join("list").exists());
        assert_eq!(
            fs::read_dir(home.join("toolchains")).unwrap().count(),
            1,
            "nothing beside the runner's cache"
        );
        let copied = runner.join("cache").join("download").join("sumdb").join(&record);
        assert_eq!(fs::read_to_string(&copied).unwrap(), "checksums");
        // Go rewrites a checksum record or a `.ziphash` in place when it fetches it again: the runner's are copies,
        // so the user's are never written.
        for (written, users) in [
            (copied, downloads.join("sumdb").join(&record)),
            (linked.join("v1.0.0.ziphash"), versions.join("v1.0.0.ziphash")),
        ] {
            let before = fs::read_to_string(&users).unwrap();
            fs::write(&written, "rewritten").unwrap();
            assert_eq!(fs::read_to_string(&users).unwrap(), before);
            fs::remove_file(&written).unwrap();
        }
    };
    let root = scratch();
    fs::write(root.join("go.sum"), go_sum).unwrap();
    fs::write(
        root.join("go.mod"),
        "module example.test/app\n\ngo 1.24\n\ntoolchain go1.27.4 // pinned\n",
    )
    .unwrap();
    let switched = runner
        .join("cache")
        .join("download")
        .join("golang.org")
        .join("toolchain")
        .join("@v");
    let go = fake(Some("go1.27.1"), &granted);
    let definition = json!({"id":"go","extractor":"go-example","inputs":{"goPath":FAKE_GO},"execution":{"environment":names}});
    run_helper(&go.context(&root, definition), "packages", vec!["./...".into()]).unwrap();
    check(&go.runs.lock().unwrap());
    // `go run` of the shipped helper runs with GOTOOLCHAIN=local, so never switches: no toolchain is given.
    assert!(!switched.exists());

    // A prebuilt helper runs `go` too, and its runner's module cache is given the same.
    fs::remove_dir_all(&runner).unwrap();
    let go = fake(Some("go1.27.1"), &granted);
    let definition = json!({"id":"go","extractor":"go-example","inputs":{"goHelperPath":"/opt/go-helper","goPath":FAKE_GO},
        "execution":{"environment":names}});
    run_helper(&go.context(&root, definition), "packages", vec!["./...".into()]).unwrap();
    let runs = go.runs.lock().unwrap();
    assert_eq!(runs.last().unwrap().0[0], "/opt/go-helper");
    check(&runs);
    // A prebuilt helper's Go may switch, so the toolchain go.mod names is given, and only that one.
    let mut given: Vec<String> = fs::read_dir(&switched)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    given.sort();
    assert_eq!(given, ["v0.0.1-go1.27.4.linux-amd64.mod", "v0.0.1-go1.27.4.linux-amd64.zip"]);
    drop(runs);
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&home).unwrap();
}

#[test]
fn a_module_cache_the_user_set_and_granted_is_used_as_it_is() {
    let granted = [
        ("HOME", FAKE_HOME),
        ("GOMODCACHE", "/ci/modules"),
        ("GOCACHE", "/runner/go-build"),
        (projections_extractor_sdk::TOOLCHAIN_CACHES, "GOCACHE"),
    ];
    let go = fake(Some("go1.27.1"), &granted);
    collect_with(&go, &["HOME", "GOMODCACHE"]).unwrap();
    let runs = go.runs.lock().unwrap();
    assert!(
        runs.iter().all(|(argv, _)| argv[1] != "env" || argv[2] == "GOVERSION"),
        "nothing is asked"
    );
    let (_, env) = runs.last().unwrap();
    assert_eq!(env["GOMODCACHE"], "/ci/modules");
    assert!(!env.contains_key("GOPROXY"));
}

#[test]
fn a_workspace_member_names_versions_through_its_own_go_sum() {
    let go_work = "go 1.24\n\nuse ./api // the API\nuse (\n\t./store\n\t\"./tools/gen\"\n\t../shared\n\t/elsewhere\n)\n";
    assert_eq!(
        super::modules::members_of(go_work),
        ["./api", "./store", "./tools/gen", "../shared"]
    );
    let root = scratch();
    let workspace = root.join("go");
    fs::create_dir_all(workspace.join("store")).unwrap();
    fs::write(workspace.join("go.work"), go_work).unwrap();
    let sums = super::modules::sums(&root, &workspace.join("store"));
    // A member above the workspace is read while it is in the repository.
    let expected: Vec<PathBuf> = [
        workspace.join("store").join("go.sum"),
        workspace.join("go.work.sum"),
        workspace.join("api").join("go.sum"),
        workspace.join("store").join("go.sum"),
        workspace.join("tools").join("gen").join("go.sum"),
        root.join("shared").join("go.sum"),
    ]
    .into();
    assert_eq!(sums, expected);
    // One that leaves the repository is not.
    let sums = super::modules::sums(&workspace, &workspace.join("store"));
    assert!(!sums.contains(&root.join("shared").join("go.sum")), "{sums:?}");
    // Outside a workspace, only the module's own.
    fs::remove_file(workspace.join("go.work")).unwrap();
    assert_eq!(
        super::modules::sums(&root, &workspace.join("store")),
        [workspace.join("store").join("go.sum")]
    );
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_checksum_record_another_cell_linked_is_never_written_to() {
    let root = scratch();
    let (source, target) = (root.join("record"), root.join("linked"));
    fs::write(&source, "checksums").unwrap();
    fs::hard_link(&source, &target).unwrap();
    super::modules::publish(&source, &target, true).unwrap();
    assert_eq!(fs::read_to_string(&source).unwrap(), "checksums");
    // A record already there, linked or copied, is left as it is, and nothing is left beside it.
    let copied = root.join("elsewhere").join("record");
    fs::create_dir_all(copied.parent().unwrap()).unwrap();
    fs::write(&copied, "already here").unwrap();
    super::modules::publish(&source, &copied, false).unwrap();
    assert_eq!(fs::read_to_string(&copied).unwrap(), "already here");
    assert_eq!(fs::read_dir(copied.parent().unwrap()).unwrap().count(), 1);
    // A copy that can't be linked is staged in a file of its own, whichever call in this process makes it.
    let (first, _) = super::modules::staging(&copied).unwrap();
    let (second, _) = super::modules::staging(&copied).unwrap();
    assert_ne!(first, second);
    assert!(first.is_file() && second.is_file());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_module_needing_a_newer_go_names_the_toolchain_to_install() {
    let failure = "Extractor tool failed: go: go.mod requires go >= 1.27.4 (running go 1.27.1; GOTOOLCHAIN=local)";
    let advice = toolchain_advice(failure).unwrap();
    assert!(
        advice.starts_with("The module needs Go 1.27.4, and this `go` is 1.27.1."),
        "{advice}"
    );
    assert!(
        advice.contains("install Go 1.27.4") && advice.contains("GOTOOLCHAIN=auto"),
        "{advice}"
    );
    assert_eq!(toolchain_advice("go: cannot find main module"), None);
    let mut go = fake(Some("go1.27.1"), &[("HOME", FAKE_HOME)]);
    go.failure = Some("go: go.mod requires go >= 1.27.4 (running go 1.27.1; GOTOOLCHAIN=local)");
    // The summary is the built-in's own words; the versions, which Go wrote, are its first error.
    let failed = Failed::summarized(&collect_with(&go, &["HOME"]).unwrap_err(), Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "The module needs a newer Go than the one that ran: install it on PATH or name it in inputs.goPath, or grant GOTOOLCHAIN=auto through execution.environment"
    );
    let first = failed.first.unwrap().message;
    assert!(first.starts_with("The module needs Go 1.27.4"), "{first}");
    // So is it when the program Go ran reports the failure itself, naming only Go's error.
    go.reported = true;
    let failed = Failed::summarized(&collect_with(&go, &["HOME"]).unwrap_err(), Summaries::Sdk);
    assert_eq!(failed.summary, toolchain::NEWER_GO_NEEDED);
    let first = failed.first.unwrap().message;
    assert!(first.contains("install Go 1.27.4") && first.contains("GOTOOLCHAIN=auto"), "{first}");
}

#[test]
fn a_helper_over_the_output_limit_says_so_and_how_to_raise_it() {
    let (go, root) = (fake(Some("go1.27.1"), &[("GOMODCACHE", "/m"), ("GOCACHE", "/b")]), scratch());
    let definition = json!({"id":"go","extractor":"go-example","inputs":{"goPath":FAKE_GO},
        "execution":{"environment":["GOMODCACHE","GOCACHE"],"maxOutputBytes":10}});
    let error = format!("{:#}", run_helper(&go.context(&root, definition), "packages", vec![]).unwrap_err());
    // Over the definition's limit, not a missing tool: `{"packages":[]}` is 15 bytes.
    assert!(error.contains("limit of 10 bytes") && !error.contains("install"), "{error}");
    assert!(error.contains("set execution.maxOutputBytes to at least 15"), "{error}");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_prebuilt_helper_runs_without_go_even_with_the_runners_module_cache() {
    let granted = [
        ("GOMODCACHE", "/runner/go-modules"),
        (projections_extractor_sdk::TOOLCHAIN_CACHES, "GOMODCACHE"),
    ];
    let go = fake(None, &granted);
    let root = scratch();
    let definition = json!({"id":"go","extractor":"go-example","inputs":{"goHelperPath":"/opt/go-helper"}});
    // Only the prebuilt helper starts: the fake toolchain has no `go`.
    let context = go.context(&root, definition).with_tools(|call| {
        ensure!(
            call.argv[0] == "/opt/go-helper",
            "Could not start {}: No such file or directory",
            call.argv[0]
        );
        Ok(Output {
            stdout: r#"{"packages":[]}"#.into(),
            stderr: String::new(),
        })
    });
    assert_eq!(run_helper(&context, "packages", vec![]).unwrap(), json!({"packages":[]}));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_prebuilt_helper_runs_directly_with_the_mode() {
    let go = fake(Some("go1.24.0"), &[]);
    let definition = json!({"id":"go","extractor":"go-example","inputs":{"goHelperPath":"/opt/go-helper"}});
    let root = scratch();
    let output = run_helper(&go.context(&root, definition), "packages", vec!["./api/...".into()]).unwrap();
    assert_eq!(output, json!({"packages":[]}));
    let runs = go.runs.lock().unwrap();
    assert_eq!(runs.len(), 1, "no toolchain checks for a prebuilt helper");
    assert_eq!(
        runs[0].0,
        ["/opt/go-helper", "packages", "-dir", root.to_str().unwrap(), "./api/..."]
    );
    drop(runs);

    // A module below the root is the directory the helper loads.
    fs::create_dir_all(root.join("samples/golang-api")).unwrap();
    let definition = json!({"id":"go","extractor":"go-example",
        "inputs":{"goHelperPath":"/opt/go-helper","module":"samples/golang-api"}});
    run_helper(&go.context(&root, definition), "packages", vec!["./...".into()]).unwrap();
    let module = root.join("samples").join("golang-api");
    assert_eq!(go.runs.lock().unwrap()[1].0[3], module.to_str().unwrap());
    // A missing module directory fails rather than loading another.
    let definition = json!({"id":"go","extractor":"go-example","inputs":{"goHelperPath":"/opt/go-helper","module":"missing"}});
    assert!(run_helper(&go.context(&root, definition), "packages", vec!["./...".into()]).is_err());
    fs::remove_dir_all(&root).unwrap();
}
