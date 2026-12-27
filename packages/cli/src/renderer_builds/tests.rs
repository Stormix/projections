use super::*;

/// Renderer builds for a test's repository, saving their records beside it rather than in the per-user cache.
fn builds(root: &std::path::Path, trust: bool) -> Arc<RendererBuilds> {
    RendererBuilds::with_records(root.to_path_buf(), trust, Some(root.join("records")), MAX_SCANNED_ENTRIES)
}

fn state(phase: Phase) -> BuildState {
    BuildState {
        phase,
        ..BuildState::default()
    }
}

#[test]
fn output_lines_say_how_the_build_went() {
    let start = state(Phase::Built);
    assert_eq!(read_build_line("build started...", &start).phase, Phase::Building);
    assert_eq!(
        read_build_line("\x1b[32m✓ built in 120ms\x1b[0m", &state(Phase::Building)).phase,
        Phase::Built
    );
    let failed = read_build_line("/r/src/view.tsx:166:10: ERROR: Unexpected \";\"", &state(Phase::Building));
    assert_eq!(failed.phase, Phase::Failed);
    assert_eq!(failed.error.as_deref(), Some("view.tsx:166:10: Unexpected \";\""));
    assert!(failed.located);
    // The first located error stays; a finished build that failed still failed.
    let later = read_build_line("/r/src/other.tsx:1:1: ERROR: Later", &failed);
    assert_eq!(later.error, failed.error);
    assert_eq!(read_build_line("built in 9ms", &failed).phase, Phase::Failed);
    let typed = read_build_line("src/a.ts(3,1): error TS2304: Cannot find name 'x'.", &state(Phase::Building));
    assert_eq!(typed.phase, Phase::Failed);
    assert_eq!(read_build_line("  ", &start), start);
}

#[test]
fn vites_watch_output_builds_fails_with_its_first_error_and_builds_again() {
    let lines = |state: &BuildState, items: &[&str]| items.iter().fold(state.clone(), |current, line| read_build_line(line, &current));
    let start = BuildState {
        phase: Phase::Building,
        script: Some("watch".into()),
        package: Some("cards".into()),
        ..BuildState::default()
    };
    let built = BuildState {
        phase: Phase::Built,
        ..start.clone()
    };
    assert_eq!(
        lines(&start, &["vite v7.1.0 building for production...", "watching for file changes..."]).phase,
        Phase::Building
    );
    assert_eq!(
        lines(
            &start,
            &["\x1b[36mbuild started...\x1b[39m", "✓ 12 modules transformed.", "built in 412ms."]
        ),
        built
    );
    // Vite 7's output for a syntax error: the header, then esbuild's located error, which names the file.
    let failed = lines(
        &built,
        &[
            "build started...",
            "[commonjs] Transform failed with 1 error:",
            "/repo/cards/src/view.tsx:166:10: ERROR: Unexpected \";\"",
            "file: /repo/cards/src/view.tsx:166:10",
        ],
    );
    assert_eq!(failed.error.as_deref(), Some("view.tsx:166:10: Unexpected \";\""));
    let header = lines(&start, &["[vite]: Rollup failed to resolve import \"x\" from \"src/main.tsx\"."]);
    assert_eq!(
        header.error.as_deref(),
        Some("[vite]: Rollup failed to resolve import \"x\" from \"src/main.tsx\".")
    );
    assert_eq!(lines(&failed, &["build started..."]), start);
    assert_eq!(lines(&failed, &["build started...", "built in 98ms."]), built);
}

#[test]
fn a_dist_bundle_names_its_package_and_sources() {
    let scaffold = json!({"renderer": {"bundle": ".github/projections/map/renderer/dist"}});
    assert_eq!(renderer_package(&scaffold).as_deref(), Some(".github/projections/map/renderer"));
    assert_eq!(renderer_sources(&scaffold), [".github/projections/map/renderer/src"]);
    let declared = json!({"renderer": {"bundle": "./dist/", "sources": ["ui", "../x"]}});
    assert_eq!(renderer_package(&declared).as_deref(), Some("."));
    assert_eq!(renderer_sources(&declared), ["ui"]);
    assert_eq!(renderer_package(&json!({"renderer": "graph"})), None);
    assert_eq!(renderer_package(&json!({"renderer": {"bundle": "out"}})), None);
    assert_eq!(
        build_script(&json!({"build": "vite build", "watch": "vite build --watch"})),
        Some(("watch", true))
    );
    assert_eq!(build_script(&json!({"build": "vite build"})), Some(("build", false)));
    assert_eq!(build_script(&Value::Null), None);
}

#[test]
fn without_trust_nothing_runs() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("package.json"), r#"{"scripts": {"watch": "exit 1"}}"#).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    let builds = builds(root.path(), false);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "opened").unwrap();
    let state = builds.state("map").unwrap();
    assert_eq!((state.phase, state.script.as_deref()), (Phase::Untrusted, Some("watch")));
    assert_eq!(builds.snapshot(0)["builds"][0]["running"], false);
    builds.event("map", &definition, "closed").unwrap();
    assert_eq!(builds.state("map"), None);
    assert!(builds.event("map", &definition, "sideways").is_err());
}

#[test]
fn a_changed_event_builds_only_when_the_sources_changed() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(package.join("package.json"), r#"{"scripts": {"build": "exit 0"}}"#).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    std::fs::write(package.join("dist/index.html"), "built").unwrap();
    let builds = builds(root.path(), false);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    // The bundle is newer than its sources: opening doesn't build, and an unrelated change doesn't either.
    builds.event("map", &definition, "opened").unwrap();
    assert_eq!(builds.state("map"), None);
    builds.event("map", &definition, "changed").unwrap();
    assert_eq!(builds.state("map"), None);
    std::fs::write(package.join("src/b.ts"), "y").unwrap();
    builds.event("map", &definition, "changed").unwrap();
    assert_eq!(builds.state("map").map(|state| state.phase), Some(Phase::Untrusted));
}

fn wait_for(builds: &RendererBuilds, done: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..600 {
        let snapshot = builds.snapshot(0);
        if done(&snapshot["builds"][0]) {
            return snapshot["builds"][0].clone();
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    panic!("the build never finished: {}", builds.snapshot(0));
}

#[test]
fn with_trust_its_script_runs_and_its_output_says_how_it_went() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    let script = |script: &str| {
        std::fs::write(package.join("package.json"), json!({"scripts": {"build": script}}).to_string()).unwrap();
    };
    script("node -e \"console.log('built in 5ms')\"");
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "saved").unwrap();
    let done = wait_for(&builds, |build| build["exit"].is_number());
    assert_eq!((done["phase"].as_str(), done["exit"].as_i64()), (Some("built"), Some(0)), "{done}");
    assert!(
        done["lines"].as_array().unwrap().iter().any(|line| line == "built in 5ms"),
        "{done}"
    );
    // A failing build: its located error, and the run after it.
    script("node -e \"console.error('/r/src/a.ts:1:2: ERROR: Nope'); process.exit(1)\"");
    builds.event("map", &definition, "saved").unwrap();
    let failed = wait_for(&builds, |build| build["run"] == 2 && build["exit"].is_number());
    assert_eq!(failed["phase"], "failed");
    assert_eq!(failed["error"], "a.ts:1:2: Nope");
    // It ran and failed: a reader of the page hears of it, bundle or not.
    assert_eq!(failed["started"], true);
    let state = builds.state("map").unwrap();
    assert!(state.shown_to_reader(true) && state.shown_to_reader(false));
    builds.stop_all();
    assert_eq!(builds.snapshot(0)["builds"], json!([]));
}

#[test]
fn a_workspace_s_hoisted_dependencies_count_and_opening_again_retries_a_failed_build() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("renderers/r");
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"scripts": {"build": "node -e \"console.log('built in 5ms')\""}}).to_string(),
    )
    .unwrap();
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "renderers/r/dist"}});
    builds.event("map", &definition, "opened").unwrap();
    let missing = builds.state("map").unwrap();
    assert_eq!(missing.phase, Phase::Failed);
    assert!(missing.error.unwrap().contains("dependencies aren't installed"));
    assert!(!builds.bundled("map"));
    // Installed at the workspace's root, as npm hoists them, and built by hand since: opening again builds.
    std::fs::create_dir_all(root.path().join("node_modules")).unwrap();
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(package.join("dist/index.html"), "built").unwrap();
    builds.event("map", &definition, "opened").unwrap();
    let done = wait_for(&builds, |build| build["run"] == 2 && build["exit"].is_number());
    assert_eq!(done["phase"], "built", "{done}");
    assert!(builds.bundled("map"));
    builds.stop_all();
}

#[test]
fn opening_again_restarts_a_failed_watcher_and_a_build_that_failed_before_a_view_stopped_it() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    let script = |name: &str, script: &str| {
        std::fs::write(package.join("package.json"), json!({"scripts": {name: script}}).to_string()).unwrap();
    };
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    // A watcher that fails and keeps watching.
    script(
        "watch",
        "node -e \"console.error('/r/src/a.ts:1:2: ERROR: Nope'); setInterval(() => {}, 1000)\"",
    );
    builds.event("map", &definition, "opened").unwrap();
    let failed = wait_for(&builds, |build| build["phase"] == "failed");
    assert_eq!(
        (failed["run"].as_u64(), failed["running"].as_bool()),
        (Some(1), Some(true)),
        "{failed}"
    );
    script("watch", "node -e \"console.log('built in 5ms')\"");
    builds.event("map", &definition, "opened").unwrap();
    let built = wait_for(&builds, |build| build["run"] == 2 && build["exit"].is_number());
    assert_eq!(built["phase"], "built", "{built}");
    // A build that failed, then a view showing another projection, and its bundle newer than its sources.
    script(
        "build",
        "node -e \"console.error('/r/src/a.ts:1:2: ERROR: Nope'); process.exit(1)\"",
    );
    builds.event("map", &definition, "saved").unwrap();
    wait_for(&builds, |build| build["run"] == 3 && build["exit"].is_number());
    builds.stop("map");
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(package.join("dist/index.html"), "built").unwrap();
    script("build", "node -e \"console.log('built in 5ms')\"");
    builds.event("map", &definition, "opened").unwrap();
    let again = wait_for(&builds, |build| build["exit"].is_number());
    assert_eq!(again["phase"], "built", "{again}");
    builds.stop_all();
}

#[test]
fn restarting_a_failed_build_drops_its_queued_rebuild() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"scripts": {"build": "node -e \"console.error('/r/src/a.ts:1:2: ERROR: Nope'); setTimeout(() => process.exit(1), 1500)\""}})
            .to_string(),
    )
    .unwrap();
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    // A build that failed and is still running, with a save queued behind it.
    builds.event("map", &definition, "saved").unwrap();
    wait_for(&builds, |build| build["phase"] == "failed" && build["running"] == true);
    builds.event("map", &definition, "saved").unwrap();
    builds.event("map", &definition, "opened").unwrap();
    // Its one replacement runs (the run after the stopped one); the stopped run's end starts nothing more.
    let done = wait_for(&builds, |build| build["exit"].is_number());
    std::thread::sleep(std::time::Duration::from_millis(500));
    let after = builds.snapshot(0)["builds"][0].clone();
    assert_eq!(
        (done["run"].as_u64(), after["run"].as_u64(), after["running"].as_bool()),
        (Some(2), Some(2), Some(false)),
        "{after}"
    );
    builds.stop_all();
}

#[test]
fn a_committed_bundle_without_its_dependencies_says_nothing_to_a_reader() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("renderers/r");
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"scripts": {"build": "node -e \"console.log('built in 5ms')\""}}).to_string(),
    )
    .unwrap();
    std::fs::write(package.join("dist/index.html"), "built").unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    // A fresh checkout: its sources may well be newer than its bundle.
    let bundle = std::fs::File::options().write(true).open(package.join("dist/index.html")).unwrap();
    bundle.set_modified(SystemTime::UNIX_EPOCH).unwrap();
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "renderers/r/dist"}});
    builds.event("map", &definition, "opened").unwrap();
    let state = builds.state("map").unwrap();
    // The agent still hears that it couldn't build, and why.
    assert_eq!((state.phase, state.started), (Phase::Failed, false));
    assert!(state.error.as_deref().unwrap().contains("dependencies aren't installed"));
    // Nothing ran, and the bundle is there: the page shows it without a word.
    assert!(builds.bundled("map"));
    assert!(!state.shown_to_reader(true));
    // Without a bundle the page has nothing to show, so it says the renderer didn't build.
    assert!(state.shown_to_reader(false));
}

/// A renderer package `r` with a `build` script, sources under `r/src` and a bundle written after them.
fn package_with_a_bundle(root: &std::path::Path, sources: &[&str]) -> PathBuf {
    let package = root.join("r");
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(package.join("package.json"), r#"{"scripts": {"build": "exit 0"}}"#).unwrap();
    for source in sources {
        std::fs::write(package.join("src").join(source), "x").unwrap();
    }
    std::fs::write(package.join("dist/index.html"), "built").unwrap();
    package
}

#[test]
fn a_changed_event_sees_a_rename_that_keeps_every_timestamp_and_the_count() {
    let root = tempfile::tempdir().unwrap();
    let package = package_with_a_bundle(root.path(), &["a.ts", "b.ts"]);
    let builds = builds(root.path(), false);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "opened").unwrap();
    assert_eq!(builds.state("map"), None);
    std::fs::rename(package.join("src/b.ts"), package.join("src/c.ts")).unwrap();
    builds.event("map", &definition, "changed").unwrap();
    assert_eq!(builds.state("map").map(|state| state.phase), Some(Phase::Untrusted));
}

#[test]
fn a_changed_event_sees_an_edit_to_the_last_of_two_thousand_sources() {
    let root = tempfile::tempdir().unwrap();
    let names: Vec<String> = (0..2000).map(|index| format!("{index:04}.ts")).collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let package = package_with_a_bundle(root.path(), &names);
    let builds = builds(root.path(), false);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "opened").unwrap();
    assert_eq!(builds.state("map"), None);
    std::fs::write(package.join("src/1999.ts"), "edited").unwrap();
    builds.event("map", &definition, "changed").unwrap();
    assert_eq!(builds.state("map").map(|state| state.phase), Some(Phase::Untrusted));
}

#[cfg(unix)]
#[test]
fn opening_with_unreadable_sources_builds_rather_than_calling_the_bundle_current() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let package = package_with_a_bundle(root.path(), &["a.ts"]);
    std::fs::set_permissions(package.join("src"), std::fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = std::fs::read_dir(package.join("src")).is_err();
    let builds = builds(root.path(), false);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "opened").unwrap();
    let state = builds.state("map");
    std::fs::set_permissions(package.join("src"), std::fs::Permissions::from_mode(0o755)).unwrap();
    // Permissions don't stop a superuser: there's nothing unreadable to test.
    if unreadable {
        assert_eq!(state.map(|state| state.phase), Some(Phase::Untrusted));
    }
}

#[test]
fn a_scan_says_whether_it_saw_everything_and_what_changed() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("src");
    std::fs::create_dir_all(source.join("node_modules")).unwrap();
    for name in ["a.ts", "b.ts", "c.ts"] {
        std::fs::write(source.join(name), "x").unwrap();
    }
    std::fs::write(source.join("node_modules/skipped.js"), "x").unwrap();
    let paths = ["src".to_owned(), "missing".to_owned()];
    let all = sources::scan(root.path(), &paths, &[], 5);
    assert_eq!(all.coverage, Coverage::Complete, "the folder, its three files and the missing path");
    assert_eq!(all.compare(&sources::scan(root.path(), &paths, &[], 5)), Difference::Same);
    // Two entries short: the last file is past the limit, and its edit can't be ruled out.
    let partial = sources::scan(root.path(), &paths, &[], 3);
    assert_eq!(partial.coverage, Coverage::Incomplete);
    std::fs::write(source.join("c.ts"), "edited").unwrap();
    assert_eq!(partial.compare(&sources::scan(root.path(), &paths, &[], 3)), Difference::Unknown);
    // A rename keeps every size, time and the count, but not the path.
    let before = sources::scan(root.path(), &paths, &[], 5);
    std::fs::rename(source.join("b.ts"), source.join("d.ts")).unwrap();
    assert_eq!(before.compare(&sources::scan(root.path(), &paths, &[], 5)), Difference::Changed);
    // Seeing more or less than before is a change too.
    assert_eq!(all.compare(&partial), Difference::Changed);
}

#[cfg(unix)]
#[test]
fn a_scan_that_can_t_read_a_folder_failed() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let locked = root.path().join("src/locked");
    std::fs::create_dir_all(&locked).unwrap();
    std::fs::write(locked.join("a.ts"), "x").unwrap();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = std::fs::read_dir(&locked).is_err();
    let scanned = sources::scan(root.path(), &["src".to_owned()], &[], MAX_SCANNED_ENTRIES);
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    // Permissions don't stop a superuser: there's nothing unreadable to test.
    if unreadable {
        assert!(
            matches!(&scanned.coverage, Coverage::Failed(error) if error.starts_with("src/locked: ")),
            "{scanned:?}"
        );
        assert_eq!(scanned.compare(&scanned), Difference::Unknown);
    }
}

#[test]
fn sources_past_the_scan_limit_build_on_opening_and_say_a_change_event_can_t_tell() {
    let root = tempfile::tempdir().unwrap();
    let package = package_with_a_bundle(root.path(), &["a.ts", "b.ts", "c.ts"]);
    let builds = RendererBuilds::with_records(root.path().to_path_buf(), false, None, 3);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    // The bundle is newer than every source scanned, but not every source was: it builds.
    builds.event("map", &definition, "opened").unwrap();
    assert_eq!(builds.snapshot(0)["builds"][0]["run"], 1);
    // An edit past the limit, and the build's own output, look alike: neither rebuilds, but it says it can't tell, once.
    std::fs::write(package.join("src/c.ts"), "edited").unwrap();
    builds.event("map", &definition, "changed").unwrap();
    builds.event("map", &definition, "changed").unwrap();
    let build = builds.snapshot(0)["builds"][0].clone();
    assert_eq!(build["run"], 1, "{build}");
    let told: Vec<_> = build["lines"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|line| line.as_str().is_some_and(|line| line.starts_with("Can't tell whether")))
        .collect();
    assert_eq!(told.len(), 1, "{build}");
    assert!(told[0].as_str().unwrap().contains("more than 3 files and folders"), "{build}");
    // A save still rebuilds, and an edit the scan sees is a change.
    builds.event("map", &definition, "saved").unwrap();
    assert_eq!(builds.snapshot(0)["builds"][0]["run"], 2);
    std::fs::write(package.join("src/a.ts"), "edited").unwrap();
    builds.event("map", &definition, "changed").unwrap();
    assert_eq!(builds.snapshot(0)["builds"][0]["run"], 3);
}

#[test]
fn a_successful_build_s_sources_decide_whether_opening_again_builds() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    std::fs::write(package.join("src/b.ts"), "x").unwrap();
    // It leaves a bundle older than its sources, as a checkout or a build that copies times might.
    let script = "node -e \"const fs = require('fs'); fs.mkdirSync('dist', {recursive: true}); fs.writeFileSync('dist/index.html', 'built'); fs.utimesSync('dist/index.html', 0, 0); console.log('built in 5ms')\"";
    std::fs::write(package.join("package.json"), json!({"scripts": {"build": script}}).to_string()).unwrap();
    let first = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    first.event("map", &definition, "opened").unwrap();
    let built = wait_for(&first, |build| build["exit"].is_number());
    assert_eq!(built["phase"], "built", "{built}");
    // Its own output is no change to its sources: nothing builds again.
    first.event("map", &definition, "changed").unwrap();
    assert_eq!(first.snapshot(0)["builds"][0]["run"], 1);
    // Shown again with a bundle older than its sources, but built from them as they are: it doesn't build.
    first.stop("map");
    first.event("map", &definition, "opened").unwrap();
    assert_eq!(first.state("map"), None);
    // Shown again after a rename that keeps every time: it builds.
    first.stop("map");
    std::fs::rename(package.join("src/b.ts"), package.join("src/c.ts")).unwrap();
    first.event("map", &definition, "opened").unwrap();
    let rebuilt = wait_for(&first, |build| build["exit"].is_number());
    assert_eq!(rebuilt["phase"], "built", "{rebuilt}");
    // A service that starts afresh reads the same record.
    first.stop_all();
    let later = builds(root.path(), false);
    later.event("map", &definition, "opened").unwrap();
    assert_eq!(later.state("map"), None);
    // But not for a bundle something else wrote since, whatever its size and time.
    later.stop("map");
    std::fs::write(package.join("dist/index.html"), "stale").unwrap();
    let bundle = std::fs::File::options().write(true).open(package.join("dist/index.html")).unwrap();
    bundle.set_modified(SystemTime::UNIX_EPOCH).unwrap();
    later.event("map", &definition, "opened").unwrap();
    assert_eq!(later.state("map").map(|state| state.phase), Some(Phase::Untrusted));
}

#[test]
fn a_one_shot_build_s_record_is_the_sources_it_started_with_saved_only_once_it_succeeds() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    let script = |script: &str| {
        std::fs::write(package.join("package.json"), json!({"scripts": {"build": script}}).to_string()).unwrap();
    };
    let saved = || record::read(&root.path().join("records"), &package);
    let first = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    // Two stages, the second after a source changed under the first: the bundle holds what the first stage read.
    script(
        "node -e \"const fs = require('fs'); fs.mkdirSync('dist', {recursive: true}); fs.writeFileSync('dist/index.html', 'built'); console.log('built in 1ms'); fs.writeFileSync('src/a.ts', 'edited'); console.log('build started...'); console.log('built in 1ms')\"",
    );
    let started = first.scan(
        &renderer_sources(&definition),
        &renderer_plan(first.root.as_path(), &definition).unwrap(),
    );
    first.event("map", &definition, "saved").unwrap();
    let built = wait_for(&first, |build| build["exit"].is_number());
    assert_eq!(built["phase"], "built", "{built}");
    assert!(
        matches!(saved(), Some(Record::Built { sources, .. }) if sources == started.digest),
        "{:?}",
        saved()
    );
    // A success line, then a failure: the record is unfinished, not the last one.
    script("node -e \"console.log('built in 1ms'); process.exit(1)\"");
    first.event("map", &definition, "saved").unwrap();
    let failed = wait_for(&first, |build| build["run"] == 2 && build["exit"].is_number());
    assert_eq!(failed["phase"], "failed", "{failed}");
    assert_eq!(saved(), Some(Record::Unfinished));
    first.stop_all();
    // A later service doesn't fall back on the bundle being newer than every source: it builds.
    let later = builds(root.path(), false);
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(package.join("dist/index.html"), "newer").unwrap();
    later.event("map", &definition, "opened").unwrap();
    assert_eq!(later.state("map").map(|state| state.phase), Some(Phase::Untrusted));
}

#[test]
fn only_the_run_that_last_claimed_a_record_publishes_it() {
    let root = tempfile::tempdir().unwrap();
    let (records, package) = (root.path().join("records"), root.path().join("r"));
    let older = record::claim(&records, &package, "watcher").unwrap();
    let newer = record::claim(&records, &package, "watcher").unwrap();
    assert!(!record::publish(&records, &package, &older, "old", "old bundle").unwrap());
    assert_eq!(record::read(&records, &package), Some(Record::Unfinished));
    assert!(record::publish(&records, &package, &newer, "new", "new bundle").unwrap());
    assert_eq!(
        record::read(&records, &package),
        Some(Record::Built {
            sources: "new".into(),
            bundle: "new bundle".into()
        })
    );
    assert_eq!(record::read(&records, &root.path().join("other")), None);
}

#[test]
fn a_stopped_run_s_end_changes_nothing_for_the_run_that_replaced_it() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"scripts": {"build": "node -e \"setTimeout(() => {}, 5000)\""}}).to_string(),
    )
    .unwrap();
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "saved").unwrap();
    wait_for(&builds, |build| build["running"] == true);
    // Stopped and shown again: the new build is run 1 too, and the stopped one ends after it starts.
    builds.stop("map");
    builds.event("map", &definition, "saved").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1000));
    let build = builds.snapshot(0)["builds"][0].clone();
    assert_eq!(
        (build["run"].as_u64(), build["running"].as_bool(), build["exit"].is_null()),
        (Some(1), Some(true), true),
        "{build}"
    );
    builds.stop_all();
}

#[test]
fn a_claim_made_while_another_build_writes_the_bundle_never_publishes() {
    let root = tempfile::tempdir().unwrap();
    let (records, package) = (root.path().join("records"), root.path().join("r"));
    let first = record::writer(&records, &package, "first").unwrap();
    let alone = record::claim(&records, &package, "first").unwrap();
    let second = record::writer(&records, &package, "second").unwrap();
    let overlapped = record::claim(&records, &package, "second").unwrap();
    assert!(!record::publish(&records, &package, &overlapped, "sources", "bundle").unwrap());
    assert!(!record::publish(&records, &package, &alone, "sources", "bundle").unwrap());
    // Once the other writer is gone, or died leaving its file, a claim is alone again.
    drop(first);
    std::fs::write(records.join(format!("{}.dead.writer", record::name(&package))), "").unwrap();
    let again = record::claim(&records, &package, "second").unwrap();
    assert!(record::publish(&records, &package, &again, "sources", "bundle").unwrap());
    drop(second);
}

#[cfg(unix)]
#[test]
fn a_finished_writer_isn_t_kept_live_by_a_child_another_thread_forked() {
    let root = tempfile::tempdir().unwrap();
    let (records, package) = (root.path().join("records"), root.path().join("r"));
    let first = record::writer(&records, &package, "first").unwrap();
    // A child between fork and exec, with nothing to do with the build, has the first writer's file open too.
    let child = crate::file_lock::ForkedChild::spawn();
    drop(first);
    let second = record::writer(&records, &package, "second").unwrap();
    let claim = record::claim(&records, &package, "second").unwrap();
    let published = record::publish(&records, &package, &claim, "sources", "bundle").unwrap();
    child.exec();
    drop(second);
    assert!(published, "the first writer had finished before the second claimed");
}

#[cfg(unix)]
#[test]
fn a_live_writer_overlaps_a_claim_while_a_forked_child_holds_every_writer_s_file() {
    let root = tempfile::tempdir().unwrap();
    let (records, package) = (root.path().join("records"), root.path().join("r"));
    let first = record::writer(&records, &package, "first").unwrap();
    let second = record::writer(&records, &package, "second").unwrap();
    let child = crate::file_lock::ForkedChild::spawn();
    // The second finishing lets go of its own lock, never the first's.
    drop(second);
    let third = record::writer(&records, &package, "third").unwrap();
    let overlapped = record::claim(&records, &package, "third").unwrap();
    let published_overlapped = record::publish(&records, &package, &overlapped, "sources", "bundle").unwrap();
    drop(first);
    let alone = record::claim(&records, &package, "third").unwrap();
    let published_alone = record::publish(&records, &package, &alone, "sources", "bundle").unwrap();
    child.exec();
    drop(third);
    assert_eq!((published_overlapped, published_alone), (false, true));
}

#[cfg(unix)]
#[test]
fn a_package_s_lock_ends_with_its_change_while_a_forked_child_holds_it() {
    let root = tempfile::tempdir().unwrap();
    let (records, package) = (root.path().join("records"), root.path().join("r"));
    let child = record::locked(&records, &package, |_| Ok(crate::file_lock::ForkedChild::spawn())).unwrap();
    let lock = std::fs::File::open(records.join(format!("{}.lock", record::name(&package)))).unwrap();
    let free = lock.try_lock().is_ok();
    drop(lock);
    child.exec();
    assert!(free, "the child's copy kept the package's lock");
}

#[test]
fn a_build_that_leaves_no_bundle_publishes_nothing() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"scripts": {"build": "node -e \"require('fs').mkdirSync('dist', {recursive: true})\""}}).to_string(),
    )
    .unwrap();
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "saved").unwrap();
    let done = wait_for(&builds, |build| build["exit"].is_number());
    assert_eq!(done["phase"], "built", "{done}");
    assert_eq!(record::read(&root.path().join("records"), &package), Some(Record::Unfinished));
    builds.stop_all();
}

#[test]
fn a_build_run_again_after_a_save_publishes_its_record() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("src/a.ts"), "x").unwrap();
    let script = "node -e \"const fs = require('fs'); setTimeout(() => { fs.mkdirSync('dist', {recursive: true}); fs.writeFileSync('dist/index.html', 'built'); console.log('built in 5ms') }, 500)\"";
    std::fs::write(package.join("package.json"), json!({"scripts": {"build": script}}).to_string()).unwrap();
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "saved").unwrap();
    wait_for(&builds, |build| build["running"] == true);
    std::fs::write(package.join("src/a.ts"), "saved while it built").unwrap();
    builds.event("map", &definition, "saved").unwrap();
    let again = wait_for(&builds, |build| build["run"] == 2 && build["exit"].is_number());
    assert_eq!(again["phase"], "built", "{again}");
    assert!(
        matches!(record::read(&root.path().join("records"), &package), Some(Record::Built { .. })),
        "the run after the first isn't overlapping it"
    );
    builds.stop_all();
}

#[cfg(unix)]
#[test]
fn a_build_s_processes_hold_its_writer_lock_after_npm_exits() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    let records = root.path().join("records");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    // It leaves a process behind that writes for another two seconds.
    let script = "node -e \"require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], {stdio: 'ignore'}).unref(); console.log('built in 1ms')\"";
    std::fs::write(package.join("package.json"), json!({"scripts": {"build": script}}).to_string()).unwrap();
    let builds = builds(root.path(), true);
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    builds.event("map", &definition, "saved").unwrap();
    wait_for(&builds, |build| build["exit"].is_number());
    let overlapped = record::claim(&records, &package, "another service").unwrap();
    assert!(!record::publish(&records, &package, &overlapped, "sources", "bundle").unwrap());
    std::thread::sleep(std::time::Duration::from_millis(2500));
    let alone = record::claim(&records, &package, "another service").unwrap();
    assert!(record::publish(&records, &package, &alone, "sources", "bundle").unwrap());
    builds.stop_all();
}

#[cfg(unix)]
#[test]
fn a_writer_file_that_can_t_be_read_counts_as_writing() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let (records, package) = (root.path().join("records"), root.path().join("r"));
    std::fs::create_dir_all(&records).unwrap();
    let theirs = records.join(format!("{}.theirs.writer", record::name(&package)));
    std::fs::write(&theirs, "").unwrap();
    std::fs::set_permissions(&theirs, std::fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = std::fs::File::open(&theirs).is_err();
    let claim = record::claim(&records, &package, "ours").unwrap();
    let published = record::publish(&records, &package, &claim, "sources", "bundle").unwrap();
    std::fs::set_permissions(&theirs, std::fs::Permissions::from_mode(0o644)).unwrap();
    // Permissions don't stop a superuser: there's nothing unreadable to test.
    if unreadable {
        assert!(!published);
        assert!(theirs.exists(), "a writer that may be live keeps its file");
    }
}

#[test]
fn two_services_in_one_process_building_one_package_neither_wait_nor_publish() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"scripts": {"build": "node -e \"setTimeout(() => { const fs = require('fs'); fs.mkdirSync('dist', {recursive: true}); fs.writeFileSync('dist/index.html', 'built'); console.log('built in 1ms') }, 1500)\""}})
            .to_string(),
    )
    .unwrap();
    let (first, second) = (builds(root.path(), true), builds(root.path(), true));
    let definition = json!({"renderer": {"bundle": "r/dist"}});
    first.event("map", &definition, "saved").unwrap();
    wait_for(&first, |build| build["running"] == true);
    let (sent, received) = std::sync::mpsc::channel();
    let starting = second.clone();
    let shown = definition.clone();
    std::thread::spawn(move || {
        starting.event("map", &shown, "saved").unwrap();
        sent.send(()).unwrap();
    });
    received
        .recv_timeout(std::time::Duration::from_secs(1))
        .expect("the second service's build started without waiting for the first's");
    wait_for(&first, |build| build["exit"].is_number());
    wait_for(&second, |build| build["exit"].is_number());
    assert_eq!(
        record::read(&root.path().join("records"), &package),
        Some(Record::Unfinished),
        "both left a bundle, but the first no longer owns the record and the second claimed it while the first wrote"
    );
    // Alone, the same build publishes.
    first.event("map", &definition, "saved").unwrap();
    wait_for(&first, |build| build["run"] == 2 && build["exit"].is_number());
    assert!(matches!(
        record::read(&root.path().join("records"), &package),
        Some(Record::Built { .. })
    ));
    first.stop_all();
    second.stop_all();
}

#[cfg(unix)]
#[test]
fn a_build_that_can_t_claim_its_record_doesn_t_start() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    let records = root.path().join("records");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::create_dir_all(&records).unwrap();
    std::fs::write(
        package.join("package.json"),
        json!({"scripts": {"build": "node -e \"console.log('built in 1ms')\""}}).to_string(),
    )
    .unwrap();
    std::fs::set_permissions(&records, std::fs::Permissions::from_mode(0o500)).unwrap();
    let unwritable = std::fs::write(records.join("probe"), "").is_err();
    let builds = builds(root.path(), true);
    builds.event("map", &json!({"renderer": {"bundle": "r/dist"}}), "saved").unwrap();
    let state = builds.state("map");
    std::fs::set_permissions(&records, std::fs::Permissions::from_mode(0o755)).unwrap();
    // Permissions don't stop a superuser: there's nothing unwritable to test.
    if unwritable {
        let state = state.unwrap();
        assert_eq!((state.phase, state.started), (Phase::Failed, false));
        assert!(state.error.unwrap().starts_with("Couldn't record that it's building"));
    }
    builds.stop_all();
}

#[cfg(unix)]
#[test]
fn a_build_that_exits_while_its_processes_still_write_publishes_nothing() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("r");
    std::fs::create_dir_all(package.join("node_modules")).unwrap();
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(package.join("dist/index.html"), "before").unwrap();
    // It exits at once, leaving a process that writes the bundle a second later.
    let script = "node -e \"require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => require(\\\"fs\\\").writeFileSync(\\\"dist/index.html\\\", \\\"after\\\"), 1000)'], {stdio: 'ignore'}).unref(); console.log('built in 1ms')\"";
    std::fs::write(package.join("package.json"), json!({"scripts": {"build": script}}).to_string()).unwrap();
    let builds = builds(root.path(), true);
    builds.event("map", &json!({"renderer": {"bundle": "r/dist"}}), "saved").unwrap();
    let done = wait_for(&builds, |build| build["exit"].is_number());
    assert_eq!(done["phase"], "built", "{done}");
    assert_eq!(record::read(&root.path().join("records"), &package), Some(Record::Unfinished));
    std::thread::sleep(std::time::Duration::from_millis(1500));
    builds.stop_all();
}

/// A renderer package whose `renderer.json` builds it with `node build.js` into `out`, the script being `script`.
fn package_with_a_command(root: &std::path::Path, script: &str) -> Value {
    let package = root.join("r");
    std::fs::create_dir_all(package.join("src")).unwrap();
    std::fs::write(package.join("src/view.ts"), "export {}").unwrap();
    std::fs::write(
        package.join("renderer.json"),
        json!({"format": "projections.renderer", "version": 0, "name": "map", "title": "Map", "handles": [],
            "build": {"command": ["node", "build.js"], "output": "out"}})
        .to_string(),
    )
    .unwrap();
    std::fs::write(package.join("build.js"), script).unwrap();
    json!({"renderer": {"source": "r"}})
}

/// Writes `out/index.html`, and the environment it ran with, counting its runs outside the package (not a source).
const WRITES_OUTPUT: &str = "const fs = require('fs'); fs.mkdirSync('out', {recursive: true}); \
    fs.appendFileSync('../runs', 'x'); fs.writeFileSync('out/index.html', 'built'); \
    fs.writeFileSync('out/env.json', JSON.stringify({tz: process.env.TZ, home: process.env.HOME ?? null})); console.log('done')";

#[test]
fn a_package_s_build_command_runs_and_only_a_build_that_succeeded_shows() {
    let root = tempfile::tempdir().unwrap();
    let definition = package_with_a_command(root.path(), WRITES_OUTPUT);
    let plan = renderer_plan(root.path(), &definition).unwrap();
    assert_eq!(
        plan,
        Plan {
            package: "r".into(),
            output: "r/out".into(),
            command: Some(vec!["node".into(), "build.js".into()])
        }
    );
    // Its sources are the package, less the output its build writes.
    assert_eq!(plan_sources(&definition, &plan), ["r"]);
    let builds = builds(root.path(), true);
    builds.event("map", &definition, "opened").unwrap();
    let done = wait_for(&builds, |build| build["exit"].is_number());
    assert_eq!(
        (done["phase"].as_str(), done["script"].as_str()),
        (Some("built"), Some("build")),
        "{done}"
    );
    assert_eq!(done["lines"][0], "> node build.js");
    assert_eq!(builds.unavailable("map"), None);
    // What it shows is only ever its latest build: there's no committed bundle to fall back on.
    assert!(!builds.bundled("map"));
    // Run as a custom extractor is: a fixed time zone, and nothing it wasn't granted.
    let environment: Value = serde_json::from_slice(&std::fs::read(root.path().join("r/out/env.json")).unwrap()).unwrap();
    assert_eq!(environment, json!({"tz": "UTC", "home": null}));
    // The output it wrote isn't a change to its sources: opening it again doesn't build.
    builds.stop("map");
    builds.event("map", &definition, "opened").unwrap();
    assert_eq!(std::fs::read_to_string(root.path().join("runs")).unwrap(), "x");

    std::fs::write(root.path().join("r/build.js"), "console.error('boom'); process.exit(2)").unwrap();
    builds.event("map", &definition, "saved").unwrap();
    let failed = wait_for(&builds, |build| build["phase"] == "failed" && build["exit"].is_number());
    assert_eq!(failed["error"], "node build.js exited with 2", "{failed}");
    let why = builds.unavailable("map").unwrap();
    assert!(why.contains("didn't build (`node build.js`)"), "{why}");
    builds.stop_all();
}

#[test]
fn a_package_that_gives_its_output_builds_nothing() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("r")).unwrap();
    std::fs::write(
        root.path().join("r/renderer.json"),
        json!({"format": "projections.renderer", "version": 0, "name": "map", "title": "Map", "handles": [], "output": "dist"}).to_string(),
    )
    .unwrap();
    let definition = json!({"renderer": {"source": "r"}});
    assert_eq!(renderer_plan(root.path(), &definition), None);
    assert_eq!(build_once(root.path(), &definition), Ok(()));
}

#[test]
fn a_one_shot_build_runs_only_when_its_output_is_missing_or_older_than_its_sources() {
    let root = tempfile::tempdir().unwrap();
    let definition = package_with_a_command(root.path(), WRITES_OUTPUT);
    let plan = renderer_plan(root.path(), &definition).unwrap();
    assert!(!output_current(root.path(), &definition, &plan));
    build_once(root.path(), &definition).unwrap();
    assert!(output_current(root.path(), &definition, &plan));
    build_once(root.path(), &definition).unwrap();
    assert_eq!(
        std::fs::read_to_string(root.path().join("runs")).unwrap(),
        "x",
        "a current output isn't rebuilt"
    );
    // A source newer than the output rebuilds it.
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(root.path().join("r/src/view.ts"), "export const edited = 1").unwrap();
    assert!(!output_current(root.path(), &definition, &plan));
    build_once(root.path(), &definition).unwrap();
    assert_eq!(std::fs::read_to_string(root.path().join("runs")).unwrap(), "xx");

    std::fs::write(
        root.path().join("r/build.js"),
        "console.log('compiling'); console.error('src/view.ts: nope'); process.exit(3)",
    )
    .unwrap();
    std::fs::remove_dir_all(root.path().join("r/out")).unwrap();
    let error = build_once(root.path(), &definition).unwrap_err();
    assert!(error.starts_with("`node build.js` exited with 3:\n"), "{error}");
    assert!(error.contains("compiling") && error.contains("src/view.ts: nope"), "{error}");
    std::fs::write(root.path().join("r/build.js"), "console.log('wrote nothing')").unwrap();
    let error = build_once(root.path(), &definition).unwrap_err();
    assert!(error.contains("wrote no r/out/index.html"), "{error}");
}

#[test]
fn a_package_at_the_repository_s_root_builds_and_its_output_isn_t_a_source() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(
        root.path().join("renderer.json"),
        json!({"format": "projections.renderer", "version": 0, "name": "map", "title": "Map", "handles": [],
            "build": {"command": ["node", "build.js"], "output": "out"}})
        .to_string(),
    )
    .unwrap();
    std::fs::write(root.path().join("view.ts"), "export {}").unwrap();
    let definition = json!({"renderer": {"source": "."}});
    let plan = renderer_plan(root.path(), &definition).unwrap();
    assert_eq!((plan.package.as_str(), plan.output.as_str()), (".", "out"));
    let sources = plan_sources(&definition, &plan);
    let before = sources::scan(root.path(), &sources, std::slice::from_ref(&plan.output), MAX_SCANNED_ENTRIES);
    std::fs::create_dir_all(root.path().join("out")).unwrap();
    std::fs::write(root.path().join("out/index.html"), "built").unwrap();
    let after = sources::scan(root.path(), &sources, std::slice::from_ref(&plan.output), MAX_SCANNED_ENTRIES);
    assert_eq!(
        before.compare(&after),
        Difference::Same,
        "the output it writes isn't a change to its sources"
    );
}

#[test]
fn a_one_shot_build_that_fails_after_writing_its_output_leaves_it_never_current() {
    let root = tempfile::tempdir().unwrap();
    let records = root.path().join("records");
    let definition = package_with_a_command(
        root.path(),
        "const fs = require('fs'); fs.mkdirSync('out', {recursive: true}); fs.writeFileSync('out/index.html', 'half'); process.exit(1)",
    );
    let plan = renderer_plan(root.path(), &definition).unwrap();
    assert!(once::build_once_in(Some(&records), root.path(), &definition).is_err());
    // Its index.html is newer than every source, but the run that wrote it didn't succeed.
    assert!(matches!(record::read(&records, &root.path().join("r")), Some(Record::Unfinished)));
    assert!(
        once::build_once_in(Some(&records), root.path(), &definition).is_err(),
        "it builds again rather than drawing it"
    );
    std::fs::write(root.path().join("r/build.js"), WRITES_OUTPUT).unwrap();
    once::build_once_in(Some(&records), root.path(), &definition).unwrap();
    assert!(matches!(record::read(&records, &root.path().join("r")), Some(Record::Built { .. })));
    assert_eq!(std::fs::read_to_string(root.path().join("runs")).unwrap(), "x");
    once::build_once_in(Some(&records), root.path(), &definition).unwrap();
    assert_eq!(
        std::fs::read_to_string(root.path().join("runs")).unwrap(),
        "x",
        "its record says it's current"
    );
    let _ = plan;
}
