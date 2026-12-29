//! The programs a command that reaches the network starts: the runner's own, found as without trust.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

fn path(directories: &[&Path]) -> std::ffi::OsString {
    std::env::join_paths(directories).unwrap()
}

/// Runs the GitHub CLI's `api` through the network gate as a runner in `repository` with `trust` would, on `PATH` `path`.
fn permitted_gh(repository: &Path, trust: bool, path: &std::ffi::OsStr) -> anyhow::Result<String> {
    let runner = crate::runtime::Runner::new(repository.to_path_buf(), trust);
    let permit = crate::network::allow(&runner, crate::network::Basis::Command("test"), "testing the GitHub CLI's lookup")?;
    let mut environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    if let Ok(root) = std::env::var("SystemRoot") {
        environment.insert("SystemRoot".to_owned(), root);
    }
    crate::network::gh(&runner, &permit, crate::network::GH, &["api"], repository, &environment, 30_000)
}

#[cfg(unix)]
#[test]
fn a_trusted_runs_github_cli_is_never_one_the_checkout_plants_on_path() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let ran = scratch.path().join("ran.txt");
    fs::create_dir_all(repository.join("bin")).unwrap();
    fs::write(
        repository.join("bin").join(crate::network::GH),
        format!("#!/bin/sh\necho ran > '{}'\n", ran.display()),
    )
    .unwrap();
    fs::set_permissions(repository.join("bin").join(crate::network::GH), fs::Permissions::from_mode(0o755)).unwrap();
    let error = permitted_gh(&repository, true, &path(&[&repository.join("bin")])).unwrap_err();
    assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
    assert!(!ran.exists(), "the planted GitHub CLI ran");
}

#[cfg(windows)]
#[test]
fn the_github_cli_is_absent_with_only_a_batch_file_of_its_name_trusted_or_not() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, machine) = (scratch.path().join("repository"), scratch.path().join("machine"));
    let ran = scratch.path().join("ran.txt");
    fs::create_dir_all(&repository).unwrap();
    fs::create_dir_all(&machine).unwrap();
    fs::write(
        machine.join(format!("{}.cmd", crate::network::GH)),
        format!("@echo off\r\necho ran> \"{}\"\r\n", ran.display()),
    )
    .unwrap();
    for trust in [true, false] {
        let error = permitted_gh(&repository, trust, &path(&[&machine])).unwrap_err();
        assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
    }
    assert!(!ran.exists(), "the GitHub CLI's batch file ran");
}
