//! How the runner finds a program: on Windows, a bare name on PATH with its extension, never in the examined repository,
//! the directory the process runs in or a relative directory, and never by the system's own lookup; a batch file's
//! arguments escaped by Rust for `cmd.exe`, and its own bare commands never found in the directory it runs in.

use super::{Finding, batch_environment_on, is_bare, located_on, own_program, probe_path_on, resolve_bare, search};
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

#[test]
fn the_runners_own_program_is_only_ever_its_exe_on_windows() {
    let scratch = tempfile::tempdir().unwrap();
    let (first, second) = (scratch.path().join("first"), scratch.path().join("second"));
    // A `git.cmd` earlier on PATH never runs in place of the `git.exe` after it.
    file(&first, "git.cmd");
    let installed = file(&second, "git.exe");
    let argv = vec!["git".to_owned(), "status".to_owned()];
    let own = own_program(&argv, true, true);
    assert_eq!(*own, ["git.exe".to_owned(), "status".to_owned()]);
    let environment = BTreeMap::from([("PATH".to_owned(), path(&[&first, &second]).to_string_lossy().into_owned())]);
    let found = resolve_bare(&own, &environment, Finding::Untrusted(&[]), true).unwrap();
    assert_eq!(*found, [installed.to_string_lossy().into_owned(), "status".to_owned()]);
    // Elsewhere, and for a path, it is as given.
    assert_eq!(*own_program(&argv, true, false), *argv);
    assert_eq!(*own_program(&argv, false, true), *argv);
    let named = vec!["C:/Git/bin/git".to_owned()];
    assert_eq!(*own_program(&named, true, true), *named);
}

#[test]
fn a_bare_name_is_one_with_neither_a_directory_nor_an_extension() {
    assert!(is_bare("elixir"));
    assert!(!is_bare("elixir.bat"));
    assert!(!is_bare("tools/extract"));
    // A drive-relative path on Windows names no directory with a slash, but isn't a bare name.
    assert!(!is_bare("C:tool"));
}

#[test]
fn a_file_rust_would_start_another_in_place_of_is_passed_over() {
    let scratch = tempfile::tempdir().unwrap();
    let (first, second) = (scratch.path().join("first"), scratch.path().join("second"));
    // Rust tries `tool.cmd.exe` before `tool.cmd`, so the `tool.cmd` beside it isn't the file that would run.
    file(&first, "tool.cmd");
    file(&first, "tool.cmd.exe");
    let installed = file(&second, "tool.cmd");
    assert_eq!(search("tool", &path(&[&first, &second]), true, None), Some(installed));
}

#[test]
fn a_file_with_a_directory_or_a_dangling_link_of_its_name_plus_exe_beside_it_is_passed_over() {
    let scratch = tempfile::tempdir().unwrap();
    let (first, second, third) = (
        scratch.path().join("first"),
        scratch.path().join("second"),
        scratch.path().join("third"),
    );
    // Rust takes anything at `tool.cmd.exe` for the program, a directory or a link to nothing too, and then fails.
    file(&first, "tool.cmd");
    fs::create_dir_all(first.join("tool.cmd.exe")).unwrap();
    let installed = file(&third, "tool.cmd");
    #[cfg(unix)]
    {
        file(&second, "tool.cmd");
        std::os::unix::fs::symlink(second.join("missing"), second.join("tool.cmd.exe")).unwrap();
    }
    assert_eq!(search("tool", &path(&[&first, &second, &third]), true, None), Some(installed));
}

#[test]
fn an_excluded_directory_that_cant_be_resolved_finds_nothing() {
    let scratch = tempfile::tempdir().unwrap();
    let machine = scratch.path().join("machine");
    file(&machine, "tool.cmd");
    let missing = scratch.path().join("missing");
    let excluded: [&Path; 1] = [&missing];
    assert_eq!(search("tool", &path(&[&machine]), true, Some(&excluded)), None);
}

#[test]
fn on_windows_a_bare_name_is_found_with_its_extensions_in_the_pinned_order() {
    let scratch = tempfile::tempdir().unwrap();
    let (first, second) = (scratch.path().join("first"), scratch.path().join("second"));
    file(&first, "tool.cmd");
    file(&first, "tool.bat");
    file(&first, "tool");
    let exe = file(&second, "tool.exe");
    // In a directory, `.com`, `.exe`, `.bat` and `.cmd`, in that order; never the bare file.
    assert_eq!(search("tool", &path(&[&first]), true, None), Some(first.join("tool.bat")));
    // The first directory that has one wins.
    assert_eq!(search("tool", &path(&[&first, &second]), true, None), Some(first.join("tool.bat")));
    assert_eq!(search("tool", &path(&[&second, &first]), true, None), Some(exe));
    // A name with an extension is found as it is.
    assert_eq!(search("tool.cmd", &path(&[&first]), true, None), Some(first.join("tool.cmd")));
}

#[test]
fn the_inherited_pathext_never_changes_which_file_a_bare_name_finds() {
    let scratch = tempfile::tempdir().unwrap();
    let machine = scratch.path().join("machine");
    let exe = file(&machine, "tool.exe");
    file(&machine, "tool.evil");
    let environment = BTreeMap::from([
        ("PATH".to_owned(), machine.to_string_lossy().into_owned()),
        ("PATHEXT".to_owned(), ".EVIL".to_owned()),
    ]);
    let argv = vec!["tool".to_owned()];
    assert_eq!(
        *resolve_bare(&argv, &environment, Finding::Untrusted(&[]), true).unwrap(),
        [exe.to_string_lossy().into_owned()]
    );
}

#[test]
fn a_program_in_the_repository_or_the_working_directory_is_never_found_and_never_falls_back() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let working = scratch.path().join("working");
    let machine = scratch.path().join("machine");
    // The repository and the directory the process runs in each plant a `tool.cmd` and a `tool.exe`, on PATH before
    // the machine's.
    for directory in [repository.join("bin"), working.clone()] {
        file(&directory, "tool.cmd");
        file(&directory, "tool.exe");
    }
    let installed = file(&machine, "tool.cmd");
    let excluded: [&Path; 2] = [&repository, &working];
    let search_path = path(&[&repository.join("bin"), &working, &machine]);
    assert_eq!(search("tool", &search_path, true, Some(&excluded)), Some(installed.clone()));
    // A relative directory on PATH is one the process would find from wherever it runs: passed over.
    assert_eq!(search("tool", &path(&[Path::new("bin")]), true, Some(&excluded)), None);

    let argv = vec!["tool".to_owned(), "x".to_owned()];
    let environment = |path: &std::ffi::OsString| BTreeMap::from([("Path".to_owned(), path.to_string_lossy().into_owned())]);
    let found = resolve_bare(&argv, &environment(&search_path), Finding::Untrusted(&excluded), true).unwrap();
    assert_eq!(*found, [installed.to_string_lossy().into_owned(), "x".to_owned()]);
    // With only the planted ones, it fails, saying why, rather than leave the name to the system's own lookup.
    let planted_only = path(&[&repository.join("bin"), &working]);
    let error = resolve_bare(&argv, &environment(&planted_only), Finding::Untrusted(&excluded), true).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
    assert!(error.to_string().contains("only inside the examined repository"), "{error}");
    // With none at all, it says that.
    let error = located_on("absent", Some(&search_path), Finding::Untrusted(&excluded), true).unwrap_err();
    assert!(error.to_string().contains("absent isn't on PATH"), "{error}");
    // Without --trust, a name with an extension is found outside them too.
    assert_eq!(
        located_on("tool.cmd", Some(&search_path), Finding::Untrusted(&excluded), true).unwrap(),
        installed.to_string_lossy()
    );
    // Under --trust, where the repository already runs its own code, the repository's own is found, a name with an
    // extension too, by its absolute path.
    let in_repository = |name: &str| repository.join("bin").join(name).to_string_lossy().into_owned();
    assert_eq!(
        *resolve_bare(&argv, &environment(&search_path), Finding::Trusted, true).unwrap(),
        [in_repository("tool.exe"), "x".to_owned()]
    );
    assert_eq!(
        located_on("tool.cmd", Some(&search_path), Finding::Trusted, true).unwrap(),
        in_repository("tool.cmd")
    );
    // A path is as given.
    assert_eq!(
        located_on("bin/tool", Some(&search_path), Finding::Trusted, false).unwrap(),
        "bin/tool"
    );
    // Never in a relative directory, even then; and the failure says it was skipped, whatever the CLI's own directory
    // holds, since a relative directory is read from where the command runs.
    for finding in [Finding::Trusted, Finding::Untrusted(&[])] {
        let error = located_on("tool", Some(&path(&[Path::new("bin")])), finding, true).unwrap_err();
        assert!(error.to_string().contains("outside its relative directories"), "{error}");
    }
}

#[cfg(unix)]
#[test]
fn a_link_outside_the_repository_into_it_is_never_found() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let (file_link, directory_link) = (scratch.path().join("file-link"), scratch.path().join("directory-link"));
    let planted = file(&repository.join("bin"), "tool.cmd");
    fs::create_dir_all(&file_link).unwrap();
    std::os::unix::fs::symlink(&planted, file_link.join("tool.cmd")).unwrap();
    std::os::unix::fs::symlink(repository.join("bin"), &directory_link).unwrap();
    let excluded: [&Path; 1] = [&repository];
    assert_eq!(search("tool", &path(&[&file_link]), true, Some(&excluded)), None);
    assert_eq!(search("tool", &path(&[&directory_link]), true, Some(&excluded)), None);
    // A directory that resolves into the repository is refused even when its file links outside it.
    let outside = file(&scratch.path().join("outside"), "real.cmd");
    std::os::unix::fs::symlink(&outside, repository.join("bin").join("other.cmd")).unwrap();
    assert_eq!(search("other", &path(&[&directory_link]), true, Some(&excluded)), None);
}

#[test]
fn a_batch_file_runs_without_the_working_directory_or_the_repository_in_its_own_search() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let machine = scratch.path().join("machine");
    fs::create_dir_all(repository.join("bin")).unwrap();
    fs::create_dir_all(&machine).unwrap();
    let excluded: [&Path; 1] = [&repository];
    let search_path = path(&[&repository.join("bin"), &machine, Path::new("relative")]);
    let environment = BTreeMap::from([("Path".to_owned(), search_path.to_string_lossy().into_owned())]);
    let expected = vec![
        ("NoDefaultCurrentDirectoryInExePath".to_owned(), "1".to_owned()),
        ("Path".to_owned(), machine.to_string_lossy().into_owned()),
    ];
    // Windows drops trailing dots and spaces from a file name, so `tool.cmd.` is a batch file too; and Rust reads the
    // name's suffix, so a file named only `.cmd` is one, though it has no extension.
    for program in ["npm.cmd", "elixir.BAT", "tool.cmd.", "tool.bat. ", r"C:\bin\.cmd", ".Bat"] {
        assert_eq!(batch_environment_on(program, &environment, &excluded, true), expected, "{program}");
    }
    for program in ["node.exe", "cmd", "tool.cmdx", "tool_cmd"] {
        assert!(batch_environment_on(program, &environment, &excluded, true).is_empty(), "{program}");
    }
    assert!(batch_environment_on("npm.cmd", &environment, &excluded, false).is_empty());
}

/// The environment a test's batch file runs with: `path`, and what `cmd.exe` needs to start.
#[cfg(windows)]
fn batch_environment(path: &std::ffi::OsStr) -> BTreeMap<String, String> {
    let mut environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    if let Ok(value) = std::env::var("SystemRoot") {
        environment.insert("SystemRoot".to_owned(), value);
    }
    environment
}

/// A batch file named `name` in `directory` that prints `said`.
#[cfg(windows)]
fn batch(directory: &Path, name: &str, said: &str) {
    fs::create_dir_all(directory).unwrap();
    fs::write(directory.join(name), format!("@echo off\r\necho {said}\r\n")).unwrap();
}

/// Runs `argv` in `repository` (the examined repository, and the directory it runs in) with `environment`.
#[cfg(windows)]
fn run(repository: &Path, argv: &[&str], environment: &BTreeMap<String, String>) -> anyhow::Result<String> {
    let runner = crate::runtime::Runner::new(repository.to_path_buf(), false);
    let argv: Vec<String> = argv.iter().map(|part| (*part).to_owned()).collect();
    Ok(runner.run_argv(&argv, repository, None, 30_000, environment)?.stdout)
}

/// A copy of this machine's `where.exe`, a real program, as `name` in `directory`.
#[cfg(windows)]
fn executable(directory: &Path, name: &str) {
    let system = std::env::var("SystemRoot").unwrap();
    fs::create_dir_all(directory).unwrap();
    fs::copy(Path::new(&system).join("System32").join("where.exe"), directory.join(name)).unwrap();
}

#[cfg(windows)]
#[test]
fn a_bare_name_runs_the_program_on_path_never_one_the_repository_plants() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let machine = scratch.path().join("machine");
    batch(&repository, "tool.cmd", "PLANTED-IN-WORKING-DIRECTORY");
    executable(&repository, "tool.exe");
    batch(&repository.join("bin"), "tool.cmd", "PLANTED-ON-PATH");
    executable(&repository.join("bin"), "tool.exe");
    batch(&machine, "tool.cmd", "MACHINE");
    let both = path(&[&repository.join("bin"), &machine]);
    assert_eq!(run(&repository, &["tool"], &batch_environment(&both)).unwrap().trim(), "MACHINE");
    // With only the repository's on PATH, the bare name doesn't start at all: not its `.cmd`, not its `.exe`.
    let planted = path(&[&repository.join("bin")]);
    let error = run(&repository, &["tool"], &batch_environment(&planted)).unwrap_err();
    assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
}

#[cfg(windows)]
#[test]
fn a_junction_or_a_case_folded_alias_into_the_repository_is_never_found() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    batch(&repository.join("bin"), "tool.cmd", "PLANTED");
    // A junction outside the repository to its `bin`, which needs no privilege to make.
    let junction = scratch.path().join("junction");
    let made = std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(&junction)
        .arg(repository.join("bin"))
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    let excluded: [&Path; 1] = [&repository];
    assert_eq!(search("tool", &path(&[&junction]), true, Some(&excluded)), None);
    // The repository's `bin` named in other letters, which Windows' file system treats as the same.
    let folded = PathBuf::from(repository.join("bin").to_string_lossy().to_uppercase());
    assert_eq!(search("tool", &path(&[&folded]), true, Some(&excluded)), None);
    assert!(run(&repository, &["tool"], &batch_environment(&path(&[&junction, &folded]))).is_err());
}

#[cfg(windows)]
#[test]
fn a_batch_files_own_bare_commands_never_run_from_the_working_directory() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let machine = scratch.path().join("machine");
    // `outer.cmd`, as an npm shim runs `node`, runs the bare `helper`; the working directory plants one.
    fs::create_dir_all(&machine).unwrap();
    fs::write(machine.join("outer.cmd"), "@echo off\r\nhelper\r\n").unwrap();
    batch(&machine, "helper.cmd", "MACHINE");
    batch(&repository, "helper.cmd", "PLANTED");
    assert_eq!(
        run(&repository, &["outer"], &batch_environment(&path(&[&machine]))).unwrap().trim(),
        "MACHINE"
    );
}

#[cfg(windows)]
#[test]
fn a_hostile_comspec_or_pathext_is_never_used() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let machine = scratch.path().join("machine");
    fs::create_dir_all(&repository).unwrap();
    batch(&machine, "tool.cmd", "MACHINE");
    batch(&repository, "evil.cmd", "EVIL");
    let mut environment = batch_environment(&path(&[&machine]));
    // Rust starts a batch file with the system's `cmd.exe`, never `ComSpec`'s, and the runner never reads `PATHEXT`.
    environment.insert("ComSpec".to_owned(), repository.join("evil.cmd").to_string_lossy().into_owned());
    environment.insert("PATHEXT".to_owned(), ".EVIL".to_owned());
    assert_eq!(run(&repository, &["tool"], &environment).unwrap().trim(), "MACHINE");
}

#[cfg(windows)]
#[test]
fn a_program_directory_with_spaces_and_ampersands_runs_and_one_with_a_percent_is_refused() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    fs::create_dir_all(&repository).unwrap();
    let spaced = scratch.path().join("program files & tools");
    batch(&spaced, "tool.cmd", "SPACED");
    assert_eq!(
        run(&repository, &["tool"], &batch_environment(&path(&[&spaced]))).unwrap().trim(),
        "SPACED"
    );
    // Rust refuses a batch file whose path holds a `%`, which `cmd.exe` would expand: it doesn't start.
    let percent = scratch.path().join("tools %PATH%");
    batch(&percent, "other.cmd", "PERCENT");
    let error = run(&repository, &["other"], &batch_environment(&path(&[&percent]))).unwrap_err();
    assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
}

/// The machine's directory with `show.cmd`, which prints its arguments as `cmd.exe` received them (`echo(%*`, without
/// expanding them again), and the repository it runs in.
#[cfg(windows)]
fn show(scratch: &Path) -> (PathBuf, BTreeMap<String, String>) {
    let repository = scratch.join("repository");
    let machine = scratch.join("machine");
    fs::create_dir_all(&repository).unwrap();
    fs::create_dir_all(&machine).unwrap();
    fs::write(machine.join("show.cmd"), "@echo off\r\necho(%*\r\n").unwrap();
    (repository, batch_environment(&path(&[&machine])))
}

#[cfg(windows)]
#[test]
fn a_batch_files_arguments_reach_it_escaped_by_rust_never_run_or_expanded() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, environment) = show(scratch.path());
    let argument = r#"a"b%PATH%c&echo INJECTED^d"#;
    let printed = run(&repository, &["show", argument], &environment).unwrap();
    let printed = printed.trim();
    // The `&` didn't start a second command, the `%PATH%` wasn't expanded, and the `^` and `"` reached the file.
    assert!(!printed.lines().any(|line| line.trim() == "INJECTED"), "{printed}");
    assert!(printed.contains("%PATH%") && printed.contains("&echo INJECTED^d"), "{printed}");
    // Rust escapes a `"` in a batch file's argument by doubling it.
    assert!(printed.contains(r#"a""b"#), "{printed}");

    // `!`, `|`, `<`, `>` and `)` stay text: nothing is piped or redirected (no file `f` or `h` appears), and a
    // trailing `\` doesn't escape the quote Rust closes the argument with.
    let arguments = ["a!b", "c|sort", "e<f", "g>h", "i)j", r"k\"];
    let printed = run(&repository, &[&["show"], &arguments[..]].concat(), &environment).unwrap();
    for argument in ["a!b", "c|sort", "e<f", "g>h", "i)j", r"k\"] {
        assert!(printed.contains(argument), "{argument} in {printed}");
    }
    assert!(!repository.join("f").exists() && !repository.join("h").exists());
}

#[cfg(windows)]
#[test]
fn a_line_break_in_a_batch_files_argument_is_refused() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, environment) = show(scratch.path());
    for argument in ["a\nb", "a\rb"] {
        let error = run(&repository, &["show", argument], &environment).unwrap_err();
        assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
    }
}

#[cfg(windows)]
#[test]
fn a_batch_files_own_bare_commands_never_run_from_the_repository_on_path() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let machine = scratch.path().join("machine");
    // `outer.cmd` runs the bare `helper`; the repository plants one in a directory on PATH, before the machine's.
    fs::create_dir_all(&machine).unwrap();
    fs::write(machine.join("outer.cmd"), "@echo off\r\nhelper\r\n").unwrap();
    batch(&machine, "helper.cmd", "MACHINE");
    batch(&repository.join("bin"), "helper.cmd", "PLANTED");
    let search_path = path(&[&repository.join("bin"), &machine]);
    assert_eq!(
        run(&repository, &["outer"], &batch_environment(&search_path)).unwrap().trim(),
        "MACHINE"
    );
}

#[cfg(windows)]
#[test]
fn the_runners_git_is_never_one_a_relative_path_entry_finds_in_its_own_directory() {
    // A relative directory on PATH, as the CLI's own directory (where this test runs) finds it, holding a `git.exe`.
    let planted = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
    executable(planted.path(), "git.exe");
    let relative = planted.path().file_name().unwrap().to_owned();
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    fs::create_dir_all(&repository).unwrap();
    let error = run(&repository, &["git", "--version"], &batch_environment(&relative)).unwrap_err();
    assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
}

#[cfg(windows)]
#[test]
fn a_bare_name_is_never_found_in_the_workspace_of_the_revision_it_runs_on() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, workspace, machine) = (
        scratch.path().join("repository"),
        scratch.path().join("workspace"),
        scratch.path().join("machine"),
    );
    fs::create_dir_all(&repository).unwrap();
    fs::create_dir_all(workspace.join("app")).unwrap();
    // The revision's workspace, not the checkout, plants `tool` in a directory on PATH, before the machine's.
    batch(&workspace.join("bin"), "tool.cmd", "PLANTED");
    batch(&machine, "tool.cmd", "MACHINE");
    let environment = batch_environment(&path(&[&workspace.join("bin"), &machine]));
    let runner = crate::runtime::Runner::new(repository, false);
    let log = scratch.path().join("log.txt");
    let argv = vec!["tool".to_owned()];
    let status = runner
        .run_logged(
            &argv,
            &workspace.join("app"),
            &workspace,
            &environment,
            std::time::Duration::from_secs(30),
            &log,
            1024 * 1024,
        )
        .unwrap();
    assert!(status.success());
    assert_eq!(fs::read_to_string(&log).unwrap().trim(), "MACHINE");
}

#[cfg(unix)]
#[test]
fn a_trusted_launch_never_runs_a_program_an_empty_path_entry_finds_where_it_runs() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = tempfile::tempdir().unwrap();
    let (repository, machine) = (scratch.path().join("repository"), scratch.path().join("machine"));
    let ran = scratch.path().join("ran.txt");
    for (directory, said) in [(&repository, "PLANTED"), (&machine, "MACHINE")] {
        fs::create_dir_all(directory).unwrap();
        let tool = directory.join("tool");
        fs::write(
            &tool,
            format!("#!/bin/sh\n[ {said} = PLANTED ] && echo ran > '{}'\necho {said}\n", ran.display()),
        )
        .unwrap();
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    }
    // A leading, doubled and trailing `:` each name the directory the process runs in, the repository, which holds a
    // `tool`; under --trust it is still never found there.
    let path = format!(":{}::", machine.display());
    let runner = crate::runtime::Runner::new(repository.clone(), true);
    let environment = BTreeMap::from([("PATH".to_owned(), path.clone())]);
    let output = runner
        .run_argv(&["tool".to_owned()], &repository, None, 30_000, &environment)
        .unwrap();
    assert_eq!(output.stdout.trim(), "MACHINE");
    let environment = BTreeMap::from([("PATH".to_owned(), "::".to_owned())]);
    assert!(
        runner
            .run_argv(&["tool".to_owned()], &repository, None, 30_000, &environment)
            .is_err()
    );
    assert!(!ran.exists(), "the planted tool ran");
}

#[cfg(unix)]
#[test]
fn a_file_only_another_user_may_run_is_passed_over() {
    use std::os::unix::fs::PermissionsExt;
    // Root may run any file with an execute bit, as the system's lookup knows.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let scratch = tempfile::tempdir().unwrap();
    let (first, second) = (scratch.path().join("first"), scratch.path().join("second"));
    let others = file(&first, "tool");
    fs::set_permissions(&others, fs::Permissions::from_mode(0o601)).unwrap();
    let runnable = file(&second, "tool");
    fs::set_permissions(&runnable, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(search("tool", &path(&[&first, &second]), false, Some(&[])), Some(runnable));
}

#[test]
fn a_bare_name_is_as_rusts_own_lookup_reads_it_so_any_dot_gives_it_an_extension() {
    for name in [".cmd", ".Bat", "python3.12", "tool.cmd"] {
        assert!(!is_bare(name), "{name}");
    }
    // `python3.12` on Windows is found as written, never with `.exe` appended, as Rust's `Command` finds it.
    let scratch = tempfile::tempdir().unwrap();
    let exe = scratch.path().join("exe");
    file(&exe, "python3.12.exe");
    assert!(located_on("python3.12", Some(&path(&[&exe])), Finding::Untrusted(&[]), true).is_err());
    let named = file(&scratch.path().join("named"), "python3.12");
    let found = located_on(
        "python3.12",
        Some(&path(&[&scratch.path().join("named")])),
        Finding::Untrusted(&[]),
        true,
    );
    assert_eq!(found.unwrap(), named.to_string_lossy());
}

#[test]
fn the_path_searched_and_kept_is_the_one_the_child_sees() {
    let scratch = tempfile::tempdir().unwrap();
    let (first, last) = (scratch.path().join("first"), scratch.path().join("last"));
    fs::create_dir_all(&first).unwrap();
    fs::create_dir_all(&last).unwrap();
    let installed = fs::canonicalize(&last).unwrap().join("tool.exe");
    fs::write(&installed, "").unwrap();
    fs::write(fs::canonicalize(&first).unwrap().join("tool.exe"), "").unwrap();
    let environment = BTreeMap::from([
        ("PATH".to_owned(), path(&[&first]).to_string_lossy().into_owned()),
        ("Path".to_owned(), path(&[&last]).to_string_lossy().into_owned()),
    ]);
    // On Windows the child sees the last spelling, which replaces an earlier one; both are searched and kept by it.
    let argv = vec!["tool".to_owned()];
    let found = resolve_bare(&argv, &environment, Finding::Trusted, true).unwrap();
    assert_eq!(
        fs::canonicalize(Path::new(&found[0]).parent().unwrap()).unwrap(),
        fs::canonicalize(&last).unwrap()
    );
    assert_eq!(
        probe_path_on(&environment, &[], true),
        [("Path".to_owned(), last.to_string_lossy().into_owned())]
    );
    // Elsewhere `Path` is another variable: only `PATH` counts.
    assert_eq!(
        probe_path_on(&environment, &[], false),
        [("PATH".to_owned(), first.to_string_lossy().into_owned())]
    );
    let only = BTreeMap::from([("Path".to_owned(), path(&[&last]).to_string_lossy().into_owned())]);
    assert_eq!(probe_path_on(&only, &[], false), [("PATH".to_owned(), String::new())]);
}

#[test]
fn a_program_only_in_the_repository_with_relative_directories_skipped_says_both() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = fs::canonicalize(scratch.path()).unwrap().join("repository");
    file(&repository.join("bin"), "tool.exe");
    let searched = path(&[&repository.join("bin"), Path::new("relative")]);
    let error = located_on("tool", Some(&searched), Finding::Untrusted(&[&repository]), true).unwrap_err();
    let said = error.to_string();
    assert!(said.contains("only inside the examined repository"), "{said}");
    assert!(said.contains("relative directories were skipped"), "{said}");
}
