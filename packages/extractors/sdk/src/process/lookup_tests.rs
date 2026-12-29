//! How the SDK's runner finds a tool named without a directory.

use super::{Lookup, untrusted_name};
use crate::programs::path_of;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// A program `name` in `directory`, made with the directory, that runs on Unix.
fn program(directory: &Path, name: &str) -> PathBuf {
    fs::create_dir_all(directory).unwrap();
    let file = directory.join(name);
    fs::write(&file, "#!/bin/sh\nexit 0\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
    file
}

/// A checkout at `directory`: a `.git` Git takes for a checkout's.
#[cfg(unix)]
fn checkout_in(directory: &Path) {
    let dot_git = directory.join(".git");
    fs::create_dir_all(dot_git.join("objects")).unwrap();
    fs::create_dir_all(dot_git.join("refs")).unwrap();
    fs::write(dot_git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
}

fn lookup(trusted: bool, repository: &[&Path]) -> Lookup {
    Lookup {
        trusted,
        repository: repository.iter().map(|path| path.to_path_buf()).collect(),
    }
}

fn path(directories: &[&Path]) -> BTreeMap<String, String> {
    let joined = std::env::join_paths(directories).unwrap();
    BTreeMap::from([("PATH".to_owned(), joined.to_string_lossy().into_owned())])
}

#[test]
fn the_path_a_child_sees_is_the_last_spelling_on_windows_and_only_path_elsewhere() {
    let both = BTreeMap::from([("PATH".to_owned(), "a".to_owned()), ("Path".to_owned(), "b".to_owned())]);
    assert_eq!(path_of(&both, true).unwrap(), "b");
    assert_eq!(path_of(&both, false).unwrap(), "a");
    let only = BTreeMap::from([("Path".to_owned(), "b".to_owned())]);
    assert_eq!(path_of(&only, false), None);
    assert_eq!(path_of(&only, true).unwrap(), "b");
}

#[test]
fn a_program_with_a_directory_runs_as_written() {
    for trusted in [false, true] {
        let found = lookup(trusted, &[])
            .find_on("./gradlew", Path::new("."), &BTreeMap::new(), false)
            .unwrap();
        assert_eq!(found.program, Path::new("./gradlew"));
        assert!(found.environment.is_empty());
    }
}

#[cfg(unix)]
#[test]
fn without_trust_a_tool_is_never_one_the_repository_or_a_relative_entry_holds() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (checkout, machine) = (base.join("checkout"), base.join("machine"));
    checkout_in(&checkout);
    program(&checkout.join("bin"), "node");
    let installed = program(&machine, "node");
    let untrusted = lookup(false, &[&checkout]);
    // The checkout's `bin` first on PATH, by its absolute path: the machine's.
    let both = path(&[&checkout.join("bin"), &machine]);
    assert_eq!(untrusted.find_on("node", &checkout, &both, false).unwrap().program, installed);
    let planted = path(&[&checkout.join("bin")]);
    let error = untrusted.find_on("node", &checkout, &planted, false).err().unwrap();
    assert!(error.to_string().contains("without --trust"), "{error}");
    // Nor where it runs, or the checkout that is in, though the request names no repository.
    fs::create_dir_all(checkout.join("sub")).unwrap();
    assert!(lookup(false, &[]).find_on("node", &checkout.join("sub"), &planted, false).is_err());
    // A relative entry, which would be read from where the tool runs, is never searched.
    let relative = BTreeMap::from([("PATH".to_owned(), "bin".to_owned())]);
    assert!(untrusted.find_on("node", &checkout, &relative, false).is_err());
}

#[cfg(unix)]
#[test]
fn under_trust_a_tool_is_found_in_the_repository_but_never_through_a_relative_entry() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let checkout = base.join("checkout");
    checkout_in(&checkout);
    let own = program(&checkout.join("bin"), "node");
    let trusted = lookup(true, &[&checkout]);
    let found = trusted.find_on("node", &checkout, &path(&[&checkout.join("bin")]), false).unwrap();
    assert_eq!(found.program, own);
    assert!(found.environment.is_empty());
    let relative = BTreeMap::from([("PATH".to_owned(), "bin".to_owned())]);
    let error = trusted.find_on("node", &checkout, &relative, false).err().unwrap();
    assert!(error.to_string().contains("relative directories"), "{error}");
}

#[test]
fn on_windows_without_trust_only_the_exe_runs_never_a_batch_file() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (planted, machine) = (base.join("planted"), base.join("machine"));
    program(&planted, "node.cmd");
    let exe = program(&machine, "node.exe");
    // Where it runs, which is never searched, is elsewhere.
    let work = base.join("work");
    fs::create_dir_all(&work).unwrap();
    let untrusted = lookup(false, &[]);
    let found = untrusted.find_on("node", &work, &path(&[&planted, &machine]), true).unwrap();
    assert_eq!(found.program, exe);
    assert!(untrusted.find_on("node", &work, &path(&[&planted]), true).is_err());
    // Nor one named as any other kind of file, though it is there: only the `.exe`.
    program(&machine, "node.com");
    for named in ["node.cmd", "node.com", "node.bat"] {
        assert!(
            untrusted.find_on(named, &work, &path(&[&planted, &machine]), true).is_err(),
            "{named}"
        );
    }
    assert_eq!(untrusted.find_on("node.exe", &work, &path(&[&machine]), true).unwrap().program, exe);
}

#[test]
fn on_windows_under_trust_a_batch_file_runs_as_the_runner_starts_one() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let npm = program(&base.join("node"), "npm.cmd");
    // Spelled as Windows spells it, with a relative entry first.
    let joined = std::env::join_paths([Path::new("relative"), &base.join("node")]).unwrap();
    let environment = BTreeMap::from([("Path".to_owned(), joined.to_string_lossy().into_owned())]);
    let found = lookup(true, &[]).find_on("npm", &base, &environment, true).unwrap();
    assert_eq!(found.program, npm);
    let kept = base.join("node").to_string_lossy().into_owned();
    assert_eq!(
        found.environment,
        [
            ("NoDefaultCurrentDirectoryInExePath".to_owned(), "1".to_owned()),
            ("PATH".to_owned(), kept),
        ]
    );
}

#[cfg(unix)]
#[test]
fn an_untrusted_extractors_node_never_runs_from_the_checkout() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let checkout = base.join("checkout");
    checkout_in(&checkout);
    // Ran, it would leave a mark.
    let marker = base.join("ran");
    let node = checkout.join("bin").join("node");
    fs::create_dir_all(node.parent().unwrap()).unwrap();
    fs::write(&node, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let request = serde_json::json!({
        "protocolVersion": 0,
        "projection": {"id": "test", "definition": {"id": "test", "extractor": "test"}},
        "repository": {
            "root": checkout,
            "checkout": checkout,
            "revision": {"kind": "working-tree", "ref": "working-tree", "commit": "0".repeat(40), "dirty": false}
        },
        "capabilities": {"trusted": false, "network": false}
    });
    let cx = crate::Context::new("test", request)
        .unwrap()
        .with_environment(path(&[&checkout.join("bin")]));
    let error = cx.tool("node").skip_trust_check().run().err().unwrap();
    assert!(format!("{error:#}").contains("without --trust"), "{error:#}");
    assert!(!marker.exists(), "the checkout's node ran");
}

#[test]
fn on_windows_the_batch_files_path_replaces_every_spelling_the_tool_had() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    program(&base.join("node"), "npm.cmd");
    let joined = std::env::join_paths([Path::new("relative"), &base.join("node")]).unwrap();
    let environment = BTreeMap::from([("Path".to_owned(), joined.to_string_lossy().into_owned())]);
    let found = lookup(true, &[]).find_on("npm", &base, &environment, true).unwrap();
    let merged = crate::process::with_overrides(&environment, found.environment.clone(), true);
    // One spelling, which the child sees: the absolute directory alone.
    let kept = base.join("node").to_string_lossy().into_owned();
    assert_eq!(
        merged,
        BTreeMap::from([
            ("NoDefaultCurrentDirectoryInExePath".to_owned(), "1".to_owned()),
            ("PATH".to_owned(), kept.clone()),
        ])
    );
    assert_eq!(path_of(&merged, true).unwrap(), kept.as_str());
    // Elsewhere `Path` is another variable, which stays.
    let merged = crate::process::with_overrides(&environment, found.environment, false);
    assert_eq!(merged["Path"], joined.to_string_lossy());
}

#[cfg(unix)]
#[test]
fn a_tool_without_a_path_is_found_on_the_runners_and_an_empty_path_searches_nothing() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (checkout, machine) = (base.join("checkout"), base.join("machine"));
    checkout_in(&checkout);
    program(&checkout.join("bin"), "sh");
    let installed = program(&machine, "sh");
    let fallback = std::env::join_paths([checkout.join("bin"), machine.clone()]).unwrap();
    let none = BTreeMap::new();
    // No `PATH` at all: the runner's, by the same rules, so without trust never the checkout's.
    let untrusted = lookup(false, &[&checkout]);
    let found = untrusted.find_with("sh", &checkout, &none, Some(&fallback), false).unwrap();
    assert_eq!(found.program, installed);
    // An empty `PATH` is no reason to look elsewhere, nor is an empty entry the directory it runs in.
    let empty = BTreeMap::from([("PATH".to_owned(), String::new())]);
    program(&checkout, "sh");
    for trusted in [false, true] {
        let error = lookup(trusted, &[&checkout])
            .find_with("sh", &checkout, &empty, Some(&fallback), false)
            .err()
            .unwrap();
        assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
    }
    let separators = BTreeMap::from([("PATH".to_owned(), "::".to_owned())]);
    assert!(
        lookup(true, &[])
            .find_with("sh", &checkout, &separators, Some(&fallback), false)
            .is_err()
    );
}

#[test]
fn on_windows_without_trust_a_named_tool_is_an_exe_in_any_case() {
    assert_eq!(untrusted_name("node", true).as_deref(), Some("node.exe"));
    for named in ["NODE.EXE", "node.Exe"] {
        assert_eq!(untrusted_name(named, true).as_deref(), Some(named));
    }
    for refused in ["NODE.COM", "node.Cmd", "tool.bat"] {
        assert_eq!(untrusted_name(refused, true), None, "{refused}");
    }
    assert_eq!(untrusted_name("node.com", false).as_deref(), Some("node.com"));
}

#[test]
fn on_windows_without_trust_a_name_with_a_drive_or_a_stream_never_runs() {
    let untrusted = lookup(false, &[]);
    for named in ["node.exe::$DATA", "C:node"] {
        let error = untrusted.find_on(named, Path::new("."), &BTreeMap::new(), true).err().unwrap();
        assert_eq!(error.kind(), std::io::ErrorKind::NotFound, "{named}");
    }
    // Under trust, and elsewhere, it is as written.
    assert_eq!(
        lookup(true, &[])
            .find_on("C:node", Path::new("."), &BTreeMap::new(), true)
            .unwrap()
            .program,
        Path::new("C:node")
    );
    assert!(untrusted.find_on("C:node", Path::new("."), &BTreeMap::new(), false).is_err());
}
