//! A process's memory ceiling: one that holds more is stopped and fails, saying so, and one within it runs as it
//! would without one. The child is this test binary again, running [`allocates`].

use super::{Bounds, Runner};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

/// What tells [`allocates`] to allocate rather than return at once.
const ALLOCATE: &str = "PROJECTIONS_TEST_ALLOCATE";
const MIB: u64 = 1024 * 1024;

/// The child: with [`ALLOCATE`] set, it fills memory a chunk at a time, as a runaway hook would, then waits; without,
/// it holds little and exits after a few of the watch's samples.
#[test]
#[ignore = "the child the memory ceiling tests start"]
fn allocates() {
    if std::env::var_os(ALLOCATE).is_none() {
        // Alive for several of the watch's samples, so the test within its ceiling is measured too.
        std::thread::sleep(Duration::from_millis(200));
        return;
    }
    let mut held: Vec<Vec<u8>> = Vec::new();
    for _ in 0..256 {
        held.push(vec![1u8; 16 * MIB as usize]);
        std::thread::sleep(Duration::from_millis(2));
    }
    std::thread::sleep(Duration::from_secs(60));
    assert!(!held.is_empty());
}

/// Runs [`allocates`] as a child under a memory ceiling of `ceiling` bytes, with `environment`.
fn run(ceiling: u64, environment: &[(&str, &str)]) -> anyhow::Result<()> {
    let directory = tempfile::tempdir().unwrap();
    let runner = Runner::new(directory.path().into(), false);
    let program = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let argv: Vec<String> = [
        program.as_str(),
        "runtime::process::tests::allocates",
        "--exact",
        "--ignored",
        "--test-threads=1",
    ]
    .map(str::to_owned)
    .to_vec();
    let environment: BTreeMap<String, String> = environment
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect();
    let bounds = Bounds {
        stdout: MIB as usize,
        drain: MIB as usize,
        log: None,
        memory: Some((ceiling, "as the test sets")),
        running: None,
        result: None,
        workspace: None,
        own: false,
    };
    runner
        .run_within(&argv, directory.path(), None, 120_000, &environment, &bounds)
        .map(|_| ())
}

#[test]
fn a_process_past_its_memory_ceiling_is_stopped_and_says_so() {
    let start = Instant::now();
    let error = run(256 * MIB, &[(ALLOCATE, "1")]).unwrap_err();
    let message = format!("{error:#}");
    assert!(
        message.contains("held more than 256 MiB of memory and was stopped (as the test sets)"),
        "{message}"
    );
    // Stopped as it crossed the ceiling, not when it finished or timed out.
    assert!(start.elapsed() < Duration::from_secs(30), "{:?}", start.elapsed());
}

#[test]
fn a_process_within_its_memory_ceiling_runs_as_it_would() {
    run(256 * MIB, &[]).unwrap();
}

/// A prepare step's relative program (`.venv/bin/python`) is found from the step's directory, not this process's.
#[test]
fn a_step_s_relative_program_is_found_from_its_directory() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::create_dir(directory.path().join("bin")).unwrap();
    let name = format!("bin/child{}", std::env::consts::EXE_SUFFIX);
    let own = std::env::current_exe().unwrap();
    if std::fs::hard_link(&own, directory.path().join(&name)).is_err() {
        std::fs::copy(&own, directory.path().join(&name)).unwrap();
    }
    let runner = Runner::new(directory.path().into(), false);
    let argv: Vec<String> = [name.as_str(), "runtime::process::tests::allocates", "--exact", "--ignored"]
        .map(str::to_owned)
        .to_vec();
    let environment: BTreeMap<String, String> = ["SystemRoot", "PATH"]
        .into_iter()
        .filter_map(|key| Some((key.to_owned(), std::env::var(key).ok()?)))
        .collect();
    let log = directory.path().join("log");
    let status = runner
        .run_logged(
            &argv,
            directory.path(),
            directory.path(),
            &environment,
            Duration::from_secs(120),
            &log,
            MIB,
        )
        .unwrap();
    assert!(status.success(), "{}", std::fs::read_to_string(&log).unwrap());
}

#[test]
fn paths_are_split_into_command_lines_within_the_budget_in_order() {
    use super::paths::path_chunks;
    use crate::runtime::constants::PATH_ARGUMENT_OVERHEAD;
    // No paths is one run with none, which Git reads as every path.
    assert_eq!(path_chunks(&[], 100), [&[] as &[&str]]);
    let budget = 2 * (4 + PATH_ARGUMENT_OVERHEAD);
    let paths = ["aaaa", "bbbb", "cccc", "dddd", "eeee"];
    assert_eq!(path_chunks(&paths, budget), [&paths[..2], &paths[2..4], &paths[4..]]);
    // A path longer than the budget runs alone.
    let long = "x".repeat(budget);
    let paths = ["a", long.as_str(), "b"];
    assert_eq!(path_chunks(&paths, budget), [&paths[..1], &paths[1..2], &paths[2..]]);
}

#[test]
fn a_failure_names_a_bare_program_as_written_not_as_the_file_found_for_it() {
    let (repository, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(machine.path().join("tool"), "#!/bin/sh\nexit 1\n").unwrap();
        std::fs::set_permissions(machine.path().join("tool"), std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(windows)]
    std::fs::write(machine.path().join("tool.cmd"), "@exit /b 1\r\n").unwrap();
    let mut environment = BTreeMap::from([("PATH".to_owned(), machine.path().to_string_lossy().into_owned())]);
    if let Ok(root) = std::env::var("SystemRoot") {
        environment.insert("SystemRoot".to_owned(), root);
    }
    let runner = Runner::new(repository.path().to_path_buf(), false);
    let error = runner
        .run_argv(&["tool".to_owned()], repository.path(), None, 30_000, &environment)
        .unwrap_err();
    let message = format!("{error:#}");
    assert!(message.starts_with("tool exited with "), "{message}");
}
