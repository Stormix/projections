use super::case_collisions;

#[test]
fn case_collisions_pair_files_and_files_with_directories() {
    assert_eq!(
        case_collisions(&["README.md", "Readme.md", "src/lib.rs"]),
        [("Readme.md", "README.md")]
    );
    // A file and a directory another path is inside are one name too.
    assert_eq!(case_collisions(&["A", "a/child.txt"]), [("a/child.txt", "A")]);
    assert_eq!(case_collisions(&["Guide/one.txt", "guide/two.txt"]), Vec::<(&str, &str)>::new());
    assert_eq!(case_collisions(&["one", "two/three"]), Vec::<(&str, &str)>::new());
}

/// More bytes of paths than a command line holds on any platform (Linux's usual 2 MiB included), each as long as a deep
/// monorepo path, none of them in the repository.
fn long_paths() -> Vec<String> {
    let directory = "packages/a-deeply-nested-workspace/src/with/many/levels/of/directories/".repeat(2);
    (0..16_000).map(|index| format!("{directory}missing-file-{index:05}.ts")).collect()
}

#[test]
fn a_scope_of_more_paths_than_a_command_line_holds_is_listed_and_copied() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let runner = crate::runtime::Runner::new(root.clone(), false);
    let git = |args: &[&str]| runner.git(&root, args, None, 1024 * 1024).unwrap();
    git(&["init", "--quiet", "--template="]);
    std::fs::create_dir_all(root.join("data")).unwrap();
    std::fs::write(root.join("data/a.txt"), "a").unwrap();
    std::fs::write(root.join("outside.txt"), "o").unwrap();
    git(&["add", "-A"]);
    git(&[
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "-m",
        "Start",
    ]);
    let commit = String::from_utf8(git(&["rev-parse", "HEAD"])).unwrap().trim().to_owned();
    // `data` and a file inside it, at either end, are listed by different runs: the file is listed once all the same.
    let paths: Vec<String> = std::iter::once("data".to_owned())
        .chain(long_paths())
        .chain(std::iter::once("data/a.txt".to_owned()))
        .collect();
    assert!(paths.iter().map(String::len).sum::<usize>() > 2 * 1024 * 1024);
    for reference in [commit.as_str(), "working-tree"] {
        let copy = runner.materialize_paths(reference, Some(&paths)).unwrap();
        assert_eq!(copy.files, ["data/a.txt"], "{reference}");
        assert_eq!(std::fs::read_to_string(copy.root().join("data/a.txt")).unwrap(), "a");
        let located = runner.capture_paths(reference, Some(&paths)).unwrap();
        assert_eq!(located.files, ["data/a.txt"], "{reference}");
    }
}

#[test]
fn a_same_size_edit_in_the_second_the_index_was_written_changes_the_working_tree() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let runner = crate::runtime::Runner::new(root.clone(), false);
    let git = |args: &[&str]| runner.git(&root, args, None, 1024 * 1024).unwrap();
    // One time for the file, the index and the edit, as when they share a second; it's past, so the copy is made later.
    let second = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
    let stamp = |path: &str| {
        let file = std::fs::File::options().write(true).open(root.join(path)).unwrap();
        file.set_modified(second).unwrap();
    };
    git(&["init", "--quiet", "--template="]);
    git(&["config", "core.trustctime", "false"]);
    std::fs::write(root.join("requirements.txt"), "requests==2.31.0\n").unwrap();
    stamp("requirements.txt");
    git(&["add", "-A"]);
    let staged = String::from_utf8(git(&["write-tree"])).unwrap().trim().to_owned();
    stamp(".git/index");
    assert_eq!(runner.working_tree().unwrap(), staged);
    std::fs::write(root.join("requirements.txt"), "requests==2.32.0\n").unwrap();
    stamp("requirements.txt");
    assert_ne!(runner.working_tree().unwrap(), staged);
}

#[test]
fn a_revision_with_too_many_files_names_the_file_limit_not_the_byte_setting() {
    use super::too_large::{COPY_LIMIT_VARIABLE, TooLarge};
    let files = TooLarge::Files.to_string();
    assert!(files.contains("exceeds 50000 files"), "{files}");
    assert!(files.contains("no setting raises that limit"), "{files}");
    assert!(files.contains("execution.scope"), "{files}");
    assert!(!files.contains(COPY_LIMIT_VARIABLE), "{files}");
    let bytes = TooLarge::Bytes("256 MiB".into()).to_string();
    assert!(bytes.contains("exceeds 256 MiB"), "{bytes}");
    assert!(bytes.contains(&format!("raise {COPY_LIMIT_VARIABLE}")), "{bytes}");
}

#[test]
fn a_scoped_copy_s_note_names_its_first_paths_and_counts_the_rest() {
    use super::too_large::copied_paths;
    let few: Vec<String> = ["a", "b"].map(str::to_owned).into();
    assert_eq!(copied_paths(&few), "a, b");
    let many: Vec<String> = (0..25).map(|index| format!("f{index}")).collect();
    let note = copied_paths(&many);
    assert!(note.starts_with("f0, f1, "), "{note}");
    assert!(note.ends_with("f19 and 5 more"), "{note}");
}
