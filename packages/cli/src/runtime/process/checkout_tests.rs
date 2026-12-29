//! Where the runner looks before it knows a checkout's root, and where a probe without trust runs.

use super::super::program::{away_from, probe_path_on, search};
use super::enclosing_checkout;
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
fn git_is_first_found_outside_the_checkout_a_subdirectory_is_in() {
    let scratch = tempfile::tempdir().unwrap();
    // As the SDK names a path, which on Windows drops the verbatim prefix `canonicalize` adds.
    let root = projections_extractor_sdk::canonical(scratch.path()).unwrap().join("checkout");
    git_directory_in(&root);
    fs::create_dir_all(root.join("packages").join("app")).unwrap();
    assert_eq!(enclosing_checkout(&root.join("packages").join("app")), root);
    assert_eq!(enclosing_checkout(&root), root);
    // Git passes over a `.git` it can't take for a checkout's, an empty one or one missing `objects`, and so does this.
    fs::create_dir_all(root.join("packages").join(".git")).unwrap();
    fs::create_dir_all(root.join("packages").join("app").join(".git").join("refs")).unwrap();
    fs::write(root.join("packages").join("app").join(".git").join("HEAD"), "x").unwrap();
    assert_eq!(enclosing_checkout(&root.join("packages").join("app")), root);
    // A checkout's `.git` may be a file (a worktree, a submodule).
    let worktree = projections_extractor_sdk::canonical(scratch.path()).unwrap().join("worktree");
    fs::create_dir_all(worktree.join("src")).unwrap();
    fs::write(worktree.join(".git"), "gitdir: elsewhere\n").unwrap();
    assert_eq!(enclosing_checkout(&worktree.join("src")), worktree);
}

#[test]
fn a_checkout_inside_a_home_directory_checkout_still_finds_the_homes_git() {
    // A dotfiles checkout at the home directory, Git installed under it, and the checkout examined below it.
    let scratch = tempfile::tempdir().unwrap();
    let home = projections_extractor_sdk::canonical(scratch.path()).unwrap().join("home");
    git_directory_in(&home);
    let installed = home.join(".local").join("bin");
    let git = file(&installed, "git");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&git, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let checkout = home.join("projects").join("app");
    git_directory_in(&checkout);
    fs::create_dir_all(checkout.join("src")).unwrap();
    let root = enclosing_checkout(&checkout.join("src"));
    assert_eq!(root, checkout);
    // The pre-root probe excludes the checkout, not the home directory, so the home's Git is found.
    let excluded: [&Path; 2] = [&root, &checkout.join("src")];
    assert_eq!(search("git", &path(&[&installed]), false, Some(&excluded)), Some(git));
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
fn a_checkouts_git_directory_reached_through_a_link_is_its() {
    let scratch = tempfile::tempdir().unwrap();
    let base = projections_extractor_sdk::canonical(scratch.path()).unwrap();
    let (checkout, metadata) = (base.join("checkout"), base.join("metadata"));
    git_directory_in(&metadata);
    fs::create_dir_all(checkout.join("src")).unwrap();
    std::os::unix::fs::symlink(metadata.join(".git"), checkout.join(".git")).unwrap();
    assert_eq!(enclosing_checkout(&checkout.join("src")), checkout);
}

#[test]
fn a_git_directory_is_one_git_takes_its_head_and_its_common_directory_as_git_does() {
    let scratch = tempfile::tempdir().unwrap();
    let base = projections_extractor_sdk::canonical(scratch.path()).unwrap();
    let root = base.join("checkout");
    git_directory_in(&root);
    // A nested `.git` whose `HEAD` Git rejects is passed over, as Git passes it over.
    let nested = root.join("vendor").join("lib");
    fs::create_dir_all(nested.join(".git").join("objects")).unwrap();
    fs::create_dir_all(nested.join(".git").join("refs")).unwrap();
    fs::write(nested.join(".git").join("HEAD"), "junk\n").unwrap();
    fs::create_dir_all(nested.join("src")).unwrap();
    assert_eq!(enclosing_checkout(&nested.join("src")), root);
    // An object ID is a `HEAD` too.
    fs::write(nested.join(".git").join("HEAD"), format!("{}\n", "a".repeat(40))).unwrap();
    assert_eq!(enclosing_checkout(&nested.join("src")), nested);
    // A `.git` keeping its objects and refs in the directory its `commondir` names is a checkout's.
    let linked = base.join("linked");
    fs::create_dir_all(linked.join(".git")).unwrap();
    fs::write(linked.join(".git").join("HEAD"), "ref: refs/heads/topic\n").unwrap();
    fs::write(linked.join(".git").join("commondir"), "../../checkout/.git\n").unwrap();
    fs::create_dir_all(linked.join("src")).unwrap();
    assert_eq!(enclosing_checkout(&linked.join("src")), linked);
}

#[cfg(unix)]
#[test]
fn a_head_that_links_outside_refs_is_not_gits() {
    let scratch = tempfile::tempdir().unwrap();
    let base = projections_extractor_sdk::canonical(scratch.path()).unwrap();
    let (outer, inner) = (base.join("outer"), base.join("outer").join("inner"));
    git_directory_in(&outer);
    fs::create_dir_all(inner.join(".git").join("objects")).unwrap();
    fs::create_dir_all(inner.join(".git").join("refs")).unwrap();
    std::os::unix::fs::symlink("/etc/hosts", inner.join(".git").join("HEAD")).unwrap();
    assert_eq!(enclosing_checkout(&inner), outer);
    // One that links into `refs/` is.
    fs::remove_file(inner.join(".git").join("HEAD")).unwrap();
    std::os::unix::fs::symlink("refs/heads/main", inner.join(".git").join("HEAD")).unwrap();
    assert_eq!(enclosing_checkout(&inner), inner);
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
fn with_only_a_git_git_rejects_above_the_highest_one_is_the_boundary() {
    let scratch = tempfile::tempdir().unwrap();
    let base = projections_extractor_sdk::canonical(scratch.path()).unwrap();
    let (outer, inner) = (base.join("outer"), base.join("outer").join("inner"));
    fs::create_dir_all(outer.join(".git")).unwrap();
    fs::create_dir_all(inner.join(".git")).unwrap();
    fs::create_dir_all(inner.join("sub")).unwrap();
    // Excluding too much is safe, and too little isn't.
    assert_eq!(enclosing_checkout(&inner.join("sub")), outer);
}
