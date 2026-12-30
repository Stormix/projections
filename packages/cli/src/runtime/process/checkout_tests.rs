//! Where the runner looks before it knows a checkout's root, and where a probe without trust runs.

use super::{away_from, probe_path_on};
#[cfg(unix)]
use projections_extractor_sdk::programs::enclosing_checkout;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// An empty file named `name` in `directory`, made with the directory.
fn file(directory: &Path, name: &str) -> PathBuf {
    fs::create_dir_all(directory).unwrap();
    let file = directory.join(name);
    fs::write(&file, "").unwrap();
    file
}

fn path(directories: &[&Path]) -> std::ffi::OsString {
    std::env::join_paths(directories).unwrap()
}

/// A `.git` directory Git takes for a checkout's: one holding `HEAD`, `objects` and `refs`.
fn git_directory_in(directory: &Path) {
    let dot_git = directory.join(".git");
    fs::create_dir_all(dot_git.join("objects")).unwrap();
    fs::create_dir_all(dot_git.join("refs")).unwrap();
    fs::write(dot_git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
}

#[test]
fn a_probes_path_drops_relative_directories_and_the_repositorys() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, machine) = (scratch.path().join("repository"), scratch.path().join("machine"));
    fs::create_dir_all(repository.join("bin")).unwrap();
    fs::create_dir_all(&machine).unwrap();
    let excluded: [&Path; 1] = [&repository];
    let search_path = path(&[&repository.join("bin"), &machine, Path::new("relative")]);
    let environment = BTreeMap::from([("PATH".to_owned(), search_path.to_string_lossy().into_owned())]);
    // Whatever the program: no `NoDefaultCurrentDirectoryInExePath`, which only a batch file reads.
    assert_eq!(
        probe_path_on(&environment, &excluded, false),
        [("PATH".to_owned(), machine.to_string_lossy().into_owned())]
    );
}

#[test]
fn a_probe_without_trust_never_runs_in_a_temporary_directory_inside_the_repository() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, outside) = (scratch.path().join("repository"), scratch.path().join("outside"));
    fs::create_dir_all(repository.join("tmp")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    let excluded: [&Path; 1] = [&repository];
    assert_eq!(away_from(repository.join("tmp"), &excluded), None);
    assert_eq!(away_from(outside.clone(), &excluded), Some(outside));
    // One that can't be resolved is never used either.
    assert_eq!(away_from(scratch.path().join("absent"), &excluded), None);
}

#[cfg(unix)]
#[test]
fn when_git_cant_say_the_root_the_enclosing_checkout_stays_excluded() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = tempfile::tempdir().unwrap();
    let base = projections_extractor_sdk::canonical(scratch.path()).unwrap();
    let root = base.join("checkout");
    git_directory_in(&root);
    // A start Git can't look from (it doesn't exist), below the checkout: the checkout stands for its root.
    let runner = crate::runtime::Runner::at_checkout(root.join("missing").join("sub"), false);
    assert_eq!(runner.repo, root);
    // So a program the checkout plants on PATH is never found, even from its own subdirectory.
    let ran = base.join("ran.txt");
    fs::create_dir_all(root.join("bin")).unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(
        root.join("bin").join("tool"),
        format!("#!/bin/sh\necho ran > '{}'\n", ran.display()),
    )
    .unwrap();
    fs::set_permissions(root.join("bin").join("tool"), fs::Permissions::from_mode(0o755)).unwrap();
    let environment = BTreeMap::from([("PATH".to_owned(), path(&[&root.join("bin")]).to_string_lossy().into_owned())]);
    let error = runner
        .run_argv(&["tool".to_owned()], &root.join("src"), None, 30_000, &environment)
        .unwrap_err();
    assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
    assert!(!ran.exists(), "the checkout's tool ran");
    // With no `.git` above at all, the root stays where it started.
    let alone = base.join("alone").join("missing");
    assert_eq!(crate::runtime::Runner::at_checkout(alone.clone(), false).repo, alone);
}

#[cfg(unix)]
#[test]
fn a_checkout_on_a_branch_whose_name_isnt_utf8_is_still_the_boundary_and_its_git_never_runs() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = tempfile::tempdir().unwrap();
    let base = projections_extractor_sdk::canonical(scratch.path()).unwrap();
    let repo = base.join("repo");
    git_directory_in(&repo);
    // Git takes a branch named `caf\xe9`, and so does this.
    fs::write(repo.join(".git").join("HEAD"), b"ref: refs/heads/caf\xe9\n").unwrap();
    fs::create_dir_all(repo.join("sub")).unwrap();
    let boundary = enclosing_checkout(&repo.join("sub"));
    assert_eq!(boundary, repo);
    // The pre-root lookup, from the subdirectory, never starts a `git` the checkout plants on an absolute PATH entry.
    let ran = base.join("ran.txt");
    let git = file(&repo.join("bin"), "git");
    fs::write(&git, format!("#!/bin/sh\necho ran > '{}'\n", ran.display())).unwrap();
    fs::set_permissions(&git, fs::Permissions::from_mode(0o755)).unwrap();
    let probe = crate::runtime::Runner::new(boundary, false);
    let environment = BTreeMap::from([("PATH".to_owned(), path(&[&repo.join("bin")]).to_string_lossy().into_owned())]);
    let error = probe
        .run_argv(
            &["git".to_owned(), "--version".to_owned()],
            &repo.join("sub"),
            None,
            30_000,
            &environment,
        )
        .unwrap_err();
    assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
    assert!(!ran.exists(), "the checkout's git ran");
}

#[test]
fn a_program_in_a_sibling_worktree_of_the_examined_one_is_never_started() {
    let scratch = tempfile::tempdir().unwrap();
    let base = fs::canonicalize(scratch.path()).unwrap();
    let main = base.join("main");
    fs::create_dir_all(&main).unwrap();
    let git = |directory: &Path, args: &[&str]| {
        let status = std::process::Command::new("git")
            .current_dir(directory)
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    };
    git(&main, &["init", "-q"]);
    git(&main, &["commit", "-q", "--allow-empty", "-m", "first"]);
    git(&main, &["worktree", "add", "-q", "../one"]);
    git(&main, &["worktree", "add", "-q", "../two"]);
    // As Windows names it, so no execute bit is asked for.
    file(&base.join("two").join("bin"), "tool.exe");
    file(&main.join("bin"), "tool.exe");
    let installed = file(&base.join("machine"), "tool.exe");
    let searched = std::env::join_paths([base.join("two").join("bin"), main.join("bin"), base.join("machine")]).unwrap();
    let one = base.join("one");
    let found = super::located_on("tool", Some(&searched), super::Finding::Untrusted(&[&one]), true).unwrap();
    assert_eq!(found, installed.to_string_lossy());
}
