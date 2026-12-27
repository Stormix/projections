//! An extractor's result file (`.decisions/0070-extractor-result-file.md`): a document published in the file the
//! request names is the result, and stdout is then only log; one that publishes nothing is read from stdout.

#![cfg(unix)]

mod support;

use serde_json::json;
use std::{fs, path::Path, process::Command};

const EXTRACTION: &str =
    r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;

/// Reads the request on stdin into `$request`, and the file it names in `result.file` into `$file`.
const READ: &str = r#"request=$(cat); file=$(printf '%s' "$request" | grep -o '"result":{"file":"[^"]*"' | cut -d '"' -f 6);"#;

/// A committed repository whose projection `probe` runs `script` after [`READ`], with `execution`.
fn repository(script: &str, execution: serde_json::Value) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let status = Command::new("git")
            .args(["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"])
            .args(["-c", "user.name=Result", "-c", "user.email=result@example.invalid"])
            .args(args)
            .current_dir(root.path())
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .status()
            .unwrap();
        assert!(status.success());
    };
    git(&["init", "--template=", "--quiet"]);
    fs::create_dir_all(root.path().join(".projections")).unwrap();
    fs::write(
        root.path().join(".projections/probe.json"),
        serde_json::to_vec(&json!({"id": "probe", "renderer": "graph", "execution": execution,
            "extractor": {"command": ["/bin/sh", "-c", format!("{READ} {script}")]}}))
        .unwrap(),
    )
    .unwrap();
    git(&["add", "--all"]);
    git(&["commit", "--quiet", "-m", "probe"]);
    root
}

/// What `probe` extracts with `script`, or its error.
fn extract(script: &str, execution: serde_json::Value) -> Result<serde_json::Value, String> {
    let root = repository(script, execution);
    run(root.path())
}

/// What `probe` extracts with `script`, and the output its run recorded.
fn extract_recorded(script: &str) -> (serde_json::Value, serde_json::Value) {
    let root = repository(script, json!({}));
    let runner = support::runner(root.path().into(), true);
    let shown = runner.show("probe", "working-tree", None).unwrap();
    let recorded = runner.outputs.lock().unwrap().last().unwrap().clone();
    (shown, recorded)
}

/// The error, followed by the failure the extractor reported, if any, as the CLI names it.
fn run(root: &Path) -> Result<serde_json::Value, String> {
    support::runner(root.into(), true)
        .show("probe", "working-tree", None)
        .map_err(|error| {
            let reported = projections_cli::runtime::reported_failure(&error).unwrap_or_default();
            format!("{error:#}\nReported: {reported}")
        })
}

/// Publishes [`EXTRACTION`] as an SDK does: written beside the file, then renamed to it.
fn publish(document: &str) -> String {
    format!(r#"printf '%s' '{document}' > "$file.tmp" && mv "$file.tmp" "$file";"#)
}

fn entities(document: &serde_json::Value) -> serde_json::Value {
    document["extraction"]["entities"].clone()
}

#[test]
fn a_published_result_is_read_and_stdout_beside_it_is_only_log() {
    let published = extract(
        &format!("echo 'Loading the schema'; {} echo 'done'", publish(EXTRACTION)),
        json!({}),
    )
    .unwrap();
    assert_eq!(entities(&published)[0]["id"], "one");
    // The request names a file that doesn't exist yet, inside a private directory removed once it was read.
    let published = extract(
        &format!(
            r#"mode() {{ stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }}; test -n "$file" && test ! -e "$file" && test "$(mode "$(dirname "$(dirname "$file")")")" = 700 || exit 3; {}"#,
            publish(EXTRACTION)
        ),
        json!({"maxOutputBytes": 4096}),
    )
    .unwrap();
    assert_eq!(entities(&published)[0]["id"], "one");
}

#[test]
fn what_an_extractor_printed_beside_its_result_is_recorded_after_its_stderr() {
    let (published, recorded) = extract_recorded(&format!("echo 'Loading the schema'; echo 'a note' >&2; {}", publish(EXTRACTION)));
    assert_eq!(entities(&published)[0]["id"], "one");
    // Its stdout, as every extractor's, is its document; what it printed follows stderr, as in the run's log.
    assert_eq!(recorded["stdout"], EXTRACTION);
    assert_eq!(recorded["stderr"], "a note\n\n[stdout]\nLoading the schema\n");
}

#[test]
fn an_extractor_that_publishes_nothing_is_read_from_stdout() {
    let legacy = extract(&format!("printf '%s' '{EXTRACTION}'"), json!({})).unwrap();
    assert_eq!(entities(&legacy)[0]["id"], "one");
    // Then stdout is still the one document it was, and anything else printed there breaks it.
    let error = extract(&format!("echo 'Loading the schema'; printf '%s' '{EXTRACTION}'"), json!({})).unwrap_err();
    assert!(error.contains("Engine rejected input"), "{error}");
}

#[test]
fn an_extractor_that_succeeds_without_a_result_says_so() {
    let error = extract("echo '' >&2", json!({})).unwrap_err();
    assert!(error.contains("exited without publishing a result"), "{error}");
}

#[test]
fn a_failed_extractor_never_publishes_an_extraction_but_may_publish_its_failure() {
    let error = extract(&format!("{} exit 1", publish(EXTRACTION)), json!({})).unwrap_err();
    assert!(error.contains("exited with"), "{error}");
    let report = r#"{"protocolVersion":0,"failure":{"summary":"The schema has no tables"}}"#;
    let error = extract(&format!("echo 'printed'; {} exit 1", publish(report)), json!({})).unwrap_err();
    assert!(error.contains("The schema has no tables"), "{error}");
    // A failure report is never a success.
    let error = extract(&publish(report), json!({})).unwrap_err();
    assert!(error.contains("failure-report-on-success"), "{error}");
}

#[test]
fn a_result_left_incomplete_or_not_a_file_or_not_json_or_too_large_fails() {
    let error = extract(r#"printf '{"protocolVersion"' > "$file.tmp";"#, json!({})).unwrap_err();
    assert!(error.contains("left an incomplete result"), "{error}");
    // Found while it runs, or once it has ended.
    let error = extract(r#"ln -s /etc/hosts "$file";"#, json!({})).unwrap_err();
    assert!(error.contains("is a link") || error.contains("wrote a link"), "{error}");
    let error = extract(r#"mkdir "$file";"#, json!({})).unwrap_err();
    assert!(
        error.contains("not a regular file") || error.contains("wrote a directory"),
        "{error}"
    );
    let error = extract(&publish(&EXTRACTION[..30]), json!({})).unwrap_err();
    assert!(error.contains("truncated or invalid JSON at byte 30"), "{error}");
    let error = extract(&publish(EXTRACTION), json!({"maxOutputBytes": 50})).unwrap_err();
    assert!(
        error.contains(&format!(
            "exceeds execution.maxOutputBytes (50 bytes): it is {} bytes",
            EXTRACTION.len()
        )),
        "{error}"
    );
}

#[test]
fn an_extractor_writing_more_than_a_result_to_its_directory_is_stopped_while_it_runs() {
    for (script, said) in [
        (
            r#"head -c 50000000 /dev/zero > "$file.tmp"; sleep 20;"#,
            "wrote more to the result directory than a result may hold",
        ),
        (
            r#"mkdir "$(dirname "$file")/pj-canary-name"; sleep 20;"#,
            "wrote a directory to the result directory, where only its result may be",
        ),
        (
            r#"chmod 000 "$(dirname "$file")"; sleep 20;"#,
            "made its result directory unreadable to the runner",
        ),
    ] {
        let started = std::time::Instant::now();
        let error = extract(script, json!({"maxOutputBytes": 4096, "timeoutMs": 60000})).unwrap_err();
        assert!(error.contains(said) && !error.contains("pj-canary-name"), "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(15), "{:?}", started.elapsed());
    }
    // A writer that ends between two looks is found once it has.
    let error = extract(
        &format!(r#"mkdir "$(dirname "$file")/pj-canary-name"; {}"#, publish(EXTRACTION)),
        json!({}),
    )
    .unwrap_err();
    assert!(
        error.contains("wrote a directory to the result directory") && !error.contains("pj-canary-name"),
        "{error}"
    );
}

#[test]
fn stdout_as_log_is_never_stopped_for_its_length() {
    // Far more than its output limit on stdout, then a result: stdout was only log.
    let published = extract(
        &format!("head -c 300000 /dev/zero | tr '\\0' 'x'; {}", publish(EXTRACTION)),
        json!({"maxOutputBytes": 4096}),
    )
    .unwrap();
    assert_eq!(entities(&published)[0]["id"], "one");
    // A failure shows that log's start and end, and how much was left out between them.
    let report = r#"{"protocolVersion":0,"failure":{"summary":"It broke"}}"#;
    let error = extract(
        &format!(
            "printf 'first line\\n'; head -c 3000000 /dev/zero | tr '\\0' 'x'; printf '\\nlast line\\n'; {} exit 1",
            publish(report)
        ),
        json!({"maxOutputBytes": 4096}),
    )
    .unwrap_err();
    assert!(error.contains("It broke"), "{error}");
    assert!(error.contains("[stdout]\nfirst line\n") && error.contains("last line"), "{error}");
    assert!(error.contains(" bytes omitted"), "{error}");
    // A result it failed to publish is the failure, however much it printed: stdout was only log.
    let error = extract(
        r#"head -c 300000 /dev/zero | tr '\0' 'x'; printf '{' > "$file.tmp";"#,
        json!({"maxOutputBytes": 4096}),
    )
    .unwrap_err();
    assert!(
        error.contains("left an incomplete result") && !error.contains("to stdout"),
        "{error}"
    );
    // So is one the runner stopped: it timed out, however much it printed.
    let error = extract(
        r#"head -c 300000 /dev/zero | tr '\0' 'x'; sleep 20;"#,
        json!({"maxOutputBytes": 4096, "timeoutMs": 1000}),
    )
    .unwrap_err();
    assert!(error.contains("timed out") && !error.contains("to stdout"), "{error}");
}
