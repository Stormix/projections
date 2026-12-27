use std::{collections::BTreeSet, path::Path};

use serde_json::json;

use super::{CloneShape, Partial};
use crate::runtime::{ProcessFailure, Runner};

/// Runs Git in `directory`, as the runner does.
fn git(directory: &Path, args: &[&str]) -> String {
    let runner = Runner::new(directory.into(), false);
    String::from_utf8(runner.git(directory, args, None, 16 * 1024 * 1024).unwrap())
        .unwrap()
        .trim()
        .to_owned()
}

/// A repository of two commits, each writing `db/schema.rb` and `workflows/ci.yml`, that serves partial clones.
fn origin() -> tempfile::TempDir {
    origin_of(&["ci"])
}

/// [`origin`], writing a workflow for each of `workflows`.
fn origin_of(workflows: &[&str]) -> tempfile::TempDir {
    let origin = tempfile::tempdir().unwrap();
    let root = origin.path();
    git(root, &["init", "--quiet", "--template="]);
    for (version, tables) in [(1, "users"), (2, "users, posts")] {
        std::fs::create_dir_all(root.join("db")).unwrap();
        std::fs::create_dir_all(root.join("workflows")).unwrap();
        std::fs::write(root.join("db/schema.rb"), format!("# {tables}\n")).unwrap();
        for workflow in workflows {
            // Each its own blob: Git stores files with the same content once.
            std::fs::write(
                root.join(format!("workflows/{workflow}.yml")),
                format!("name: {workflow}\nversion: {version}\n"),
            )
            .unwrap();
        }
        git(root, &["add", "--all"]);
        git(
            root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--quiet",
                "--message",
                &format!("Version {version}"),
            ],
        );
    }
    git(root, &["config", "uploadpack.allowFilter", "true"]);
    git(root, &["config", "uploadpack.allowAnySHA1InWant", "true"]);
    origin
}

/// A clone of `origin` made with `options` (`--filter=blob:none`, `--depth=1`), in a directory of its own.
fn clone(origin: &Path, options: &[&str]) -> (tempfile::TempDir, std::path::PathBuf) {
    let parent = tempfile::tempdir().unwrap();
    let mut args = vec!["clone", "--quiet", "--no-local"];
    args.extend(options);
    args.extend([origin.to_str().unwrap(), "clone"]);
    // Setting the clone up is the test's own Git, not the runner's: a clone reaches a remote, which only the network
    // gate may start.
    let cloned = std::process::Command::new("git")
        .args(&args)
        .current_dir(parent.path())
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(cloned.status.success(), "{}", String::from_utf8_lossy(&cloned.stderr));
    let root = parent.path().join("clone");
    (parent, root)
}

/// The blobs `tree` holds that the clone at `root` lacks.
fn missing(root: &Path, tree: &str) -> Vec<String> {
    git(root, &["rev-list", "--objects", "--no-object-names", "--missing=print", tree])
        .lines()
        .filter_map(|line| line.strip_prefix('?').map(str::to_owned))
        .collect()
}

#[test]
fn a_clone_is_found_complete_partial_or_shallow() {
    let origin = origin();
    assert_eq!(Runner::new(origin.path().into(), false).clone_shape(), CloneShape::default());
    let (_parent, partial) = clone(origin.path(), &["--filter=blob:none"]);
    let shape = Runner::new(partial.clone(), false).clone_shape();
    assert_eq!(
        shape,
        CloneShape {
            partial: Some(Partial {
                remote: Some("origin".into()),
                setting: "remote.origin.partialclonefilter=blob:none".into()
            }),
            shallow: false
        }
    );
    let findings = shape.findings();
    assert_eq!(findings.len(), 1);
    assert!(findings[0].starts_with("This is a partial clone (remote.origin.partialclonefilter=blob:none)"));
    assert!(findings[0].contains("`git backfill` (Git 2.49 or later)"), "{}", findings[0]);
    let (_parent, shallow) = clone(origin.path(), &["--depth=1"]);
    let shape = Runner::new(shallow, false).clone_shape();
    assert_eq!(
        shape,
        CloneShape {
            partial: None,
            shallow: true
        }
    );
    assert!(shape.findings()[0].contains("`git fetch --unshallow`"), "{:?}", shape.findings());
    // Found once per run, and shared by the runners cloned from it: what the configuration says later is the next run's.
    let runner = Runner::new(partial.clone(), false);
    assert!(runner.clone_shape().partial.is_some());
    git(&partial, &["config", "--unset", "remote.origin.partialclonefilter"]);
    git(&partial, &["config", "--unset", "remote.origin.promisor"]);
    assert!(runner.clone().clone_shape().partial.is_some());
}

#[test]
fn a_partial_clone_names_its_filter_and_fetches_from_the_remote_its_extension_names() {
    let shape = CloneShape::parse("extensions.partialclone upstream\nremote.upstream.promisor true", false);
    let partial = shape.partial.unwrap();
    assert_eq!(partial.setting, "remote.upstream.promisor=true");
    assert_eq!(partial.remote.as_deref(), Some("upstream"));
    assert!(
        partial.remedy().contains("`git fetch --refetch --no-filter upstream`"),
        "{}",
        partial.remedy()
    );
    // A remote named with dots, a promisor turned off, and a name that reads as an option.
    let shape = CloneShape::parse("remote.my.mirror.partialclonefilter tree:0", false);
    assert_eq!(shape.partial.unwrap().remote.as_deref(), Some("my.mirror"));
    assert_eq!(CloneShape::parse("remote.origin.promisor false", false).partial, None);
    let partial = CloneShape::parse("remote.-u.partialclonefilter blob:none", false).partial.unwrap();
    assert_eq!(partial.remote, None);
    assert!(partial.remedy().contains("--no-filter origin`"), "{}", partial.remedy());
}

#[test]
fn a_partial_clone_fetches_the_blobs_a_revision_is_read_for_in_one_batch() {
    let origin = origin();
    let (_parent, root) = clone(origin.path(), &["--filter=blob:none"]);
    let runner = Runner::new(root.clone(), false);
    let tree = git(&root, &["rev-parse", "HEAD~1^{tree}"]);
    let schema = git(&root, &["rev-parse", "HEAD~1:db/schema.rb"]);
    let workflow = git(&root, &["rev-parse", "HEAD~1:workflows/ci.yml"]);
    let mut lacking = missing(&root, &tree);
    lacking.sort();
    let mut both = vec![schema.clone(), workflow.clone()];
    both.sort();
    assert_eq!(lacking, both);
    // Only what is wanted is fetched.
    runner.prefetch(&tree, &BTreeSet::from([schema.as_str()]));
    assert_eq!(missing(&root, &tree), vec![workflow.clone()]);
    // A complete clone has nothing to fetch, and nowhere to fetch it from.
    let complete = Runner::new(origin.path().into(), false);
    complete.prefetch(&tree, &BTreeSet::from([workflow.as_str()]));
    assert_eq!(missing(&root, &tree), vec![workflow]);
}

/// Copying a commit out of a partial clone (for a fresh workspace, or a container) fetches what it lacks in one request,
/// where Git alone would fetch each file apart.
#[test]
#[cfg(unix)]
fn a_commit_copied_out_of_a_partial_clone_is_fetched_in_one_request() {
    use std::os::unix::fs::PermissionsExt;
    let workflows: Vec<String> = (1..=15).map(|number| format!("w{number}")).collect();
    let origin = origin_of(&workflows.iter().map(String::as_str).collect::<Vec<_>>());
    let (parent, root) = clone(origin.path(), &["--filter=blob:none"]);
    // Each request to the remote runs its upload-pack once: this one counts them.
    let requests = parent.path().join("requests");
    let counting = parent.path().join("upload-pack");
    std::fs::write(
        &counting,
        format!("#!/bin/sh\necho request >> '{}'\nexec git upload-pack \"$@\"\n", requests.display()),
    )
    .unwrap();
    std::fs::set_permissions(&counting, std::fs::Permissions::from_mode(0o755)).unwrap();
    git(&root, &["config", "remote.origin.uploadpack", counting.to_str().unwrap()]);
    let commit = git(&root, &["rev-parse", "HEAD~1"]);
    let tree = git(&root, &["rev-parse", "HEAD~1^{tree}"]);
    assert_eq!(missing(&root, &tree).len(), 16);
    let copy = Runner::new(root.clone(), false).materialize_paths(&commit, None).unwrap();
    assert_eq!(std::fs::read_to_string(copy.root().join("db/schema.rb")).unwrap(), "# users\n");
    assert_eq!(std::fs::read_to_string(&requests).unwrap().lines().count(), 1);
    assert!(missing(&root, &tree).is_empty());
}

#[test]
fn an_extractor_that_times_out_in_a_partial_clone_is_told_to_fetch_first() {
    let origin = origin();
    let (_parent, root) = clone(origin.path(), &["--filter=blob:none"]);
    let definition = json!({"id": "typescript-public-api-sdk", "title": "SDK", "extractor": "typescript-public-api", "renderer": "api"});
    let timed_out = || {
        anyhow::Error::from(ProcessFailure {
            message: "projections timed out after 30000 ms".into(),
            stdout: Vec::new(),
            stderr: Vec::new(),
            timed_out: true,
            overflow: None,
            runner_git: false,
            log: None,
            printed: Vec::new(),
        })
    };
    let message = format!("{:#}", Runner::new(root.clone(), false).timeout_advice(&definition, timed_out()));
    assert!(
        message.starts_with(
            "projections timed out after 30000 ms. This is a partial clone (remote.origin.partialclonefilter=blob:none), so each file the extractor read that the clone doesn't have was fetched from the remote"
        ),
        "{message}"
    );
    assert!(
        message.ends_with(
            "or clone again without `--filter`. If it still runs out of time after that, give it longer with the definition's execution.timeoutMs (now 180000, at most 3600000), or read less with execution.scope"
        ),
        "{message}"
    );
    let trying = Runner::new(root, false).with_trials(vec![definition.clone()]).unwrap();
    let message = format!("{:#}", trying.timeout_advice(&definition, timed_out()));
    assert!(
        message.contains(
            "If it still runs out of time after that, typescript-public-api-sdk is a proposed definition: adopt it (projections adopt typescript-public-api-sdk), then give it longer"
        ),
        "{message}"
    );
}

#[test]
fn an_extractor_whose_fetch_failed_in_a_partial_clone_is_told_why() {
    let origin = origin();
    let (_parent, root) = clone(origin.path(), &["--filter=blob:none"]);
    let failed = |stderr: &str| anyhow::Error::from(ProcessFailure::exited("projections exited with exit status: 1", stderr, false));
    let fetch = "fatal: could not fetch 0123456789abcdef0123456789abcdef01234567 from promisor remote";
    let runner = Runner::new(root, false);
    let advice = runner.lazy_fetch_failure(&failed(fetch)).unwrap();
    assert!(
        advice.starts_with("This is a partial clone (remote.origin.partialclonefilter=blob:none)"),
        "{advice}"
    );
    assert_eq!(runner.lazy_fetch_failure(&failed("error: something else")), None);
    // A complete clone's failure is never put down to fetching.
    assert_eq!(Runner::new(origin.path().into(), false).lazy_fetch_failure(&failed(fetch)), None);
}

#[test]
fn offline_a_partial_clone_fetches_nothing_and_says_why_a_file_is_missing() {
    let origin = origin();
    let (_parent, root) = clone(origin.path(), &["--filter=blob:none"]);
    let offline = Runner::new(root.clone(), false).with_network(crate::network::Policy {
        remote: false,
        offline: true,
    });
    let tree = git(&root, &["rev-parse", "HEAD~1^{tree}"]);
    let schema = git(&root, &["rev-parse", "HEAD~1:db/schema.rb"]);
    // Neither the batch nor Git's own lazy fetch reaches the remote.
    offline.prefetch(&tree, &BTreeSet::from([schema.as_str()]));
    assert!(missing(&root, &tree).contains(&schema));
    let error = offline.git(&root, &["cat-file", "-p", &schema], None, 1024 * 1024).unwrap_err();
    assert!(missing(&root, &tree).contains(&schema));
    let advice = offline.lazy_fetch_failure(&error).unwrap();
    assert!(advice.contains("--offline turns off fetching the files it lacks"), "{advice}");
}

#[test]
fn explore_and_doctor_say_a_clone_is_partial() {
    let origin = origin();
    let (_parent, root) = clone(origin.path(), &["--filter=blob:none"]);
    let runner = Runner::new(root, false);
    let note = crate::sweep::partial_note(&runner).unwrap();
    assert!(
        note.starts_with("This is a partial clone (remote.origin.partialclonefilter=blob:none): the files the swept commits need"),
        "{note}"
    );
    assert_eq!(crate::sweep::partial_note(&Runner::new(origin.path().into(), false)), None);
    let report = crate::doctor::doctor(&runner, &[]);
    let clone = report["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["title"] == "Clone")
        .unwrap_or_else(|| panic!("{report}"));
    assert_eq!(clone["status"], "warn");
    assert!(clone["message"].as_str().unwrap().contains("`git backfill`"), "{clone}");
}
