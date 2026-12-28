mod support;
use projections_cli::{artifact, runtime::DefinitionChoice};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

#[cfg(unix)]
#[path = "../src/test_support.rs"]
mod test_support;

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap().trim().into()
}

fn fixture() -> tempfile::TempDir {
    fixture_in("sha1")
}

/// The fixture in a repository of Git's `format` object format (`sha1` or `sha256`).
fn fixture_in(format: &str) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    git(
        root.path(),
        &["init", "--template=", "--quiet", &format!("--object-format={format}")],
    );
    git(root.path(), &["config", "user.name", "Native fixture"]);
    git(root.path(), &["config", "user.email", "native@example.invalid"]);
    fs::write(root.path().join("file.txt"), "first").unwrap();
    commit(root.path());
    root
}

/// The fixture, defining the repository map as `repository-map`.
fn mapped_fixture() -> tempfile::TempDir {
    let root = fixture();
    fs::create_dir_all(root.path().join(".projections")).unwrap();
    fs::write(
        root.path().join(".projections/repository-map.json"),
        serde_json::to_vec(&json!({"id":"repository-map","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    commit(root.path());
    root
}

fn commit(root: &Path) -> String {
    git(root, &["add", "--all"]);
    git(root, &["commit", "--quiet", "-m", "fixture"]);
    git(root, &["rev-parse", "HEAD"])
}

fn state(label: &str) -> Value {
    json!({"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":label}],"relationships":[]})
}

fn definition(root: &Path, id: &str, command: Vec<String>) {
    fs::create_dir_all(root.join(".projections")).unwrap();
    fs::write(
        root.join(format!(".projections/{id}.json")),
        serde_json::to_vec(&json!({"id":id,"extractor":{"command":command},"renderer":"graph"})).unwrap(),
    )
    .unwrap();
}

/// A PATH with Git but no Node: a directory holding only a `git` symlink on Unix, and
/// on Windows the directory of `git.exe` (Git for Windows' `cmd`), which has no Node.
struct NoNode(#[allow(dead_code)] tempfile::TempDir, std::path::PathBuf);

impl NoNode {
    fn path(&self) -> &Path {
        &self.1
    }
}

fn no_node_path() -> NoNode {
    let directory = tempfile::tempdir().unwrap();
    let git = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|root| root.join(if cfg!(windows) { "git.exe" } else { "git" }))
        .find(|file| file.is_file())
        .unwrap()
        .canonicalize()
        .unwrap();
    #[cfg(unix)]
    let path = {
        std::os::unix::fs::symlink(git, directory.path().join("git")).unwrap();
        directory.path().to_owned()
    };
    #[cfg(not(unix))]
    let path = git.parent().unwrap().to_owned();
    assert!(!path.join("node").exists() && !path.join("node.exe").exists());
    NoNode(directory, path)
}

fn cli(root: &Path, path: &Path, args: &[&str]) -> Output {
    crate::support::projections()
        .args(args)
        .current_dir(root)
        .env_clear()
        .env("PATH", path)
        .env("LANG", "C.UTF-8")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap()
}

fn document(output: Output) -> Value {
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn clap_commands_and_native_collection_do_not_require_node() {
    let repo = fixture();
    let path = no_node_path();
    let help = cli(repo.path(), path.path(), &["--help"]);
    assert!(help.status.success());
    assert!(String::from_utf8_lossy(&help.stdout).contains("how a change reshapes them"));
    let catalog = document(cli(repo.path(), path.path(), &["extractor", "list", "--json"]));
    assert_eq!(
        catalog["extractors"].as_array().unwrap().len(),
        projections_extractor_catalog::IDS.len()
    );
    assert!(
        cli(repo.path(), path.path(), &["init", "files", "--extractor", "repository-map"])
            .status
            .success()
    );
    let first = document(cli(repo.path(), path.path(), &["show", "-p", "files", "--json"]));
    assert_eq!(first["format"], "projections.extraction");
    assert!(
        first["extraction"]["entities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["label"] == "file.txt")
    );
    let before = commit(repo.path());
    fs::write(repo.path().join("added.txt"), "after").unwrap();
    let after = commit(repo.path());
    let comparison = document(cli(
        repo.path(),
        path.path(),
        &["compare", &format!("{before}..{after}"), "-p", "files", "--json"],
    ));
    assert!(
        comparison["comparison"]["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| change["status"] == "added")
    );
    assert_eq!(comparison["comparator"]["id"], "default");
    assert_eq!(document(cli(repo.path(), path.path(), &["show", "--all", "--json"]))["failed"], 0);
    let snapshot = repo.path().join("snapshot.json");
    fs::write(&snapshot, serde_json::to_vec(&first).unwrap()).unwrap();
    assert_eq!(
        document(cli(repo.path(), path.path(), &["validate", "snapshot.json", "--json"]))["valid"],
        true
    );
    assert_eq!(
        document(cli(
            repo.path(),
            path.path(),
            &[
                "compare",
                "--before-extraction",
                "snapshot.json",
                "--after-extraction",
                "snapshot.json",
                "--json"
            ]
        ))["comparison"]["changes"],
        json!([])
    );
    // Saved extractions run no extractor; --trust only lets a custom renderer draw them.
    assert!(
        cli(
            repo.path(),
            path.path(),
            &[
                "compare",
                "--before-extraction",
                "snapshot.json",
                "--after-extraction",
                "snapshot.json",
                "--trust"
            ]
        )
        .status
        .success()
    );
    assert!(
        !cli(repo.path(), path.path(), &["pr", "1", "-R", "example/tiny", "--trust"])
            .status
            .success()
    );
}

/// A Git bundled in an application (the GitHub Copilot app's) finds its
/// helpers, such as `git-remote-https` for a partial clone's lazy fetches,
/// only through `GIT_EXEC_PATH`. This `git` fails as that one would when the
/// variable doesn't reach it, so every Git call (the runner's, and a built-in
/// extractor's reading a commit from Git objects) must pass it through.
#[test]
#[cfg(unix)]
fn git_finds_its_own_programs_through_the_exec_path() {
    use std::os::unix::fs::PermissionsExt;
    let real = no_node_path();
    let exec_path = Command::new(real.path().join("git")).arg("--exec-path").output().unwrap();
    let exec_path = String::from_utf8(exec_path.stdout).unwrap().trim().to_owned();
    let bundled = tempfile::tempdir().unwrap();
    let wrapper = bundled.path().join("git");
    fs::write(
        &wrapper,
        format!(
            "#!/bin/sh\n[ \"$GIT_EXEC_PATH\" = '{exec_path}' ] || {{ echo \"git: 'remote-https' is not a git command.\" >&2; exit 128; }}\nexec '{}' \"$@\"\n",
            real.path().join("git").display()
        ),
    )
    .unwrap();
    fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755)).unwrap();
    let repo = fixture();
    fs::create_dir_all(repo.path().join(".projections")).unwrap();
    fs::write(
        repo.path().join(".projections/files.json"),
        serde_json::to_vec(&json!({"id":"files","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    let before = commit(repo.path());
    fs::write(repo.path().join("added.txt"), "after").unwrap();
    let after = commit(repo.path());
    let output = crate::support::projections()
        .args(["compare", &format!("{before}..{after}"), "-p", "files", "--json"])
        .current_dir(repo.path())
        .env_clear()
        .env("PATH", bundled.path())
        .env("LANG", "C.UTF-8")
        .env("GIT_EXEC_PATH", &exec_path)
        .output()
        .unwrap();
    let comparison = document(output);
    assert!(
        comparison["comparison"]["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| change["status"] == "added"),
        "{comparison}"
    );
}

#[test]
#[cfg_attr(windows, ignore = "Runs a /bin/sh extractor")]
fn native_argv_trust_preflight_is_for_both_revisions() {
    let root = fixture();
    let marker = root.path().join("must-not-run");
    let encoded = serde_json::to_string(&state("old")).unwrap();
    definition(
        root.path(),
        "service",
        vec![
            "/bin/sh".into(),
            "-c".into(),
            format!("printf '%s' '{}'; printf ran > '{}'", encoded, marker.display()),
        ],
    );
    let before = commit(root.path());
    fs::write(
        root.path().join(".projections/service.json"),
        serde_json::to_vec(&json!({"id":"service","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    let after = commit(root.path());
    assert!(
        crate::support::runner(root.path().into(), false)
            .with_executable(env!("CARGO_BIN_EXE_projections"))
            .compare("service", &before, &after)
            .unwrap_err()
            .to_string()
            .contains("both selected revisions")
    );
    assert!(!marker.exists());
    assert_eq!(
        crate::support::runner(root.path().into(), true)
            .with_executable(env!("CARGO_BIN_EXE_projections"))
            .show("service", &before, None)
            .unwrap()["extraction"]["entities"][0]["label"],
        "old"
    );
    assert!(marker.exists());
}

#[test]
#[cfg_attr(windows, ignore = "Runs /bin/sh process trees; tests/windows.rs covers Job Object supervision")]
fn failed_process_retains_bounded_raw_output_and_deadline_cleans_descendants() {
    let root = fixture();
    let runner = crate::support::runner(root.path().into(), true).with_executable(env!("CARGO_BIN_EXE_projections"));
    let env = runner.environment(&[]).unwrap();
    let failed = runner
        .run_argv(
            &[
                "/bin/sh".into(),
                "-c".into(),
                "printf partial; printf diagnostic >&2; exit 7".into(),
            ],
            root.path(),
            None,
            1000,
            &env,
        )
        .unwrap_err();
    assert!(failed.to_string().contains("diagnostic"));
    let outputs = runner.outputs.lock().unwrap();
    assert_eq!(outputs[0]["stdout"], "partial");
    assert_eq!(outputs[0]["stderr"], "diagnostic");
    drop(outputs);
    let marker = root.path().join("late");
    let start = Instant::now();
    assert!(
        runner
            .run_argv(
                &[
                    "/bin/sh".into(),
                    "-c".into(),
                    format!("( /bin/sleep 1; printf leaked > '{}' ) & /bin/sleep 5", marker.display())
                ],
                root.path(),
                None,
                40,
                &env
            )
            .unwrap_err()
            .to_string()
            .contains("timed out")
    );
    assert!(start.elapsed() < Duration::from_secs(1));
    std::thread::sleep(Duration::from_millis(1200));
    assert!(!marker.exists());
    let cancelled = runner.clone();
    cancelled.cancel.store(true, Ordering::SeqCst);
    assert!(
        cancelled
            .run_argv(&["/bin/sh".into()], root.path(), None, 1000, &env)
            .unwrap_err()
            .to_string()
            .contains("cancelled")
    );
}

#[test]
#[cfg_attr(windows, ignore = "Runs /bin/sh and /usr/bin/head; tests/windows.rs covers the output bound")]
fn output_limit_cannot_race_a_successful_fast_exit() {
    let root = fixture();
    let runner = crate::support::runner(root.path().into(), true).with_executable(env!("CARGO_BIN_EXE_projections"));
    let error = runner
        .run_argv(
            &["/bin/sh".into(), "-c".into(), "/usr/bin/head -c 9000000 /dev/zero".into()],
            root.path(),
            None,
            5000,
            &runner.environment(&[]).unwrap(),
        )
        .unwrap_err();
    assert!(error.to_string().contains("exceeded"), "{error:#}");
    let output = runner.outputs.lock().unwrap();
    assert!(output[0]["stdout"].as_str().unwrap().len() <= 8 * 1024 * 1024);
}

#[test]
fn bookmarks_normalize_defaults_and_batches_retain_unknown_ids() {
    let root = mapped_fixture();
    let revision = git(root.path(), &["rev-parse", "HEAD"]);
    fs::write(
        root.path().join(".projections-bookmarks.json"),
        serde_json::to_vec(&json!({"format":"projections.bookmarks","version":0,"bookmarks":[
            {"id":"scenario","title":"Native scenario","projectionId":"repository-map","before":revision}
        ]}))
        .unwrap(),
    )
    .unwrap();
    let runner = crate::support::runner(root.path().into(), false).with_executable(env!("CARGO_BIN_EXE_projections"));
    assert_eq!(runner.bookmarks("working-tree").unwrap()["bookmarks"][0]["after"], "working-tree");
    let batch = runner
        .show_all("working-tree", &["repository-map".into(), "missing".into()])
        .unwrap();
    assert_eq!(batch["failed"], 1);
    assert!(
        batch["results"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["status"] == "extracted")
    );
    let bookmark = runner.compare_bookmarks("working-tree", &[], &DefinitionChoice::Default).unwrap();
    assert_eq!(bookmark["failed"], 0);
}

/// Bookmarks of a projection that runs repository code, run without --trust,
/// fail with one message naming them and --trust, not one error per bookmark.
#[test]
#[cfg(unix)]
fn bookmarks_needing_trust_say_so_once() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    let a = git(repo, &["rev-parse", "HEAD"]);
    fs::write(repo.join("more.txt"), "second").unwrap();
    let b = commit(repo);
    let encoded = serde_json::to_string(&state("one")).unwrap();
    definition(
        repo,
        "tool",
        vec!["/bin/sh".into(), "-c".into(), format!("cat >/dev/null; printf '%s' '{encoded}'")],
    );
    fs::write(
        repo.join(".projections-bookmarks.json"),
        serde_json::to_vec(&json!({"format":"projections.bookmarks","version":0,"bookmarks":[
            {"id":"first","title":"First","projectionId":"tool","before":a,"after":b},
            {"id":"second","title":"Second","projectionId":"tool","before":a,"after":b}
        ]}))
        .unwrap(),
    )
    .unwrap();
    commit(repo);
    let (ok, stdout, stderr) = run(repo, path.path(), &["bookmark", "run"]);
    assert!(!ok);
    assert!(!stdout.contains("Error:"), "{stdout}");
    assert!(
        stderr.contains(
            "2 bookmarks (first, second) compare projections that run repository code (tool): review them, then run again with --trust"
        ),
        "{stderr}"
    );
    let (ok, stdout, stderr) = run(repo, path.path(), &["bookmark", "run", "--trust"]);
    assert!(ok, "{stdout}\n{stderr}");
}

#[test]
fn bookmarks_saved_before_their_projection_was_written_compare_with_the_working_tree_definition() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    let a = git(repo, &["rev-parse", "HEAD"]);
    fs::write(repo.join("more.txt"), "second").unwrap();
    let b = commit(repo);
    // A projection authored after both of the bookmark's revisions, not yet committed.
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::write(
        repo.join(".projections/late.json"),
        serde_json::to_vec(&json!({"id":"late","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    fs::write(
        repo.join(".projections-bookmarks.json"),
        serde_json::to_vec(&json!({"format":"projections.bookmarks","version":0,"bookmarks":[
            {"id":"earlier","title":"Earlier","projectionId":"late","before":a,"after":b}
        ]}))
        .unwrap(),
    )
    .unwrap();

    let (ok, stdout, stderr) = run(repo, path.path(), &["bookmark", "run", "--json"]);
    assert!(ok, "{stdout}\n{stderr}");
    let batch: Value = serde_json::from_str(&stdout).unwrap();
    let result = &batch["results"][0];
    assert_eq!(result["status"], "changed", "{result}");
    assert!(
        result["notices"][0].as_str().unwrap().contains(
            "Neither revision of bookmark earlier defines projection late, so both were extracted with the working tree's definition"
        ),
        "{result}"
    );
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &["bookmark", "run", "--definition-revision", "working-tree", "--json"],
    );
    assert!(ok, "{stdout}\n{stderr}");

    // Naming a side that doesn't define it fails, suggesting what would work.
    let (ok, stdout, _) = run(repo, path.path(), &["bookmark", "run", "--definition", "base", "--json"]);
    assert!(!ok);
    let message = first_document(&stdout)["results"][0]["diagnostics"][0]["message"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(message.contains("--definition-revision working-tree"), "{message}");
    assert!(!message.contains("--definition head"), "{message}");
    let range = format!("{a}..{b}");
    // By default, compare falls back to the working tree's definition, as bookmarks do, and says so once.
    let (ok, stdout, stderr) = run(repo, path.path(), &["compare", &range, "-p", "late"]);
    assert!(ok, "{stdout}\n{stderr}");
    let note = "Neither revision defines projection late, so both were extracted with the working tree's definition.";
    assert_eq!(stdout.matches(note).count(), 1, "{stdout}");
    let (ok, stdout, stderr) = run(repo, path.path(), &["compare", &range, "-p", "late", "--json"]);
    assert!(ok, "{stderr}");
    assert_eq!(first_document(&stdout)["notices"][0], note, "{stdout}");
    // Naming a side insists on it.
    let (ok, _, stderr) = run(repo, path.path(), &["compare", &range, "-p", "late", "--definition", "base"]);
    assert!(
        !ok && stderr.contains("not defined at the base or the head revision")
            && stderr.contains("--definition-revision working-tree")
            && !stderr.contains("--definition head"),
        "{stderr}"
    );
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["compare", &range, "-p", "late", "--definition-revision", "working-tree", "--json"],
    );
    assert!(ok, "{stderr}");

    // show falls back the same way, for the one revision it extracts, and says so once.
    let (ok, stdout, stderr) = run(repo, path.path(), &["show", &a, "-p", "late"]);
    assert!(ok, "{stdout}\n{stderr}");
    let shown = format!("{a} doesn't define projection late, so it was extracted with the working tree's definition.");
    assert_eq!(stdout.matches(&shown).count(), 1, "{stdout}");
    let (ok, stdout, stderr) = run(repo, path.path(), &["show", &a, "-p", "late", "--json"]);
    assert!(ok && stderr.contains(&shown), "{stderr}");
    assert_eq!(first_document(&stdout)["provenance"]["revision"]["commit"], json!(a), "{stdout}");

    // A bare clone has no working tree to fall back to, so it keeps the usual diagnostic, which doesn't claim to have
    // read one.
    let clones = tempfile::tempdir().unwrap();
    git(
        clones.path(),
        &["clone", "--quiet", "--bare", &repo.display().to_string(), "bare.git"],
    );
    let (ok, _, stderr) = run(&clones.path().join("bare.git"), path.path(), &["compare", &range, "-p", "late"]);
    assert!(
        !ok && stderr.contains("not defined at the base or the head revision, or HEAD")
            && !stderr.contains("working tree")
            && !stderr.contains("Bare repository"),
        "{stderr}"
    );
    let (ok, _, stderr) = run(&clones.path().join("bare.git"), path.path(), &["show", &a, "-p", "late"]);
    assert!(!ok && !stderr.contains("working tree's definition"), "{stderr}");

    // Once a compared revision defines it, that definition applies, as in CI: no fallback.
    let c = commit(repo);
    let (ok, _, stderr) = run(repo, path.path(), &["compare", &format!("{b}..{c}"), "-p", "late"]);
    assert!(
        !ok && stderr.contains("not defined at the base revision") && stderr.contains("--definition head"),
        "{stderr}"
    );
}

/// Definitions a revision has but that can't be read aren't taken for none, so
/// compare reports them rather than falling back to the working tree's.
#[test]
#[cfg(unix)]
fn compare_does_not_take_unreadable_definitions_for_absent_ones() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    std::os::unix::fs::symlink("elsewhere", repo.join(".projections")).unwrap();
    let a = commit(repo);
    fs::write(repo.join("more.txt"), "second").unwrap();
    let b = commit(repo);
    fs::remove_file(repo.join(".projections")).unwrap();
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::write(
        repo.join(".projections/late.json"),
        serde_json::to_vec(&json!({"id":"late","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    let (ok, _, stderr) = run(repo, path.path(), &["compare", &format!("{a}..{b}"), "-p", "late"]);
    assert!(!ok && stderr.contains("Definition path must be a regular directory"), "{stderr}");
}

#[test]
fn deleted_directories_and_symlink_source_roots_are_handled_explicitly() {
    let root = mapped_fixture();
    fs::create_dir(root.path().join("removed")).unwrap();
    fs::write(root.path().join("removed/file"), "old").unwrap();
    commit(root.path());
    fs::remove_file(root.path().join("removed/file")).unwrap();
    fs::remove_dir(root.path().join("removed")).unwrap();
    assert!(
        crate::support::runner(root.path().into(), false)
            .with_executable(env!("CARGO_BIN_EXE_projections"))
            .show("repository-map", "working-tree", None)
            .is_ok()
    );
    #[cfg(unix)]
    {
        // Read in place, an escaping symlink is listed as what it is and never
        // followed; only a materialization would have to refuse to write it.
        std::os::unix::fs::symlink("/etc/passwd", root.path().join("escape")).unwrap();
        let document = crate::support::runner(root.path().into(), false)
            .with_executable(env!("CARGO_BIN_EXE_projections"))
            .show("repository-map", "working-tree", None)
            .unwrap();
        let escape = document["extraction"]["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entity| entity["id"] == "file:escape")
            .unwrap();
        assert_eq!(escape["kind"], "symlink");
        assert_eq!(escape["data"]["size"], "/etc/passwd".len());
    }
}

#[test]
#[cfg_attr(windows, ignore = "Runs a /bin/sh extractor; tests/windows.rs covers export and validation")]
fn custom_native_workflow_exports_and_validates_without_node() {
    let root = fixture();
    let path = no_node_path();
    let raw = serde_json::to_string(&state("native")).unwrap();
    definition(
        root.path(),
        "custom",
        vec!["/bin/sh".into(), "-c".into(), format!("printf '%s' '{raw}'")],
    );
    let revision = commit(root.path());
    assert!(!cli(root.path(), path.path(), &["show", "-p", "custom"]).status.success());
    let output = cli(
        root.path(),
        path.path(),
        &[
            "show",
            &revision,
            "-p",
            "custom",
            "--trust",
            "--output",
            "snapshot with spaces.json",
        ],
    );
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    assert!(output.stdout.is_empty());
    let saved = fs::read_to_string(root.path().join("snapshot with spaces.json")).unwrap();
    assert!(
        saved.starts_with("{\n  \"") && saved.ends_with("\n}\n"),
        "a saved document is pretty-printed: {saved}"
    );
    let snapshot: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(snapshot["extraction"]["entities"][0]["label"], "native");
    assert_eq!(
        document(cli(root.path(), path.path(), &["validate", "snapshot with spaces.json", "--json"]))["format"],
        "projections.extraction"
    );
}

#[test]
fn artifacts_reject_duplicate_keys_and_no_overwrite_outputs() {
    assert!(artifact::parse(r#"{"a":1,"a":2}"#).is_err());
    let root = mapped_fixture();
    let path = no_node_path();
    let target = root.path().join("kept.json");
    fs::write(&target, b"preserve").unwrap();
    assert!(
        !cli(root.path(), path.path(), &["show", "-p", "repository-map", "--output", "kept.json"])
            .status
            .success()
    );
    assert_eq!(fs::read(target).unwrap(), b"preserve");
}

#[test]
#[cfg_attr(windows, ignore = "Uses /bin/sh gh and git stand-ins")]
fn native_pr_acquires_actual_immutable_git_objects_and_never_grants_trust() {
    acquires_pull_request("sha1");
}

#[test]
#[cfg_attr(windows, ignore = "Uses /bin/sh gh and git stand-ins")]
fn native_pr_acquires_a_sha256_repository_s_commits() {
    acquires_pull_request("sha256");
}

/// `projections pr` on a repository of Git's `format` object format: it fetches the pull request's actual commits
/// into its cache and compares them, running nothing it wasn't trusted to.
fn acquires_pull_request(format: &str) {
    let root = fixture_in(format);
    let marker = root.path().join("must-not-execute");
    fs::create_dir_all(root.path().join(".projections")).unwrap();
    fs::write(
        root.path().join(".projections/files.json"),
        serde_json::to_vec(&json!({"id":"files","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    definition(
        root.path(),
        "custom",
        vec!["/bin/sh".into(), "-c".into(), format!("printf ran > '{}'", marker.display())],
    );
    let before = commit(root.path());
    fs::write(root.path().join("new.txt"), "actual PR change").unwrap();
    let after = commit(root.path());
    let (output, args) = review_pull_request(root.path(), &before, &after, &["--json", "--id", "files", "--id", "custom"]);
    assert!(!output.status.success(), "Per-item trust failure must set unsuccessful exit");
    let review = first_document(&String::from_utf8_lossy(&output.stdout));
    assert_eq!(review["execution"], "untrusted");
    assert_eq!(review["mergeBase"], before);
    assert_eq!(review["head"], after);
    assert_eq!(review["fork"], true);
    assert_eq!(review["comparisons"]["failed"], 1);
    assert!(!marker.exists());
    assert!(
        review["comparisons"]["results"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == "files" && item["status"] == "changed")
    );
    assert!(args.contains("protocol.file.allow=never\0"));
    assert!(args.contains("protocol.ext.allow=never\0"));
    assert!(args.contains("https://github.com/example/tiny.git\0"));
    assert!(args.contains("credential.helper=!gh auth git-credential\0"));
}

#[test]
#[cfg_attr(windows, ignore = "Uses /bin/sh gh and git stand-ins")]
fn pr_reads_only_the_pull_request_s_committed_definitions_and_says_so() {
    let root = fixture();
    let before = git(root.path(), &["rev-parse", "HEAD"]);
    fs::write(root.path().join("new.txt"), "actual PR change").unwrap();
    let after = commit(root.path());
    // Adopted in the checkout but never committed, so neither of the pull request's revisions defines it.
    fs::create_dir_all(root.path().join(".projections")).unwrap();
    fs::write(
        root.path().join(".projections/files.json"),
        serde_json::to_vec(&json!({"id":"files","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();

    // Nothing to compare is a failure that says where pr looked, not "0 of 0 projections succeeded".
    let (output, _) = review_pull_request(root.path(), &before, &after, &[]);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success(), "{stdout}\n{stderr}");
    assert!(!stdout.contains("0 of 0"), "{stdout}");
    assert!(
        stderr.contains(&format!("Neither the merge base ({before}) nor the head ({after})"))
            && stderr.contains("defines any projections")
            && stderr.contains("never a local checkout's working tree"),
        "{stderr}"
    );

    // A named projection neither revision defines says pr didn't read the working tree, rather than that it did.
    let (output, _) = review_pull_request(root.path(), &before, &after, &["--json", "--id", "files"]);
    assert!(!output.status.success());
    let review = first_document(&String::from_utf8_lossy(&output.stdout));
    let message = review["comparisons"]["results"][0]["diagnostics"][0]["message"].as_str().unwrap();
    assert!(
        message.starts_with(
            "Projection files is not defined at the base or the head revision. projections pr reads only the definitions committed at the pull request's merge base and head, never a local checkout's working tree"
        ) && message.contains(&format!("not defined in \"{before}\"")),
        "{message}"
    );

    // A built-in the comparison finds by ID keeps its own failure, though the revisions define only other projections.
    fs::write(root.path().join("package.json"), "{ not json").unwrap();
    let before = commit(root.path());
    fs::write(root.path().join("new.txt"), "another PR change").unwrap();
    let after = commit(root.path());
    let (output, _) = review_pull_request(root.path(), &before, &after, &["--json", "--id", "workspace-dependencies"]);
    assert!(!output.status.success());
    let review = first_document(&String::from_utf8_lossy(&output.stdout));
    let item = &review["comparisons"]["results"][0];
    let message = item["diagnostics"][0]["message"].as_str().unwrap();
    assert!(item["status"] == "error" && !message.contains("is not defined"), "{item}");

    // A head whose definitions can't be read doesn't stop a named projection the merge base defines.
    let before = after;
    fs::remove_dir_all(root.path().join(".projections")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink("elsewhere", root.path().join(".projections")).unwrap();
    let after = commit(root.path());
    let (output, _) = review_pull_request(root.path(), &before, &after, &["--json", "--id", "files"]);
    let review = first_document(&String::from_utf8_lossy(&output.stdout));
    let item = &review["comparisons"]["results"][0];
    assert!(output.status.success() && item["status"] != "error", "{item}");

    // A projection both revisions define keeps its own failure, even when the comparison can't read its definition.
    fs::remove_file(root.path().join(".projections")).unwrap();
    fs::create_dir_all(root.path().join(".projections")).unwrap();
    fs::write(
        root.path().join(".projections/files.json"),
        serde_json::to_vec(&json!({"id":"files","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    fs::write(root.path().join(".github"), "a file where a definition directory goes").unwrap();
    let before = commit(root.path());
    fs::write(root.path().join("new.txt"), "a last PR change").unwrap();
    let after = commit(root.path());
    let (output, _) = review_pull_request(root.path(), &before, &after, &["--json", "--id", "files"]);
    let review = first_document(&String::from_utf8_lossy(&output.stdout));
    let item = &review["comparisons"]["results"][0];
    let message = item["diagnostics"][0]["message"].as_str().unwrap_or_default();
    assert!(
        message.contains("Definition path must be a regular directory") && !message.contains("projections pr reads only"),
        "{item}"
    );
    // And so does a built-in that one of them would supply.
    let (output, _) = review_pull_request(root.path(), &before, &after, &["--json", "--id", "workspace-dependencies"]);
    let review = first_document(&String::from_utf8_lossy(&output.stdout));
    let item = &review["comparisons"]["results"][0];
    let message = item["diagnostics"][0]["message"].as_str().unwrap_or_default();
    assert!(message.contains("Definition path must be a regular directory"), "{item}");
}

/// Runs `projections pr 11 -R example/tiny` with `arguments` in `root`, through `gh` and `git` stand-ins: `gh` answers
/// with the metadata of a pull request from `before` to `after`, and `git fetch` fetches those commits from `root`.
/// Its output, and the arguments `git fetch` was given, each followed by a NUL.
fn review_pull_request(root: &Path, before: &str, after: &str, arguments: &[&str]) -> (Output, String) {
    let tools = tempfile::tempdir().unwrap();
    let actual_git = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|root| root.join("git"))
        .find(|file| file.is_file())
        .unwrap()
        .canonicalize()
        .unwrap();
    let git_core = String::from_utf8(Command::new(&actual_git).arg("--exec-path").output().unwrap().stdout).unwrap();
    assert!(!Path::new(git_core.trim()).join("node").exists());
    let metadata = json!({"html_url":"https://github.com/example/tiny/pull/11","base":{"sha":before,"repo":{"id":1,"full_name":"example/tiny"}},"head":{"sha":after,"repo":{"id":2,"full_name":"example/fork"}}});
    let receipt = tools.path().join("fetch-argv");
    let gh = tools.path().join("gh");
    let git = tools.path().join("git");
    let gh_script = format!("#!/bin/sh\n[ \"$1\" = api ] || exit 2\nprintf '%s' '{}'\n", metadata);
    let git_script = format!(
        "#!/bin/sh\nfor argument in \"$@\"; do\nif [ \"$argument\" = fetch ]; then\nprintf '%s\\0' \"$@\" > '{}'\nexec '{}' --git-dir \"$PWD\" -c protocol.file.allow=always fetch --quiet --no-auto-maintenance '{}' '{}:refs/projections/base' '{}:refs/projections/head'\nfi\ndone\nexec '{}' \"$@\"\n",
        receipt.display(),
        actual_git.display(),
        root.display(),
        before,
        after,
        actual_git.display()
    );
    for (file, script) in [(&gh, &gh_script), (&git, &git_script)] {
        #[cfg(unix)]
        test_support::write_executable(file, script);
        #[cfg(not(unix))]
        fs::write(file, script).unwrap();
    }
    let output = crate::support::projections()
        .args(["pr", "11", "-R", "example/tiny"])
        .args(arguments)
        .current_dir(root)
        .env_clear()
        .env("PATH", std::env::join_paths([tools.path(), Path::new(git_core.trim())]).unwrap())
        .env("GH_TOKEN", "offline-native-pr-proof-not-a-credential")
        .output()
        .unwrap();
    let args = String::from_utf8(fs::read(receipt).unwrap()).unwrap();
    (output, args)
}

/// A pull request whose fetch outgrows the cache `projections pr` bounds it to: the CLI stops the fetch itself, and
/// says so, never that an extractor failed or that the cancellation came from elsewhere.
#[test]
#[cfg_attr(windows, ignore = "Uses /bin/sh gh and git stand-ins")]
fn a_pull_request_too_large_for_its_cache_is_reported_as_such() {
    let root = fixture();
    fs::create_dir_all(root.path().join(".projections")).unwrap();
    fs::write(
        root.path().join(".projections/files.json"),
        serde_json::to_vec(&json!({"id":"files","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    let base = commit(root.path());
    fs::write(root.path().join("new.txt"), "a large pull request's change").unwrap();
    let head = commit(root.path());
    // The pull request's remote: a bare repository holding the head as GitHub does, under refs/pull/11/head.
    let remote = tempfile::tempdir().unwrap();
    let served = remote.path().join("tiny.git");
    git(
        remote.path(),
        &[
            "clone",
            "--bare",
            "--quiet",
            root.path().to_str().unwrap(),
            served.to_str().unwrap(),
        ],
    );
    git(
        remote.path(),
        &["--git-dir", served.to_str().unwrap(), "update-ref", "refs/pull/11/head", &head],
    );
    let tools = tempfile::tempdir().unwrap();
    let actual_git = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|root| root.join("git"))
        .find(|file| file.is_file())
        .unwrap()
        .canonicalize()
        .unwrap();
    let git_core = String::from_utf8(Command::new(&actual_git).arg("--exec-path").output().unwrap().stdout).unwrap();
    let metadata = json!({"html_url":"https://github.com/example/tiny/pull/11","base":{"sha":base,"repo":{"id":1,"full_name":"example/tiny"}},"head":{"sha":head,"repo":{"id":1,"full_name":"example/tiny"}}});
    let gh_script = format!("#!/bin/sh\n[ \"$1\" = api ] || exit 2\nprintf '%s' '{metadata}'\n");
    // A slow transfer whose incoming pack is already past the cache's bound (a sparse file: no disk is used), then
    // the fetch from the served remote.
    let git_script = format!(
        "#!/bin/sh\nfor argument in \"$@\"; do\nif [ \"$argument\" = fetch ]; then\n/bin/dd if=/dev/zero of=\"$PWD/objects/pack/tmp_pack_incoming\" bs=1 count=0 seek=314572800 2>/dev/null\n/bin/sleep 20\nexec '{git}' --git-dir \"$PWD\" -c protocol.file.allow=always fetch --quiet --no-auto-maintenance '{served}' 'refs/pull/11/head:refs/projections/head' '{base}:refs/projections/base'\nfi\ndone\nexec '{git}' \"$@\"\n",
        git = actual_git.display(),
        served = served.display(),
    );
    for (file, script) in [(tools.path().join("gh"), &gh_script), (tools.path().join("git"), &git_script)] {
        #[cfg(unix)]
        test_support::write_executable(&file, script);
        #[cfg(not(unix))]
        fs::write(file, script).unwrap();
    }
    let cache = tempfile::tempdir().unwrap();
    let start = Instant::now();
    let output = crate::support::projections()
        .args(["pr", "11", "-R", "example/tiny", "--json", "--id", "files"])
        .arg("--cache")
        .arg(cache.path())
        .current_dir(root.path())
        .env_clear()
        .env("PATH", std::env::join_paths([tools.path(), Path::new(git_core.trim())]).unwrap())
        .env("GH_TOKEN", "offline-native-pr-proof-not-a-credential")
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success(), "{stderr}");
    assert!(start.elapsed() < Duration::from_secs(15), "The fetch wasn't stopped: {stderr}");
    let error = &first_document(&String::from_utf8_lossy(&output.stdout))["error"];
    assert_eq!(error["code"], "ERROR", "{error}");
    let message = error["message"].as_str().unwrap();
    assert!(
        message.contains("pull request #11") && message.contains("256 MiB") && !message.contains("cancelled"),
        "{message}"
    );
    assert!(error.get("stderr").is_none(), "{error}");
    let hint = error["hint"].as_str().unwrap();
    assert!(!hint.contains("extractor"), "{error}");
    // The comparison it suggests instead is of the projections the pull request's was.
    assert!(
        hint.contains(&format!("projections compare {base}...origin/pr/11 -p files")),
        "{hint}"
    );
    assert!(!stderr.contains("extractor"), "{stderr}");
    assert_eq!(
        fs::read_dir(cache.path()).unwrap().count(),
        0,
        "The pull request's cache was left behind"
    );
}

#[cfg(unix)]
#[test]
fn sigterm_cancels_the_native_cli_and_reaps_its_collector() {
    let root = fixture();
    let marker = root.path().join("collector-pid");
    definition(root.path(), "slow", vec!["/bin/sh".into(), "wait.sh".into()]);
    // Written aside and renamed, so the marker never exists empty.
    fs::write(
        root.path().join("wait.sh"),
        format!(
            "printf '%s' $$ > '{marker}.partial'\nmv '{marker}.partial' '{marker}'\nexec /bin/sleep 30\n",
            marker = marker.display()
        ),
    )
    .unwrap();
    commit(root.path());
    let mut child = crate::support::projections()
        .args(["show", "-p", "slow", "--trust"])
        .current_dir(root.path())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let start = Instant::now();
    while !marker.exists() && start.elapsed() < Duration::from_secs(5) {
        assert!(child.try_wait().unwrap().is_none(), "CLI exited before collector readiness");
        std::thread::sleep(Duration::from_millis(5));
    }
    if !marker.exists() {
        child.kill().unwrap();
        child.wait().unwrap();
        panic!("Collector startup deadline");
    }
    let collector: i32 = fs::read_to_string(marker).unwrap().parse().unwrap();
    assert_eq!(unsafe { libc::kill(child.id() as i32, libc::SIGTERM) }, 0);
    let stop = Instant::now();
    while child.try_wait().unwrap().is_none() && stop.elapsed() < Duration::from_secs(3) {
        std::thread::sleep(Duration::from_millis(5));
    }
    if child.try_wait().unwrap().is_none() {
        child.kill().unwrap();
    }
    let output = child.wait_with_output().unwrap();
    let remaining = unsafe { libc::kill(collector, 0) } == 0;
    if remaining {
        unsafe { libc::kill(collector, libc::SIGKILL) };
    }
    assert!(!remaining, "Collector survived native CLI SIGTERM");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("cancelled"), "{stderr}");
    // The CLI stopped the extractor; the extractor didn't fail.
    assert!(
        stderr.contains("A shutdown request") && !stderr.contains("The extractor failed"),
        "{stderr}"
    );
    assert!(!output.status.success());
}

/// The document a failed `--json` command printed: its own, with the failed
/// items, and no second error document.
fn first_document(stdout: &str) -> Value {
    serde_json::from_str(stdout).unwrap()
}

/// A saved document's notices, which a viewer draws as bands above the stage.
fn artifact_notices(document: &Value) -> Vec<String> {
    document["notices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn run(root: &Path, path: &Path, args: &[&str]) -> (bool, String, String) {
    let output = cli(root, path, args);
    (
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

/// A comparison without changes names what its projection tracks, so it never reads as the change changing nothing:
/// the noun its definition declares (`presentation.noun`), else its built-in extractor's default noun, else its title,
/// also for saved extractions.
#[test]
#[cfg_attr(windows, ignore = "Runs a /bin/sh extractor")]
fn a_comparison_without_changes_names_what_the_projection_tracks() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    fs::write(
        repo.join("package.json"),
        r#"{"name":"root","private":true,"workspaces":["packages/*"]}"#,
    )
    .unwrap();
    fs::create_dir_all(repo.join("packages/a")).unwrap();
    fs::write(repo.join("packages/a/package.json"), r#"{"name":"a","version":"1.0.0"}"#).unwrap();
    fs::write(repo.join("state.json"), serde_json::to_vec(&state("first")).unwrap()).unwrap();
    let script = "root=$(/usr/bin/sed -n 's/.*\"root\":\"\\([^\"]*\\)\".*/\\1/p')\n/bin/cat \"$root/state.json\"\n";
    fs::write(repo.join("extract.sh"), script).unwrap();
    fs::create_dir_all(repo.join(".projections")).unwrap();
    let definition = |id: &str, title: &str, extractor: Value, noun: Option<Value>| {
        let mut definition = json!({"id": id, "title": title, "extractor": extractor, "renderer": "graph"});
        if let Some(noun) = noun {
            definition["presentation"] = json!({"noun": noun});
        }
        fs::write(
            repo.join(format!(".projections/{id}.json")),
            serde_json::to_vec(&definition).unwrap(),
        )
        .unwrap();
    };
    let packages = json!("workspace-dependencies");
    definition(
        "named",
        "Package map",
        packages.clone(),
        Some(json!({"singular": "package", "plural": "packages"})),
    );
    definition("defaulted", "Package graph", packages, None);
    definition(
        "titled",
        "Services",
        json!({"command": ["/bin/sh", "extract.sh"], "sources": ["extract.sh"]}),
        None,
    );
    let a = commit(repo);
    fs::write(repo.join("README.md"), "Only the README changes.\n").unwrap();
    let b = commit(repo);
    let range = format!("{a}..{b}");
    let compared = |id: &str| {
        let (ok, text, stderr) = run(repo, path.path(), &["compare", &range, "-p", id, "--trust"]);
        assert!(ok, "{stderr}");
        text
    };
    let said = |words: &str| format!("\n{words}. Both revisions present the same items.\n");

    // The definition's own noun replaces its built-in's default.
    let text = compared("named");
    assert!(text.contains(&said("No package changes")), "{text}");
    let text = compared("defaulted");
    assert!(text.contains(&said("No dependency changes")), "{text}");
    let text = compared("titled");
    assert!(text.contains(&said("No changes tracked by “Services”")), "{text}");

    // Saved extractions carry the definition they were extracted with, noun and all.
    for (revision, file) in [(&a, "a.json"), (&b, "b.json")] {
        let (ok, _, stderr) = run(repo, path.path(), &["show", revision, "-p", "named", "--output", file]);
        assert!(ok, "{stderr}");
    }
    let (ok, text, stderr) = run(
        repo,
        path.path(),
        &["compare", "--before-extraction", "a.json", "--after-extraction", "b.json"],
    );
    assert!(ok, "{stderr}");
    assert!(text.contains(&said("No package changes")), "{text}");
    // A comparator file supplied for them, whose definition names none, applies in the default comparator's place.
    let trial = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../examples/comparators/priority-order/priority-order.comparator.yaml"
    );
    let (ok, text, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            "a.json",
            "--after-extraction",
            "b.json",
            "--comparator",
            trial,
        ],
    );
    assert!(ok, "{stderr}");
    assert!(text.contains("Comparator: priority-order.comparator.yaml."), "{text}");
    assert!(
        text.contains(
            "Note: Compared with the comparator file `priority-order.comparator.yaml` in place of the definition's default comparator"
        ),
        "{text}"
    );

    // A noun needs both its words.
    definition(
        "partial",
        "Partial",
        json!("workspace-dependencies"),
        Some(json!({"singular": "package"})),
    );
    let (ok, stdout, stderr) = run(repo, path.path(), &["list"]);
    assert!(
        !ok && format!("{stdout}{stderr}").contains("presentation.noun.plural must be text of 1 to 64 characters"),
        "{stdout}{stderr}"
    );
}

/// A list the extractor couldn't read never shows as one that didn't change: `show` and `compare` print the limitation
/// that says so, as the JSON document records it.
#[test]
fn the_text_says_what_an_extractor_could_not_read() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::write(
        repo.join(".projections/python.json"),
        serde_json::to_vec(&json!({"id":"python","extractor":"python-dependencies","renderer":"graph"})).unwrap(),
    )
    .unwrap();
    fs::write(
        repo.join("setup.py"),
        "from setuptools import setup\n\nrequirements = open('requirements.in').read().splitlines()\nsetup(name='demo', install_requires=requirements)\n",
    )
    .unwrap();
    fs::write(repo.join("requirements.in"), "numpy\n").unwrap();
    let before = commit(repo);
    fs::write(repo.join("requirements.in"), "numpy\nrequests\n").unwrap();
    let after = commit(repo);
    let unread = "\n  setup.py passes install_requires to setup() as a value it computes (line 4)";

    let (ok, text, stderr) = run(repo, path.path(), &["show", &after, "-p", "python"]);
    assert!(ok, "{stderr}");
    assert!(text.contains("\n\nLimitations (") && text.contains(unread), "{text}");

    let (ok, text, stderr) = run(repo, path.path(), &["compare", &format!("{before}..{after}"), "-p", "python"]);
    assert!(ok, "{stderr}");
    assert!(
        text.contains("\nNo dependency changes. Both revisions present the same items.\n\nLimitations ("),
        "{text}"
    );
    assert_eq!(text.matches(unread).count(), 1, "{text}");
}

/// An extraction's text can't steer the terminal: plain text shows its control characters and bidirectional overrides
/// as escapes, while `--json` keeps them as the extractor wrote them.
#[test]
#[cfg_attr(windows, ignore = "Runs a /bin/sh extractor")]
fn plain_text_escapes_what_an_extractor_wrote_and_json_keeps_it() {
    let root = fixture();
    let path = no_node_path();
    let label = "evil\r\x1b[2Jok\u{202e}gpj.exe";
    let limitation = "Could not read \x1b[8mhidden\x1b[0m.";
    let mut extraction = state(label);
    extraction["metadata"] = json!({"limitations": [limitation]});
    let raw = serde_json::to_string(&extraction).unwrap();
    definition(
        root.path(),
        "custom",
        vec!["/bin/sh".into(), "-c".into(), format!("printf '%s' '{raw}'")],
    );
    let revision = commit(root.path());

    let (ok, text, stderr) = run(root.path(), path.path(), &["show", &revision, "-p", "custom", "--trust"]);
    assert!(ok, "{stderr}");
    assert!(!text.contains(['\x1b', '\r', '\u{202e}']), "{text:?}");
    assert!(text.contains("\n  evil\\r\\x1b[2Jok\\u{202e}gpj.exe [one]\n"), "{text:?}");
    assert!(text.contains("\n  Could not read \\x1b[8mhidden\\x1b[0m.\n"), "{text:?}");

    let (ok, json_text, stderr) = run(root.path(), path.path(), &["show", &revision, "-p", "custom", "--trust", "--json"]);
    assert!(ok, "{stderr}");
    let document: Value = serde_json::from_str(&json_text).unwrap();
    assert_eq!(document["extraction"]["entities"][0]["label"], label);
    assert_eq!(document["extraction"]["metadata"]["limitations"], json!([limitation]));
}

#[test]
#[cfg_attr(windows, ignore = "Runs a /bin/sh extractor")]
fn v2_show_compare_definition_source_and_comparators() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    // The extractor reads the examined revision through request.repository.root.
    let script = "root=$(/usr/bin/sed -n 's/.*\"root\":\"\\([^\"]*\\)\".*/\\1/p')\n/bin/cat \"$root/state.json\"\n";
    fs::write(repo.join("extract.sh"), script).unwrap();
    fs::create_dir_all(repo.join("tools")).unwrap();
    fs::copy(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../examples/comparators/priority-order/priority-order.comparator.yaml"
        ),
        repo.join("tools/order.comparator.yaml"),
    )
    .unwrap();
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::write(
        repo.join(".projections/svc.json"),
        serde_json::to_vec(&json!({"id":"svc","title":"Services","renderer":"graph",
            "extractor":{"command":["/bin/sh","extract.sh"],"sources":["extract.sh"]},
            "comparator":{"file":"tools/order.comparator.yaml","options":{"priority":["two"]}}}))
        .unwrap(),
    )
    .unwrap();
    fs::write(repo.join("state.json"), serde_json::to_vec(&state("first")).unwrap()).unwrap();
    let a = commit(repo);
    let mut next = state("first");
    next["entities"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"two","kind":"item","label":"Second"}));
    next["relationships"] = json!([{"id":"one-two","kind":"uses","from":"one","to":"two"}]);
    fs::write(repo.join("state.json"), serde_json::to_vec(&next).unwrap()).unwrap();
    fs::write(repo.join("extract.sh"), format!("# revised\n{script}")).unwrap();
    let b = commit(repo);
    fs::write(
        repo.join(".projections/late.json"),
        serde_json::to_vec(&json!({"id":"late","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    let c = commit(repo);
    let range = format!("{a}..{b}");

    let (ok, stdout, stderr) = run(repo, path.path(), &["compare", &range, "-p", "svc", "--trust", "--json"]);
    assert!(ok, "{stderr}");
    let comparison: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(comparison["comparator"]["id"], "tools/order.comparator.yaml");
    assert_eq!(
        comparison["before"]["provenance"]["definitionDigest"],
        comparison["after"]["provenance"]["definitionDigest"]
    );
    assert!(stderr.contains("changes the component code of projection `svc`"), "{stderr}");
    assert!(stderr.contains("--definition head"), "{stderr}");
    let (ok, text, stderr) = run(repo, path.path(), &["compare", &range, "-p", "svc", "--trust"]);
    assert!(ok, "{stderr}");
    for expected in [
        "Services (projection svc)",
        &format!("Comparing commit {} with commit {}.", &a[..12], &b[..12]),
        "Comparator: tools/order.comparator.yaml.",
        "Note: The head revision changes the component code",
        "Step 1 of",
        "Added entity Second [two]",
        "Added relationship first [one] uses Second [two]",
    ] {
        assert!(text.contains(expected), "missing {expected:?} in\n{text}");
    }
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["compare", &range, "-p", "svc", "--definition", "head", "--json", "--trust"],
    );
    assert!(ok, "{stderr}");
    // Without --trust, each says how many revisions it would have run the extractor on.
    let (ok, _, stderr) = run(repo, path.path(), &["compare", &range, "-p", "svc"]);
    assert!(
        !ok && stderr.contains("--trust is required to run this projection's extractor on both selected revisions"),
        "{stderr}"
    );
    let (ok, _, stderr) = run(repo, path.path(), &["show", &b, "-p", "svc"]);
    assert!(
        !ok && stderr.contains("--trust is required to run this projection's extractor on the selected revision"),
        "{stderr}"
    );

    let (ok, text, stderr) = run(repo, path.path(), &["show", &b, "-p", "svc", "--trust"]);
    assert!(ok, "{stderr}");
    assert!(text.contains(&format!("Showing commit {}.", &b[..12])), "{text}");
    assert!(
        text.contains("item (2):\n  first [one]\n    uses Second [two]\n  Second [two]"),
        "{text}"
    );
    let (ok, stdout, _) = run(repo, path.path(), &["show", "-p", "svc", "--trust", "--json"]);
    assert!(ok);
    assert_eq!(
        serde_json::from_str::<Value>(&stdout).unwrap()["provenance"]["revision"]["kind"],
        "working-tree"
    );

    let late = format!("{b}..{c}");
    let (ok, _, stderr) = run(repo, path.path(), &["compare", &late, "-p", "late"]);
    assert!(
        !ok && stderr.contains("not defined at the base revision") && stderr.contains("--definition head"),
        "{stderr}"
    );
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["compare", &late, "-p", "late", "--definition", "head", "--json"],
    );
    assert!(ok, "{stderr}");
    let (ok, stdout, _) = run(repo, path.path(), &["compare", &late, "--all", "--json"]);
    assert!(!ok);
    let batch = first_document(&stdout);
    let late_result = batch["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "late")
        .unwrap();
    assert_eq!(late_result["status"], "head-only");
    assert_eq!(late_result["extraction"]["projection"]["id"], "late");
    let svc = batch["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "svc")
        .unwrap();
    assert_eq!(svc["status"], "error");
    assert_eq!(svc["diagnostics"][0]["code"], "TRUST_REQUIRED");
    assert_eq!(svc["definition"]["id"], "svc");

    let (ok, stdout, stderr) = run(repo, path.path(), &["list", "--json"]);
    assert!(ok, "{stderr}");
    let list: Value = serde_json::from_str(&stdout).unwrap();
    let trust: Vec<_> = list["projections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| (item["id"].as_str().unwrap().to_owned(), item["requiresTrust"].as_bool().unwrap()))
        .collect();
    assert_eq!(trust, vec![("late".to_owned(), false), ("svc".to_owned(), true)]);

    // Saved extractions compare with the comparator file supplied explicitly.
    let (ok, _, stderr) = run(repo, path.path(), &["show", &a, "-p", "svc", "--trust", "--output", "a.json"]);
    assert!(ok, "{stderr}");
    let (ok, _, stderr) = run(repo, path.path(), &["show", &a, "-p", "svc", "--trust", "--output", "a2.json"]);
    assert!(ok, "{stderr}");
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["compare", "--before-extraction", "a.json", "--after-extraction", "a2.json"],
    );
    assert!(!ok && stderr.contains("--comparator"), "{stderr}");
    let (ok, text, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            "a.json",
            "--after-extraction",
            "a2.json",
            "--comparator",
            "tools/order.comparator.yaml",
        ],
    );
    assert!(ok, "{stderr}");
    assert!(
        text.contains("No changes tracked by “Services”. Both revisions present the same items."),
        "{text}"
    );

    // An extraction of b with a's definition pairs with a's own extraction.
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &[
            "show",
            &b,
            "-p",
            "svc",
            "--definition-revision",
            &a,
            "--trust",
            "--output",
            "b.json",
        ],
    );
    assert!(ok, "{stderr}");
    let (ok, text, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            "a.json",
            "--after-extraction",
            "b.json",
            "--comparator",
            "tools/order.comparator.yaml",
        ],
    );
    assert!(ok && text.contains("Added entity Second [two]"), "{stderr}");
    // Each side is named by its file and the commit it was extracted from, not as the working tree.
    assert!(
        text.contains(&format!(
            "Comparing a.json (extracted from commit {}) with b.json (extracted from commit {}).",
            &a[..12],
            &b[..12]
        )),
        "{text}"
    );
    assert!(!text.contains("working tree"), "{text}");
    let (ok, json, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            "a.json",
            "--after-extraction",
            "b.json",
            "--comparator",
            "tools/order.comparator.yaml",
            "--json",
        ],
    );
    assert!(ok, "{stderr}");
    // Only the text names the files: the document holds no notice of them for a viewer to draw as a band.
    let compared: Value = serde_json::from_str(&json).unwrap();
    let notices = artifact_notices(&compared);
    assert!(
        notices
            .iter()
            .all(|notice| !notice.contains("a.json") && !notice.contains("b.json")),
        "{notices:?}"
    );
    let (ok, _, stderr) = run(repo, path.path(), &["show", &b, "-p", "svc", "--trust", "--output", "b-own.json"]);
    assert!(ok, "{stderr}");
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            "a.json",
            "--after-extraction",
            "b-own.json",
            "--comparator",
            "tools/order.comparator.yaml",
        ],
    );
    assert!(
        !ok && stderr.contains("declared sources of the definition's extractor or comparator differ"),
        "{stderr}"
    );

    // A comparator's diagnostics name the file loaded, not the definition's.
    fs::write(
        repo.join("probe.comparator.yaml"),
        "format: projections.comparator\nversion: 0\nclassify: [\n",
    )
    .unwrap();
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            "a.json",
            "--after-extraction",
            "a2.json",
            "--comparator",
            "probe.comparator.yaml",
        ],
    );
    assert!(
        !ok && stderr.contains("probe.comparator.yaml") && !stderr.contains("tools/order"),
        "{stderr}"
    );

    // Extractor output, and a saved extraction edited by hand, compare with -p ID.
    let saved: Value = serde_json::from_str(&fs::read_to_string(repo.join("a.json")).unwrap()).unwrap();
    let mut raw = saved["extraction"].clone();
    raw["protocolVersion"] = json!(0);
    fs::write(repo.join("raw-a.json"), serde_json::to_vec(&raw).unwrap()).unwrap();
    let mut edited = saved.clone();
    edited["extraction"]["entities"][0]["label"] = json!("Edited by hand");
    fs::write(repo.join("edited.json"), serde_json::to_vec(&edited).unwrap()).unwrap();
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["compare", "--before-extraction", "raw-a.json", "--after-extraction", "edited.json"],
    );
    assert!(!ok && stderr.contains("-p ID"), "{stderr}");
    let (ok, text, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            "raw-a.json",
            "--after-extraction",
            "edited.json",
            "-p",
            "svc",
        ],
    );
    assert!(ok && text.contains("Edited by hand"), "{text}{stderr}");
    // Extractor output records no commit of its own: named by its file alone.
    assert!(
        text.contains("Comparing raw-a.json (extractor output) with edited.json (extractor output)."),
        "{text}"
    );
    // Given by an absolute path, extractor output is named in the document by its file's name alone.
    let absolute = repo.join("raw-a.json");
    let (ok, json, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            absolute.to_str().unwrap(),
            "--after-extraction",
            "edited.json",
            "-p",
            "svc",
            "--json",
        ],
    );
    assert!(ok, "{stderr}");
    assert!(!json.contains(repo.to_str().unwrap()), "{json}");
    assert!(json.contains("Supplied as extractor output in raw-a.json;"), "{json}");

    // Saved from the working tree, clean and then with an uncommitted change: each named in the text by its file as
    // given and the commit the working tree was on. The JSON document names neither file, nor any path of the machine
    // that made it.
    let saved = tempfile::tempdir().unwrap();
    let (clean, dirty) = (saved.path().join("clean.json"), saved.path().join("dirty.json"));
    let head = commit(repo);
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["show", "-p", "svc", "--trust", "--output", clean.to_str().unwrap()],
    );
    assert!(ok, "{stderr}");
    fs::write(repo.join("uncommitted.txt"), "a change\n").unwrap();
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["show", "-p", "svc", "--trust", "--output", dirty.to_str().unwrap()],
    );
    assert!(ok, "{stderr}");
    let (clean, dirty) = (clean.to_str().unwrap(), dirty.to_str().unwrap());
    let sides = format!(
        "{clean} (extracted from the working tree at {}) with {dirty} (extracted from uncommitted changes on {})",
        &head[..12],
        &head[..12]
    );
    let compare = |json: bool| {
        let mut args = vec![
            "compare",
            "--before-extraction",
            clean,
            "--after-extraction",
            dirty,
            "--comparator",
            "tools/order.comparator.yaml",
        ];
        if json {
            args.push("--json");
        }
        run(repo, path.path(), &args)
    };
    let (ok, text, stderr) = compare(false);
    assert!(ok && text.contains(&format!("Comparing {sides}.")), "{text}{stderr}");
    let (ok, json, stderr) = compare(true);
    assert!(ok, "{stderr}");
    let notices = artifact_notices(&serde_json::from_str(&json).unwrap());
    assert!(
        notices
            .iter()
            .all(|notice| !notice.contains("clean.json") && !notice.contains("dirty.json")),
        "{notices:?}"
    );
    // Neither the files' directory nor the repository is anywhere in the document.
    let directory = saved.path().to_str().unwrap();
    assert!(!json.contains(directory), "{json}");
    assert!(!json.contains(repo.to_str().unwrap()), "{json}");
}

fn renderer(repo: &Path, html: &str) {
    fs::create_dir_all(repo.join("ui")).unwrap();
    fs::write(
        repo.join("ui/renderer.json"),
        r#"{"format":"projections.renderer","version":0,"name":"flags","title":"Flags","handles":[]}"#,
    )
    .unwrap();
    fs::write(repo.join("ui/index.html"), html).unwrap();
}

#[test]
fn renderer_trust_and_comparison_notices() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    renderer(repo, "<!doctype html><p>base</p>");
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::write(
        repo.join(".projections/ui.json"),
        serde_json::to_vec(&json!({"id":"ui","extractor":"repository-map","renderer":{"bundle":"ui"}})).unwrap(),
    )
    .unwrap();
    let a = commit(repo);
    renderer(repo, "<!doctype html><p>head</p>");
    fs::write(
        repo.join(".projections/late.json"),
        serde_json::to_vec(&json!({"id":"late","extractor":"repository-map","renderer":"file-packing"})).unwrap(),
    )
    .unwrap();
    let b = commit(repo);

    // Comparison documents carry their notices; text output keeps them too.
    let range = format!("{a}..{b}");
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &["compare", &range, "-p", "late", "--definition", "head", "--json"],
    );
    assert!(ok, "{stderr}");
    let document: Value = serde_json::from_str(&stdout).unwrap();
    let notice = document["notices"][0].as_str().unwrap();
    assert!(notice.contains("The base revision does not define projection `late`"), "{notice}");
    assert!(stderr.contains(&format!("projections: note: {notice}")), "{stderr}");
    let (ok, text, _) = run(repo, path.path(), &["compare", &range, "-p", "late", "--definition", "head"]);
    assert!(ok && text.contains(&format!("Note: {notice}")), "{text}");
    let (ok, stdout, _) = run(repo, path.path(), &["compare", &range, "-p", "ui", "--json"]);
    assert!(ok);
    assert!(serde_json::from_str::<Value>(&stdout).unwrap().get("notices").is_none());
    fs::write(repo.join("noticed.json"), document.to_string()).unwrap();
    let (ok, stdout, stderr) = run(repo, path.path(), &["validate", "noticed.json", "--json"]);
    assert!(ok && stdout.contains("projections.comparison"), "{stderr}");
    let validated = artifact::validate_comparison(&document).unwrap();
    assert_eq!(validated["notices"], document["notices"]);
    let mut tampered = document.clone();
    tampered["notices"] = json!([""]);
    assert!(artifact::validate_comparison(&tampered).is_err());
    tampered["notices"] = json!("note");
    assert!(artifact::validate_comparison(&tampered).is_err());

    // A custom renderer is repository code, so it needs trust on every revision, the default branch's included.
    git(repo, &["checkout", "--quiet", "-b", "side", &a]);
    renderer(repo, "<!doctype html><p>side</p>");
    let side = commit(repo);
    git(repo, &["checkout", "--quiet", &b]);
    let policies = |revision: &str| -> Vec<(String, bool, bool)> {
        let (ok, stdout, stderr) = run(repo, path.path(), &["list", "--revision", revision, "--json"]);
        assert!(ok, "{stderr}");
        serde_json::from_str::<Value>(&stdout).unwrap()["projections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| {
                (
                    item["id"].as_str().unwrap().to_owned(),
                    item["requiresTrust"].as_bool().unwrap(),
                    item["rendererRequiresTrust"].as_bool().unwrap(),
                )
            })
            .collect()
    };
    git(repo, &["update-ref", "refs/remotes/origin/main", &a]);
    git(repo, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    assert_eq!(policies(&a), vec![("ui".into(), false, true)]);
    assert_eq!(policies("working-tree")[1], ("ui".into(), false, true));
    assert_eq!(policies(&b)[1], ("ui".into(), false, true));
    assert_eq!(policies(&side), vec![("ui".into(), false, true)]);
    let (ok, text, _) = run(repo, path.path(), &["list", "--revision", &side]);
    assert!(ok && text.contains("requires --trust"), "{text}");

    // `check` runs the working tree's renderer checks only with --trust; the browser is never started without it.
    let missing = repo.join("no-browser");
    let check = |trust: bool| -> Value {
        let mut args = vec!["check", "-p", "ui", "--json", "--browser", missing.to_str().unwrap()];
        if trust {
            args.push("--trust");
        }
        let (_, stdout, stderr) = run(repo, path.path(), &args);
        let report: Value = serde_json::from_str(&stdout).unwrap_or_else(|_| panic!("{stdout}{stderr}"));
        report["projections"][0]["steps"]
            .as_array()
            .unwrap()
            .iter()
            .find(|step| step["id"] == "render")
            .cloned()
            .unwrap()
    };
    let untrusted = check(false);
    assert_eq!(untrusted["status"], "fail", "{untrusted}");
    assert!(untrusted["message"].as_str().unwrap().contains("--trust"), "{untrusted}");
    let granted = check(true);
    assert_eq!(granted["status"], "skip", "{granted}");
    assert!(granted["message"].as_str().unwrap().contains("no-browser"), "{granted}");
}

#[test]
fn workspace_dependencies_default_applies_only_with_a_root_package_manifest() {
    let root = fixture();
    let runner = crate::support::runner(root.path().into(), false).with_executable(env!("CARGO_BIN_EXE_projections"));
    let ids = |reference: &str| -> Vec<String> {
        runner.list(reference).unwrap()["projections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["id"].as_str().unwrap().to_owned())
            .collect()
    };
    assert!(ids("working-tree").is_empty());
    let batch = runner.show_all("working-tree", &[]).unwrap();
    assert_eq!(batch["failed"], 0);
    fs::write(root.path().join("package.json"), r#"{"name":"fixture"}"#).unwrap();
    assert_eq!(ids("working-tree"), ["workspace-dependencies"]);
    let head = commit(root.path());
    assert_eq!(ids(&head), ["workspace-dependencies"]);
    let batch = runner.show_all("working-tree", &[]).unwrap();
    assert_eq!(batch["failed"], 0);
}

#[test]
fn presentation_defaults_pass_through_without_changing_the_definition_digest() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    fs::create_dir_all(repo.join(".projections")).unwrap();
    let write = |presentation: Option<Value>| {
        let mut definition = json!({"id":"files","extractor":"repository-map","renderer":"file-packing"});
        if let Some(presentation) = presentation {
            definition["presentation"] = presentation;
        }
        fs::write(repo.join(".projections/files.json"), serde_json::to_vec(&definition).unwrap()).unwrap();
    };
    write(None);
    let a = commit(repo);
    let presentation = json!({"highlighting":"on","changesOnly":true,"mode":"side-by-side",
        "durationMs":4000,"rendererOptions":{"showFiles":false,"depth":2,
            "metrics":[{"field":"/data/lines","unit":"lines"},{"field":"/data/test~1count","unit":"tests","icon":"flask-conical"}]},
        "kinds":{"secret":{"color":"danger","noun":{"singular":"secret","plural":"secrets"}},"hidden":{"color":"teal","icon":"lock"}},
        "versionAttributes":["version","resolved"]});
    write(Some(presentation.clone()));
    fs::write(repo.join("second.txt"), "second").unwrap();
    let b = commit(repo);

    let show = |revision: &str| {
        let (ok, stdout, stderr) = run(repo, path.path(), &["show", revision, "-p", "files", "--json"]);
        assert!(ok, "{stderr}");
        serde_json::from_str::<Value>(&stdout).unwrap()
    };
    let (before, after) = (show(&a), show(&b));
    assert_eq!(after["provenance"]["definition"]["presentation"], presentation);
    assert!(before["provenance"]["definition"].get("presentation").is_none());
    assert_eq!(
        before["provenance"]["definitionDigest"], after["provenance"]["definitionDigest"],
        "presentation is excluded from the definition digest"
    );
    // A presentation-only change neither blocks nor qualifies a comparison.
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &["compare", &format!("{a}..{b}"), "-p", "files", "--definition", "head", "--json"],
    );
    assert!(ok, "{stderr}");
    assert!(!stderr.contains("changes the definition"), "{stderr}");
    let comparison: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(comparison["after"]["provenance"]["definition"]["presentation"], presentation);
    for invalid in [
        json!({"mode":"carousel"}),
        json!({"durationMs":100}),
        json!({"durationMs":1.5}),
        json!({"changesOnly":"yes"}),
        json!({"rendererOptions":{"bad id":true}}),
        json!({"rendererOptions":{"depth":[1]}}),
        json!({"rendererOptions":{"metrics":[{"field":"/data/lines"}]}}),
        json!({"rendererOptions":{"metrics":[{"field":"/data/nested/name","unit":"lines"}]}}),
        json!({"rendererOptions":{"metrics":[{"field":"/data/lines","unit":"lines","icon":"<svg>"}]}}),
        json!({"kinds":{"secret":{"color":"#ff0000"}}}),
        json!({"kinds":{"secret":{"icon":"<svg>"}}}),
        json!({"kinds":{"secret":{"noun":{"singular":"secret"}}}}),
        json!({"kinds":{"secret":{"tone":"danger"}}}),
        json!({"speed":2}),
        json!({"versionAttributes":[]}),
        json!({"versionAttributes":"version"}),
        json!({"versionAttributes":["version","version"]}),
        json!({"versionAttributes":[""]}),
    ] {
        write(Some(invalid.clone()));
        let (ok, stdout, stderr) = run(repo, path.path(), &["list", "--json"]);
        assert!(
            !ok || stdout.contains("presentation") && stdout.contains("\"error\""),
            "{invalid} was accepted: {stdout}{stderr}"
        );
    }
    // Renderers that draw their own static comparison declare `diff`; a definition may choose it.
    write(Some(json!({"mode":"diff"})));
    let (ok, stdout, stderr) = run(repo, path.path(), &["list", "--json"]);
    assert!(ok && !stdout.contains("\"error\""), "mode diff was rejected: {stdout}{stderr}");
}

#[test]
fn renderer_sources_stay_out_of_the_definition_digest() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::create_dir_all(repo.join("viewer/src")).unwrap();
    let definition = json!({"id":"files","extractor":"repository-map",
        "renderer":{"bundle":"viewer/dist","sources":["viewer/src"]}});
    fs::write(repo.join(".projections/files.json"), serde_json::to_vec(&definition).unwrap()).unwrap();
    fs::write(repo.join("viewer/src/draw.js"), "export const draw = 1").unwrap();
    let a = commit(repo);
    // Only the renderer changes: what draws the extractions, not what produces them.
    fs::write(repo.join("viewer/src/draw.js"), "export const draw = 2").unwrap();
    let b = commit(repo);

    let show = |revision: &str| {
        let (ok, stdout, stderr) = run(repo, path.path(), &["show", revision, "-p", "files", "--json"]);
        assert!(ok, "{stderr}");
        serde_json::from_str::<Value>(&stdout).unwrap()
    };
    let (before, after) = (show(&a), show(&b));
    assert_eq!(before["provenance"]["definitionDigest"], after["provenance"]["definitionDigest"]);
    // Each revision's definition, with its own renderer sources, explains its own extraction.
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &["compare", &format!("{a}..{b}"), "-p", "files", "--definition", "head", "--json"],
    );
    assert!(ok, "{stderr}");
    assert!(!stderr.contains("changes the component code"), "{stderr}");
    assert!(!stdout.contains("changes the component code"), "{stdout}");

    // Editing the renderer between two extractions of the working tree, as
    // while a comparison runs, leaves them comparable.
    let saved = tempfile::tempdir().unwrap();
    let save = |name: &str| {
        let file = saved.path().join(name);
        let (ok, _, stderr) = run(
            repo,
            path.path(),
            &["show", "-p", "files", "--json", "--output", file.to_str().unwrap()],
        );
        assert!(ok, "{stderr}");
        file
    };
    let first = save("first.json");
    fs::write(repo.join("viewer/src/draw.js"), "export const draw = 3").unwrap();
    let second = save("second.json");
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            first.to_str().unwrap(),
            "--after-extraction",
            second.to_str().unwrap(),
        ],
    );
    assert!(ok, "{stderr}");
}

#[test]
fn submodules_are_skipped_with_limitations_and_notices_unless_explicitly_required() {
    let library = fixture();
    fs::write(library.path().join("inner.txt"), "inside the submodule").unwrap();
    commit(library.path());
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    git(
        repo,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "--quiet",
            library.path().to_str().unwrap(),
            "vendor/lib",
        ],
    );
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::write(
        repo.join(".projections/files.json"),
        r#"{"id":"files","extractor":"repository-map","renderer":"file-packing"}"#,
    )
    .unwrap();
    let a = commit(repo);
    fs::write(repo.join("second.txt"), "second").unwrap();
    let b = commit(repo);

    let show = |revision: &str| {
        let (ok, stdout, stderr) = run(repo, path.path(), &["show", revision, "-p", "files", "--json"]);
        assert!(ok, "{revision}: {stderr}");
        serde_json::from_str::<Value>(&stdout).unwrap()
    };
    // Both historical and working-tree captures skip the submodule, as git archive does.
    for revision in [a.as_str(), "working-tree"] {
        let document = show(revision);
        let ids: Vec<_> = document["extraction"]["entities"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entity| entity["id"].as_str().unwrap().to_owned())
            .collect();
        assert!(ids.iter().any(|id| id == "file:.gitmodules"), "{ids:?}");
        assert!(!ids.iter().any(|id| id.contains("vendor/lib")), "{ids:?}");
        let limitations = document["provenance"]["limitations"].to_string();
        assert!(
            limitations.contains("not materialized") && limitations.contains("vendor/lib"),
            "{limitations}"
        );
    }

    let (ok, stdout, stderr) = run(repo, path.path(), &["compare", &format!("{a}..{b}"), "-p", "files", "--json"]);
    assert!(ok, "{stderr}");
    let comparison: Value = serde_json::from_str(&stdout).unwrap();
    let notices = comparison["notices"].to_string();
    assert!(notices.contains("vendor/lib"), "{notices}");

    // A scope that excludes the submodule hears nothing about it.
    fs::write(
        repo.join(".projections/scoped.json"),
        r#"{"id":"scoped","extractor":"repository-map","renderer":"file-packing","execution":{"scope":["second.txt"]}}"#,
    )
    .unwrap();
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            &format!("{a}..{b}"),
            "-p",
            "scoped",
            "--definition-revision",
            "working-tree",
            "--json",
        ],
    );
    assert!(ok, "{stderr}");
    let comparison: Value = serde_json::from_str(&stdout).unwrap();
    assert!(!comparison.to_string().contains("vendor/lib"), "{}", comparison["notices"]);

    // A projection that explicitly requires a path inside the submodule still fails.
    fs::write(
        repo.join(".projections/inside.json"),
        r#"{"id":"inside","renderer":"graph","extractor":{"command":["/bin/sh","vendor/lib/extract.sh"],"sources":["vendor/lib/extract.sh"]}}"#,
    )
    .unwrap();
    let c = commit(repo);
    let (ok, _, stderr) = run(repo, path.path(), &["show", &c, "-p", "inside", "--trust", "--json"]);
    assert!(!ok);
    assert!(stderr.contains("vendor/lib/extract.sh is inside vendor/lib"), "{stderr}");
}

#[cfg(unix)]
/// A commit of HEAD's tree with one more root entry, `name`, that Git's own
/// commands won't add (a crafted tree), returning the commit.
fn crafted_commit(repo: &Path, mode: &str, name: &str, contents: &str) -> String {
    use std::io::Write;
    let mut hash = Command::new("git")
        .args(["hash-object", "-w", "--stdin"])
        .current_dir(repo)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    hash.stdin.take().unwrap().write_all(contents.as_bytes()).unwrap();
    let blob = String::from_utf8(hash.wait_with_output().unwrap().stdout).unwrap();
    let listing = format!("{}\n{mode} blob {}\t{name}\n", git(repo, &["ls-tree", "HEAD"]), blob.trim());
    let mut tree = Command::new("git")
        .arg("mktree")
        .current_dir(repo)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    tree.stdin.take().unwrap().write_all(listing.as_bytes()).unwrap();
    let tree = String::from_utf8(tree.wait_with_output().unwrap().stdout).unwrap();
    git(
        repo,
        &[
            "-c",
            "user.name=Native fixture",
            "-c",
            "user.email=native@example.invalid",
            "commit-tree",
            tree.trim(),
            "-p",
            "HEAD",
            "-m",
            "crafted",
        ],
    )
}

/// githubnext/projections#276: a tracked `weird:name.txt` (or `back\slash.txt`)
/// is a valid name on macOS and Linux, so it is listed and written out like any
/// other file; a path that leaves the revision still fails, naming itself.
#[test]
#[cfg(unix)]
fn colons_and_backslashes_in_tracked_names_work_where_valid_and_traversal_is_refused_by_name() {
    let root = mapped_fixture();
    let path = no_node_path();
    let repo = root.path();
    let before = git(repo, &["rev-parse", "HEAD"]);
    fs::write(repo.join("weird:name.txt"), "b").unwrap();
    fs::write(repo.join("back\\slash.txt"), "c").unwrap();
    fs::write(repo.join("package.json"), r#"{"name":"x","version":"1.0.0"}"#).unwrap();
    fs::write(repo.join("state.json"), state("seen").to_string()).unwrap();
    // A toolchain extractor that needs both files on disk, so a fresh workspace writes the commit out.
    let script = "root=$(/usr/bin/sed -n 's/.*\"root\":\"\\([^\"]*\\)\".*/\\1/p')\ntest -f \"$root/weird:name.txt\" && test -f \"$root/back\\slash.txt\" && /bin/cat \"$root/state.json\"\n";
    fs::write(repo.join("probe.sh"), script).unwrap();
    definition(repo, "probe", vec!["/bin/sh".into(), "probe.sh".into()]);
    let after = commit(repo);
    fs::write(repo.join("file.txt"), "later").unwrap();
    commit(repo);

    for revision in [after.as_str(), "working-tree"] {
        let (ok, stdout, stderr) = run(repo, path.path(), &["show", revision, "-p", "repository-map", "--json"]);
        assert!(ok, "{revision}: {stderr}");
        let document: Value = serde_json::from_str(&stdout).unwrap();
        let entities = document["extraction"]["entities"].to_string();
        assert!(
            entities.contains("weird:name.txt") && entities.contains("back\\\\slash.txt"),
            "{entities}"
        );
        assert!(!document["provenance"]["limitations"].to_string().contains("can't be written"));
    }
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["compare", &format!("{before}..{after}"), "-p", "repository-map", "--json"],
    );
    assert!(ok, "{stderr}");
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &["show", &after, "-p", "probe", "--trust", "--workspace", "fresh", "--json"],
    );
    assert!(ok, "{stderr}");
    let document: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(document["extraction"]["entities"][0]["label"], "seen");
    assert_eq!(document["provenance"]["execution"]["source"], "local-materialized");

    let (ok, stdout, stderr) = run(repo, path.path(), &["doctor", "--json"]);
    assert!(ok, "{stdout}{stderr}");
    assert!(!stdout.contains("Repository paths"), "{stdout}");

    // A crafted tree whose entry leaves the revision fails every projection of it, naming the entry.
    let crafted = crafted_commit(repo, "100644", "..", "outside");
    let (ok, _, stderr) = run(repo, path.path(), &["show", &crafted, "-p", "repository-map", "--json"]);
    assert!(!ok);
    assert!(stderr.contains("Unsafe repository path \"..\""), "{stderr}");
}

/// Two tracked paths that differ only in case are one name on a
/// case-insensitive file system (macOS's default): the second is skipped and
/// named, and doctor warns, instead of failing the whole revision.
#[test]
#[cfg(unix)]
fn paths_colliding_on_a_case_insensitive_file_system_are_skipped_and_named() {
    let probe = tempfile::tempdir().unwrap();
    fs::write(probe.path().join("a"), "").unwrap();
    let insensitive = probe.path().join("A").exists();
    let root = mapped_fixture();
    let path = no_node_path();
    let repo = root.path();
    fs::write(repo.join("Readme.md"), "first").unwrap();
    commit(repo);
    let crafted = crafted_commit(repo, "100644", "README.md", "second");
    git(repo, &["update-ref", "HEAD", &crafted]);
    git(repo, &["read-tree", "HEAD"]);
    let (ok, stdout, stderr) = run(repo, path.path(), &["doctor", "--json"]);
    assert_eq!(
        stdout.contains("Readme.md (has the same name as README.md on this case-insensitive file system)"),
        insensitive,
        "{ok} {stdout}{stderr}"
    );
    // A toolchain extractor writes the commit out; the colliding path is named, not fatal.
    fs::write(repo.join("state.json"), state("seen").to_string()).unwrap();
    fs::write(
        repo.join("probe.sh"),
        "root=$(/usr/bin/sed -n 's/.*\"root\":\"\\([^\"]*\\)\".*/\\1/p')\n/bin/cat \"$root/state.json\"\n",
    )
    .unwrap();
    definition(repo, "probe", vec!["/bin/sh".into(), "probe.sh".into()]);
    git(repo, &["add", "state.json", "probe.sh", ".projections/probe.json"]);
    git(repo, &["commit", "--quiet", "-m", "probe"]);
    let examined = git(repo, &["rev-parse", "HEAD"]);
    fs::write(repo.join("file.txt"), "later").unwrap();
    git(repo, &["commit", "--quiet", "-m", "later", "file.txt"]);
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &["show", &examined, "-p", "probe", "--trust", "--workspace", "fresh", "--json"],
    );
    assert!(ok, "{stderr}");
    let limitations = serde_json::from_str::<Value>(&stdout).unwrap()["provenance"]["limitations"].to_string();
    assert_eq!(limitations.contains("Readme.md (another path"), insensitive, "{limitations}");

    // An extractor program that collided fails, naming it, rather than running the file that took its name.
    definition(repo, "runner", vec!["./run.sh".into()]);
    git(repo, &["add", ".projections/runner.json"]);
    git(repo, &["commit", "--quiet", "-m", "runner"]);
    for name in ["RUN.sh", "run.sh"] {
        let crafted = crafted_commit(repo, "100755", name, "#!/bin/sh\n/bin/cat state.json\n");
        git(repo, &["update-ref", "HEAD", &crafted]);
    }
    git(repo, &["read-tree", "HEAD"]);
    let examined = git(repo, &["rev-parse", "HEAD"]);
    git(repo, &["commit", "--quiet", "--allow-empty", "-m", "later"]);
    let (ok, _, stderr) = run(
        repo,
        path.path(),
        &["show", &examined, "-p", "runner", "--trust", "--workspace", "fresh", "--json"],
    );
    if insensitive {
        assert!(!ok && stderr.contains("Extractor file run.sh was skipped"), "{stderr}");
    } else {
        assert!(ok, "{stderr}");
    }

    // A staged case-only rename is one name in each snapshot, so doctor doesn't warn.
    let renamed = mapped_fixture();
    fs::write(renamed.path().join("Notes.md"), "notes").unwrap();
    commit(renamed.path());
    git(renamed.path(), &["mv", "Notes.md", "NOTES.md"]);
    let (_, stdout, stderr) = run(renamed.path(), path.path(), &["doctor", "--json"]);
    assert!(!stdout.contains("same name"), "{stdout}{stderr}");
}

/// A repository whose OpenRewrite run's exported tables are committed beside its recipe (`rewrite.yml`), as an
/// outside user's was: each revision's recipe, its Java sources and the `TypeUses` rows that run exported.
struct Rewrite<'a>(&'a Path);

impl Rewrite<'_> {
    const RECIPE: &'static str = "type: specs.openrewrite.org/v1beta/recipe\nname: com.example.FindTypes\nrecipeList:\n  - org.openrewrite.java.search.FindTypes:\n      fullyQualifiedTypeName: ";

    fn revision(&self, pattern: &str, sources: &[(&str, &str)]) -> String {
        let repo = self.0;
        fs::create_dir_all(repo.join(".projections")).unwrap();
        fs::write(
            repo.join(".projections/types.json"),
            serde_json::to_vec(
                &json!({"id":"types","extractor":"openrewrite-data-tables","renderer":"architecture",
                "inputs":{"tables":"tables"}}),
            )
            .unwrap(),
        )
        .unwrap();
        fs::write(repo.join("rewrite.yml"), format!("{}{pattern}\n", Self::RECIPE)).unwrap();
        fs::create_dir_all(repo.join("tables")).unwrap();
        let mut rows = String::from("# @name org.openrewrite.java.table.TypeUses\nsourceFile,code,concreteType\n");
        for (file, used) in sources {
            fs::create_dir_all(repo.join("src")).unwrap();
            fs::write(
                repo.join(format!("src/{file}")),
                format!("class {} {{}}\n", file.trim_end_matches(".java")),
            )
            .unwrap();
            rows.push_str(&format!("src/{file},{used},{used}\n"));
        }
        fs::write(repo.join("tables/org.openrewrite.java.table.TypeUses.csv"), rows).unwrap();
        commit(repo)
    }
}

#[test]
fn a_comparison_leads_with_a_changed_recipe_and_not_with_changed_code() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    let rewrite = Rewrite(repo);
    let narrow = rewrite.revision("com.example.billing..*", &[("Billing.java", "com.example.billing.Invoice")]);
    // Only the recipe changed: the run it configures exported more, though no source did.
    let wide = rewrite.revision(
        "com.example..*",
        &[
            ("Billing.java", "com.example.billing.Invoice"),
            ("Billing.java", "com.example.shipping.Parcel"),
        ],
    );
    // Only the code changed.
    let coded = rewrite.revision(
        "com.example..*",
        &[
            ("Billing.java", "com.example.billing.Invoice"),
            ("Billing.java", "com.example.shipping.Parcel"),
            ("Ledger.java", "com.example.billing.Invoice"),
        ],
    );
    // Both.
    let both = rewrite.revision(
        "com.example.billing..*",
        &[
            ("Billing.java", "com.example.billing.Invoice"),
            ("Audit.java", "com.example.billing.Invoice"),
        ],
    );
    let compare = |before: &str, after: &str| {
        let (ok, stdout, stderr) = run(
            repo,
            path.path(),
            &["compare", &format!("{before}..{after}"), "-p", "types", "--json"],
        );
        assert!(ok, "{stderr}");
        serde_json::from_str::<Value>(&stdout).unwrap()
    };
    let lead = |document: &Value| document["notices"][0].as_str().unwrap_or_default().to_owned();

    let recipe = compare(&narrow, &wide);
    let record = &recipe["after"]["provenance"];
    assert_eq!(record["configuration"]["declared"], json!(["rewrite.yml"]));
    assert_eq!(record["configuration"]["files"][0]["path"], "rewrite.yml");
    assert_eq!(
        record["extractor"]["release"],
        recipe["before"]["provenance"]["extractor"]["release"]
    );
    assert_eq!(recipe["attribution"]["status"], "differs");
    assert_eq!(
        recipe["attribution"]["differences"],
        json!([{"part": "configuration", "changed": ["rewrite.yml"], "added": [], "removed": []}])
    );
    assert!(
        recipe["comparison"]["changes"]
            .as_array()
            .is_some_and(|changes| !changes.is_empty())
    );
    assert!(
        lead(&recipe).starts_with("The extractor's configuration changed (`rewrite.yml`):")
            && lead(&recipe).ends_with("rather than from the code."),
        "{}",
        recipe["notices"]
    );
    // The text output leads with it too.
    let (ok, stdout, stderr) = run(repo, path.path(), &["compare", &format!("{narrow}..{wide}"), "-p", "types"]);
    assert!(ok, "{stderr}");
    let first_note = stdout.lines().find(|line| line.starts_with("Note: ")).unwrap();
    assert!(first_note.starts_with("Note: The extractor's configuration changed"), "{stdout}");

    let code = compare(&wide, &coded);
    assert_eq!(code["attribution"], json!({"status": "same", "differences": [], "unrecorded": []}));
    assert!(code["comparison"]["changes"].as_array().is_some_and(|changes| !changes.is_empty()));
    assert!(!lead(&code).contains("configuration changed"), "{}", code["notices"]);

    let mixed = compare(&coded, &both);
    assert_eq!(mixed["attribution"]["status"], "differs");
    assert!(
        lead(&mixed).starts_with("The extractor's configuration changed (`rewrite.yml`):"),
        "{}",
        mixed["notices"]
    );

    // An extraction saved before Projections recorded what produced it is unknown, never a difference.
    let saved = tempfile::tempdir().unwrap();
    let show = |revision: &str, file: &str| {
        let (ok, stdout, stderr) = run(repo, path.path(), &["show", revision, "-p", "types", "--json"]);
        assert!(ok, "{stderr}");
        let mut document: Value = serde_json::from_str(&stdout).unwrap();
        if file == "old.json" {
            let provenance = document["provenance"].as_object_mut().unwrap();
            provenance.remove("configuration");
            provenance["extractor"].as_object_mut().unwrap().remove("release");
        }
        let file = saved.path().join(file);
        fs::write(&file, serde_json::to_vec(&document).unwrap()).unwrap();
        file
    };
    let (old, new) = (show(&narrow, "old.json"), show(&wide, "new.json"));
    let (ok, stdout, stderr) = run(
        repo,
        path.path(),
        &[
            "compare",
            "--before-extraction",
            old.to_str().unwrap(),
            "--after-extraction",
            new.to_str().unwrap(),
            "--json",
        ],
    );
    assert!(ok, "{stderr}");
    let legacy: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        legacy["attribution"],
        json!({"status": "unknown", "differences": [], "unrecorded": ["before"]})
    );
    let notices = legacy["notices"].as_array().unwrap();
    assert!(
        notices
            .iter()
            .all(|notice| !notice.as_str().unwrap().contains("configuration changed"))
    );
    assert!(
        notices
            .last()
            .unwrap()
            .as_str()
            .unwrap()
            .starts_with("The before extraction was saved before")
    );
}

#[test]
fn a_sparse_checkout_records_the_configuration_it_left_out_as_the_commit_does() {
    let root = fixture();
    let path = no_node_path();
    let repo = root.path();
    fs::create_dir_all(repo.join(".projections")).unwrap();
    fs::create_dir_all(repo.join("config")).unwrap();
    fs::write(
        repo.join(".projections/files.json"),
        serde_json::to_vec(&json!({"id":"files","extractor":"repository-map","renderer":"file-packing",
            "configuration":["config/*.yml"]}))
        .unwrap(),
    )
    .unwrap();
    fs::write(repo.join("config/rewrite.yml"), "type: specs.openrewrite.org/v1beta/recipe\n").unwrap();
    let head = commit(repo);
    git(repo, &["sparse-checkout", "set", "--no-cone", "/*", "!/config/"]);
    assert!(!repo.join("config/rewrite.yml").exists());
    let (ok, stdout, stderr) = run(repo, path.path(), &["compare", &head, "-p", "files", "--json"]);
    assert!(ok, "{stderr}");
    let comparison: Value = serde_json::from_str(&stdout).unwrap();
    for side in ["before", "after"] {
        assert_eq!(
            comparison[side]["provenance"]["configuration"]["files"][0]["path"], "config/rewrite.yml",
            "{side}"
        );
    }
    assert_eq!(comparison["attribution"]["status"], "same", "{}", comparison["attribution"]);
}
