use std::fs;

use anyhow::Result;
use serde_json::json;

use super::{copy, declared, declared_on, left_out_reads_absent};

fn paths(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| (*name).to_owned()).collect()
}

fn never_cancelled() -> Result<()> {
    Ok(())
}

#[test]
fn a_definition_declares_the_copy_for_the_operating_systems_it_names() {
    let here = std::env::consts::OS;
    assert!(declared(&json!({"extractor": {"command": ["x"], "linkFree": [here]}})));
    assert!(!declared(&json!({"extractor": {"command": ["x"], "linkFree": []}})));
    assert!(!declared(&json!({"extractor": {"command": ["x"]}})));
    // jpa-schema's Java program reads from a copy on macOS and Windows, where the machine's Java may be 17 to 21.
    assert_eq!(declared(&json!({"extractor": "jpa-schema"})), here != "linux");
    // A snapshot it reads in Rust, with no copy.
    assert!(!declared(
        &json!({"extractor": "jpa-schema", "inputs": {"snapshot": "schema.json"}})
    ));
    assert!(!declared(&json!({"extractor": "cargo-dependencies"})));
    let elsewhere: Vec<_> = ["linux", "macos", "windows"].into_iter().filter(|system| *system != here).collect();
    assert!(!declared(&json!({"extractor": {"command": ["x"], "linkFree": elsewhere}})));
}

#[test]
fn a_built_in_declares_the_copy_for_the_operating_systems_the_catalog_names() {
    fn catalog(id: &str, _inputs: &serde_json::Value) -> &'static [&'static str] {
        if id == "reads-through-a-copy" { &["macos", "windows"] } else { &[] }
    }
    let builtin = json!({"extractor": "reads-through-a-copy"});
    assert!(declared_on(&builtin, "macos", catalog));
    assert!(declared_on(&builtin, "windows", catalog));
    assert!(!declared_on(&builtin, "linux", catalog));
    assert!(!declared_on(&json!({"extractor": "another"}), "macos", catalog));
}

#[test]
fn a_copy_over_its_limits_says_to_narrow_the_scope() {
    let root = tempfile::tempdir().unwrap();
    let many: Vec<String> = (0..=super::MAX_FILES).map(|index| format!("src/{index}.php")).collect();
    for builtin in [true, false] {
        let error = copy(root.path(), many.clone(), builtin, &never_cancelled)
            .err()
            .unwrap()
            .to_string();
        assert!(error.contains("50000 files: narrow it with execution.scope"), "{error}");
        assert_eq!(error.contains("Java SDK"), !builtin, "{error}");
    }
    // The bytes past the copy limit fail with the same words, the limit named as the copy limit names it.
    assert_eq!(
        super::too_large("256 MiB", true),
        "A copy with no links in it, which this built-in reads the revision's files from on this operating system, holds at most 256 MiB: narrow it with execution.scope"
    );
}

#[test]
fn the_copy_holds_the_listed_regular_files_and_nothing_else() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("src/main")).unwrap();
    fs::write(root.path().join("src/main/A.java"), "class A {}").unwrap();
    fs::write(root.path().join("src/main/B.java"), "class B {}").unwrap();
    fs::write(root.path().join("build.gradle"), "plugins {}").unwrap();
    fs::write(root.path().join("unlisted.txt"), "not listed").unwrap();
    let copied = copy(
        root.path(),
        paths(&["src/main/B.java", "build.gradle", "src/main/A.java", "src/main/Missing.java"]),
        false,
        &never_cancelled,
    )
    .unwrap();
    assert_eq!(fs::read_to_string(copied.root().join("src/main/A.java")).unwrap(), "class A {}");
    assert_eq!(fs::read_to_string(copied.root().join("src/main/B.java")).unwrap(), "class B {}");
    assert_eq!(fs::read_to_string(copied.root().join("build.gradle")).unwrap(), "plugins {}");
    assert!(!copied.root().join("unlisted.txt").exists());
    assert!(!copied.root().join("src/main/Missing.java").exists());
    assert!(copied.omitted.is_empty());
    assert_eq!(copied.limitation(), None, "a copy that left nothing out adds no limitation");
    let kept = copied.root().to_path_buf();
    drop(copied);
    assert!(!kept.exists(), "the copy is removed when dropped");
}

#[test]
fn a_cancelled_run_stops_copying() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("a.txt"), "a").unwrap();
    let cancelled = || anyhow::bail!("Cancelled");
    assert!(copy(root.path(), paths(&["a.txt"]), false, &cancelled).is_err());
}

#[cfg(unix)]
#[test]
fn links_and_special_files_are_left_out_and_named() {
    use std::os::unix::fs::symlink;

    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.txt"), "secret").unwrap();
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("src")).unwrap();
    fs::write(root.path().join("src/kept.txt"), "kept").unwrap();
    symlink(outside.path().join("secret.txt"), root.path().join("src/linked.txt")).unwrap();
    symlink(outside.path(), root.path().join("linked")).unwrap();
    // A link to a file inside is left out too: Git records the link, not the file it names.
    symlink(root.path().join("src/kept.txt"), root.path().join("inner.txt")).unwrap();
    let fifo = std::ffi::CString::new(root.path().join("src/pipe").as_os_str().as_encoded_bytes()).unwrap();
    // SAFETY: the path is NUL-terminated and outlives the call.
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    let copied = copy(
        root.path(),
        paths(&[
            "inner.txt",
            "linked/secret.txt",
            "linked/other.txt",
            "src/kept.txt",
            "src/linked.txt",
            "src/pipe",
        ]),
        false,
        &never_cancelled,
    )
    .unwrap();
    assert_eq!(fs::read_to_string(copied.root().join("src/kept.txt")).unwrap(), "kept");
    for absent in ["inner.txt", "linked", "src/linked.txt", "src/pipe"] {
        assert!(fs::symlink_metadata(copied.root().join(absent)).is_err(), "{absent} was copied");
    }
    assert_eq!(
        copied.omitted,
        ["inner.txt", "linked/other.txt", "linked/secret.txt", "src/linked.txt", "src/pipe"]
    );
    assert!(
        copied.limitation().is_some_and(|limitation| limitation
            .ends_with("left out these links or special files: inner.txt, linked/other.txt, linked/secret.txt, src/linked.txt, src/pipe."))
    );
}

#[cfg(windows)]
#[test]
fn junctions_are_left_out_and_named() {
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.txt"), "secret").unwrap();
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("kept.txt"), "kept").unwrap();
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(root.path().join("linked"))
        .arg(outside.path())
        .status()
        .unwrap();
    assert!(status.success());
    let copied = copy(root.path(), paths(&["kept.txt", "linked/secret.txt"]), false, &never_cancelled).unwrap();
    assert_eq!(fs::read_to_string(copied.root().join("kept.txt")).unwrap(), "kept");
    assert!(!copied.root().join("linked").exists());
    assert_eq!(copied.omitted, ["linked/secret.txt"]);
}

#[test]
fn a_path_whose_name_an_earlier_one_holds_fails_the_copy_rather_than_reading_as_the_other() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("A.txt"), "upper").unwrap();
    let copied = copy(root.path(), paths(&["A.txt", "a.txt"]), false, &never_cancelled);
    if root.path().join("a.txt").exists() {
        // This file system ignores case: the copy can't hold both names, and a.txt read there would be A.txt.
        let error = format!("{:#}", copied.err().expect("the copy fails"));
        assert!(
            error.contains("can't hold a.txt: another of the revision's paths has the same name"),
            "{error}"
        );
    } else {
        assert_eq!(fs::read_to_string(copied.unwrap().root().join("A.txt")).unwrap(), "upper");
    }
}

#[test]
fn a_path_left_out_must_not_name_a_file_copied_for_another() {
    let copied = tempfile::tempdir().unwrap();
    fs::write(copied.path().join("A.txt"), "upper").unwrap();
    let left_out = paths(&["a.txt", "missing.txt"]);
    let checked = left_out_reads_absent(copied.path(), left_out.iter());
    if copied.path().join("a.txt").exists() {
        // This file system ignores case: a.txt, left out, would read as A.txt.
        let error = format!("{:#}", checked.expect_err("the check fails"));
        assert!(error.contains("can't hold a.txt"), "{error}");
    } else {
        checked.unwrap();
    }
}

#[cfg(unix)]
#[test]
fn the_copy_is_inside_a_directory_only_its_owner_can_enter() {
    use std::os::unix::fs::PermissionsExt;

    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("a.txt"), "a").unwrap();
    let copied = copy(root.path(), paths(&["a.txt"]), false, &never_cancelled).unwrap();
    let enclosing = copied.root().parent().unwrap();
    assert_eq!(fs::metadata(enclosing).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(fs::read_to_string(copied.root().join("a.txt")).unwrap(), "a");
}

#[cfg(unix)]
#[test]
fn a_failure_that_is_no_link_fails_the_copy_rather_than_leaving_the_file_out() {
    use std::os::unix::fs::PermissionsExt;

    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("locked")).unwrap();
    fs::write(root.path().join("locked/a.txt"), "a").unwrap();
    fs::set_permissions(root.path().join("locked"), fs::Permissions::from_mode(0o000)).unwrap();
    let copied = copy(root.path(), paths(&["locked/a.txt"]), false, &never_cancelled);
    fs::set_permissions(root.path().join("locked"), fs::Permissions::from_mode(0o700)).unwrap();
    // Root reads through any permission, so there is nothing to refuse.
    // SAFETY: geteuid has no preconditions.
    if unsafe { libc::geteuid() } != 0 {
        let error = format!("{:#}", copied.err().expect("the copy fails"));
        assert!(error.contains("Cannot copy locked/a.txt"), "{error}");
    }
}
