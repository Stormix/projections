//! The `projections` Python module (`packages/cli/python/projections`), the Python extractor SDK, published as
//! `githubnext-projections`, which lets a Python extractor read its request and write its extraction without handling
//! the protocol's JSON. A copy is embedded in this executable and unpacked into the per-user cache on first use, as a
//! fallback: the runner prepends the directory to a custom extractor's `PYTHONPATH`, and its `sitecustomize.py`
//! (`packages/cli/python/runner`) serves the bundled copy only when nothing installed provides `projections`, so an
//! extractor needs nothing installed. The SDK the extractor's environment installed, the version it pins, always comes
//! first; the bundled one says on stderr that it ran ([`FALLBACK`]), and the runner records that among the extraction's
//! limitations ([`fallback_warning`]). It also finds the Python 3 that a command's bare `python3` or `python` runs on
//! this machine ([`launch`]), whatever the platform calls it.

use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap},
    ffi::{OsStr, OsString},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};

/// The variable that names the module's directory to Python.
pub const VARIABLE: &str = "PYTHONPATH";

/// Where the module's directory is mounted in a container.
pub const CONTAINER_DIRECTORY: &str = "/projections/python";

/// What the runner's `sitecustomize.py` writes to stderr, as a line of its own, as an extractor that imported the
/// bundled module exits.
pub const FALLBACK: &str = "warning: No githubnext-projections is installed for this extractor, so it ran with the copy \
                            bundled with the Projections CLI. Install the SDK in its project to pin the version it runs with.";

/// The warning an extractor's run records when its `stderr` (the end the runner keeps) says it imported the bundled
/// module, whether it wrote its extraction with `result()` or by itself.
pub fn fallback_warning(stderr: &str) -> Option<projections_extractor_sdk::Diagnostic> {
    stderr
        .lines()
        .any(|line| line.trim_end() == FALLBACK)
        .then(|| projections_extractor_sdk::Diagnostic::new(&FALLBACK["warning: ".len()..]))
}

const FILES: &[crate::cache::Entry] = &[
    ("sitecustomize.py", include_bytes!("../python/runner/sitecustomize.py")),
    (
        "bundled/projections/__init__.py",
        include_bytes!("../python/projections/__init__.py"),
    ),
    (
        "bundled/projections/_canonical.py",
        include_bytes!("../python/projections/_canonical.py"),
    ),
    (
        "bundled/projections/_contract.py",
        include_bytes!("../python/projections/_contract.py"),
    ),
    (
        "bundled/projections/_extraction.py",
        include_bytes!("../python/projections/_extraction.py"),
    ),
    (
        "bundled/projections/_failed_tools.py",
        include_bytes!("../python/projections/_failed_tools.py"),
    ),
    (
        "bundled/projections/_exact_numbers.py",
        include_bytes!("../python/projections/_exact_numbers.py"),
    ),
    ("bundled/projections/_files.py", include_bytes!("../python/projections/_files.py")),
    (
        "bundled/projections/_messages.py",
        include_bytes!("../python/projections/_messages.py"),
    ),
    (
        "bundled/projections/_own_words.py",
        include_bytes!("../python/projections/_own_words.py"),
    ),
    (
        "bundled/projections/_publish.py",
        include_bytes!("../python/projections/_publish.py"),
    ),
    ("bundled/projections/_report.py", include_bytes!("../python/projections/_report.py")),
    (
        "bundled/projections/_written_form.py",
        include_bytes!("../python/projections/_written_form.py"),
    ),
    (
        "bundled/projections/_scope_glob.py",
        include_bytes!("../python/projections/_scope_glob.py"),
    ),
    (
        "bundled/projections/_streams.py",
        include_bytes!("../python/projections/_streams.py"),
    ),
    (
        "bundled/projections/_subject.py",
        include_bytes!("../python/projections/_subject.py"),
    ),
    ("bundled/projections/_tokens.py", include_bytes!("../python/projections/_tokens.py")),
    ("bundled/projections/_tools.py", include_bytes!("../python/projections/_tools.py")),
    ("bundled/projections/schema.py", include_bytes!("../python/projections/schema.py")),
    (
        "bundled/projections/_token_weights.py",
        include_bytes!("../python/projections/_token_weights.py"),
    ),
    (
        "bundled/projections/_generations.py",
        include_bytes!("../python/projections/_generations.py"),
    ),
    (
        "bundled/projections/_pipeline.py",
        include_bytes!("../python/projections/_pipeline.py"),
    ),
    ("bundled/projections/testing.py", include_bytes!("../python/projections/testing.py")),
    ("bundled/projections/_paths.py", include_bytes!("../python/projections/_paths.py")),
    (
        "bundled/projections/_objects.py",
        include_bytes!("../python/projections/_objects.py"),
    ),
];

/// The directory holding the `projections` module, unpacked and verified under the cache base `base`.
pub fn directory_in(base: &Path) -> Result<PathBuf> {
    crate::cache::unpack(base, env!("CARGO_PKG_VERSION"), FILES)
}

/// The variable that keeps Python from writing bytecode next to the modules it imports.
const NO_BYTECODE: &str = "PYTHONDONTWRITEBYTECODE";

/// `environment`'s `PYTHONPATH` with `directory` first, before any `PYTHONPATH` it already has (one that
/// `execution.environment` passes through), joined with `separator`. Python is also kept from writing bytecode, unless
/// the environment says otherwise: importing the module would add a `__pycache__` to its verified cache directory,
/// which the next extraction then finds altered and replaces, moving the module away from under one running then.
pub fn prepend(environment: &mut BTreeMap<String, String>, directory: &str, separator: char) {
    environment.entry(NO_BYTECODE.into()).or_insert_with(|| "1".into());
    let value = match environment.get(VARIABLE).filter(|value| !value.is_empty()) {
        Some(existing) => format!("{directory}{separator}{existing}"),
        None => directory.to_owned(),
    };
    environment.insert(VARIABLE.into(), value);
}

/// The separator of this platform's search paths.
pub const SEPARATOR: char = if cfg!(windows) { ';' } else { ':' };

/// Whether `program` is a bare Python launcher name that the runner resolves
/// to this machine's Python 3 ([`launch`]).
pub fn launches_python(program: &str) -> bool {
    matches!(program, "python3" | "python")
}

/// `argv` as it runs on this machine: a bare `python3` or `python` (see
/// [`launches_python`]) becomes the first Python 3 on the search path of
/// `environment`, trying the name as written, then the other name, then the
/// `py -3` launcher. The same definition then runs on macOS and Linux, where
/// Python 3 is usually `python3`, and on Windows, where it is usually `python`
/// or `py`. Any other argv is returned as it is.
pub fn launch<'a>(argv: &'a [String], environment: &BTreeMap<String, String>) -> Result<Cow<'a, [String]>> {
    let Some(program) = argv.first().filter(|program| launches_python(program)) else {
        return Ok(Cow::Borrowed(argv));
    };
    let path = environment.get("PATH").map(OsString::from).unwrap_or_default();
    let prefix = interpreter(program, &path, environment).with_context(|| {
        format!(
            "{program} needs Python 3, but none of python3, python or py -3 on PATH runs it; install Python 3 or name the interpreter by its path"
        )
    })?;
    Ok(Cow::Owned(prefix.into_iter().chain(argv[1..].iter().cloned()).collect()))
}

/// The Python 3 a bare `program` (see [`launches_python`]) runs as with this
/// process's own `PATH`, for reports such as `projections doctor`: the
/// interpreter or launcher's path, and its argument (`-3` for `py`).
pub fn find(program: &str) -> Option<Vec<String>> {
    interpreter(program, &std::env::var_os("PATH")?, &own_environment())
}

/// This process's `PATH` and `SystemRoot`, which a launcher needs to start, for reports such as `projections doctor`.
fn own_environment() -> BTreeMap<String, String> {
    ["PATH", "SystemRoot"]
        .into_iter()
        .filter_map(|name| Some((name.to_owned(), std::env::var(name).ok()?)))
        .collect()
}

/// The argv prefix that runs Python 3 for `program` on `path`, remembered for
/// the life of the process.
fn interpreter(program: &str, path: &OsStr, environment: &BTreeMap<String, String>) -> Option<Vec<String>> {
    type Found = Mutex<HashMap<(String, OsString), Option<Vec<String>>>>;
    static FOUND: OnceLock<Found> = OnceLock::new();
    let key = (program.to_owned(), path.to_owned());
    if let Some(found) = FOUND.get_or_init(Found::default).lock().expect("interpreter lock").get(&key) {
        return found.clone();
    }
    let other = if program == "python3" { "python" } else { "python3" };
    let found = [(program, None), (other, None), ("py", Some("-3"))]
        .into_iter()
        .find_map(|(name, argument)| {
            let executable = crate::runtime::which_in(name, path)?;
            let prefix: Vec<String> = std::iter::once(executable.to_string_lossy().into_owned())
                .chain(argument.map(str::to_owned))
                .collect();
            is_python3(&prefix, environment).then_some(prefix)
        });
    FOUND
        .get_or_init(Found::default)
        .lock()
        .expect("interpreter lock")
        .insert(key, found.clone());
    found
}

/// Whether `prefix` runs Python 3, by its `--version` (Python 3 prints it on
/// stdout; Python 2 on stderr). A launcher that doesn't (Python 2, or the
/// Microsoft Store's `python3` alias with no Python installed) or that runs
/// past a few seconds doesn't count. A plain argument suits every launcher,
/// including the batch-file shims of version managers.
fn is_python3(prefix: &[String], environment: &BTreeMap<String, String>) -> bool {
    reported_version(prefix, environment).is_some_and(|version| version.starts_with("Python 3."))
}

/// The version an interpreter `prefix` (as [`find`] returns it, or an interpreter's path) reports with this process's
/// `PATH`, as it prints it (`Python 3.12.3`), remembered for the life of the process; `None` when it doesn't run.
pub fn version(prefix: &[String]) -> Option<String> {
    type Reported = Mutex<HashMap<Vec<String>, Option<String>>>;
    static REPORTED: OnceLock<Reported> = OnceLock::new();
    if let Some(reported) = REPORTED.get_or_init(Reported::default).lock().expect("version lock").get(prefix) {
        return reported.clone();
    }
    let reported = reported_version(prefix, &own_environment());
    REPORTED
        .get_or_init(Reported::default)
        .lock()
        .expect("version lock")
        .insert(prefix.to_vec(), reported.clone());
    reported
}

/// What `prefix --version` prints on stdout, trimmed, when it exits successfully within a few seconds.
fn reported_version(prefix: &[String], environment: &BTreeMap<String, String>) -> Option<String> {
    let Ok(mut child) = Command::new(&prefix[0])
        .args(&prefix[1..])
        .arg("--version")
        .env_clear()
        .envs(environment)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return None;
    };
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < Duration::from_secs(10) => thread::sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let mut output = String::new();
    let read = child
        .stdout
        .take()
        .is_some_and(|mut stdout| stdout.read_to_string(&mut output).is_ok());
    (status.success() && read).then(|| output.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_module_of_the_package_is_embedded() {
        let package = Path::new(env!("CARGO_MANIFEST_DIR")).join("python/projections");
        let mut modules: Vec<String> = std::fs::read_dir(&package)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".py"))
            .map(|name| format!("bundled/projections/{name}"))
            .chain(["sitecustomize.py".to_owned()])
            .collect();
        modules.sort();
        let mut embedded: Vec<String> = FILES.iter().map(|(name, _)| (*name).to_owned()).collect();
        embedded.sort();
        assert_eq!(
            embedded,
            modules,
            "packages/cli/src/python.rs embeds every module of {}",
            package.display()
        );
    }

    #[test]
    fn the_module_goes_before_a_pythonpath_passed_through() {
        let mut environment = BTreeMap::new();
        prepend(&mut environment, "/cache/python", ':');
        assert_eq!(environment[VARIABLE], "/cache/python");
        environment.insert(VARIABLE.into(), "/mine".into());
        prepend(&mut environment, "/cache/python", ':');
        assert_eq!(environment[VARIABLE], "/cache/python:/mine");
    }

    #[test]
    fn importing_the_module_leaves_its_cache_directory_as_it_was_unpacked() {
        let Some(python) = find("python3") else { return };
        let base = tempfile::tempdir().unwrap();
        let directory = directory_in(base.path()).unwrap();
        let mut environment: BTreeMap<String, String> = std::env::vars().filter(|(name, _)| name != NO_BYTECODE).collect();
        prepend(&mut environment, directory.to_str().unwrap(), SEPARATOR);
        // Where this Python keeps a module's bytecode: next to it, or under a prefix it is configured with.
        let output = Command::new(&python[0])
            .args(&python[1..])
            .args([
                "-c",
                "import importlib.util, projections; print(importlib.util.cache_from_source(projections.__file__))",
            ])
            .env_clear()
            .envs(&environment)
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let bytecode = PathBuf::from(String::from_utf8(output.stdout).unwrap().trim());
        assert!(!bytecode.exists(), "Python wrote {}", bytecode.display());
        assert!(!directory.join("bundled/projections/__pycache__").exists());
        assert!(!directory.join("__pycache__").exists());
    }

    #[test]
    fn the_module_unpacks_into_the_cache() {
        let base = tempfile::tempdir().unwrap();
        let directory = directory_in(base.path()).unwrap();
        let module = std::fs::read_to_string(directory.join("bundled/projections/__init__.py")).unwrap();
        assert!(module.contains("def result("), "{module}");
        assert_eq!(directory_in(base.path()).unwrap(), directory, "a second use reuses it");
    }

    /// Runs `script` with this machine's Python 3 in `cwd`, the module's `directory` first on `PYTHONPATH` and then
    /// `after`, as the runner runs an extractor: its stdout and stderr, or its stderr when it failed.
    fn run_python(python: &[String], directory: &Path, after: &[&Path], cwd: &Path, script: &str) -> Result<(String, String), String> {
        let mut environment: BTreeMap<String, String> = own_environment();
        let passed = std::env::join_paths(after).unwrap().to_string_lossy().into_owned();
        if !passed.is_empty() {
            environment.insert(VARIABLE.into(), passed);
        }
        prepend(&mut environment, directory.to_str().unwrap(), SEPARATOR);
        let output = Command::new(&python[0])
            .args(&python[1..])
            .args(["-c", script])
            .current_dir(cwd)
            .env_clear()
            .envs(&environment)
            .stdin(Stdio::null())
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        if output.status.success() {
            Ok((String::from_utf8(output.stdout).unwrap(), stderr))
        } else {
            Err(stderr)
        }
    }

    #[test]
    fn an_installed_sdk_comes_first_and_the_bundled_one_only_when_there_is_none() {
        let Some(python) = find("python3") else { return };
        let base = tempfile::tempdir().unwrap();
        let directory = directory_in(base.path()).unwrap();
        let project = tempfile::tempdir().unwrap();
        // The extractor's own directory holds definitions in `projections/`, a namespace package that holds no SDK.
        std::fs::create_dir_all(project.path().join("projections")).unwrap();
        let script = "import sys, projections\nsys.stdout.write(getattr(projections, 'pinned', None) or type(projections.result).__name__)\nsys.stderr.write('progress')";
        let (stdout, stderr) = run_python(&python, &directory, &[], project.path(), script).unwrap();
        assert_eq!(stdout, "function", "with nothing installed, the bundled module");
        // Last, and on a line of its own after stderr that didn't end its own.
        assert_eq!(stderr.lines().last(), Some(FALLBACK), "{stderr}");
        assert!(fallback_warning(&stderr).is_some());

        // A stand-in for an older SDK than the one bundled, as the project's environment might pin.
        let installed = tempfile::tempdir().unwrap();
        let sdk = installed.path().join("projections");
        std::fs::create_dir_all(&sdk).unwrap();
        std::fs::write(sdk.join("__init__.py"), "pinned = 'installed'\n").unwrap();
        let (stdout, stderr) = run_python(&python, &directory, &[installed.path()], project.path(), script).unwrap();
        assert_eq!(stdout, "installed");
        assert!(fallback_warning(&stderr).is_none(), "{stderr}");

        // An installed SDK that fails to import fails as it would without the runner.
        std::fs::write(sdk.join("__init__.py"), "raise ImportError('broken pin')\n").unwrap();
        let stderr = run_python(&python, &directory, &[installed.path()], project.path(), script).unwrap_err();
        assert!(stderr.contains("broken pin"), "{stderr}");
        assert!(fallback_warning(&stderr).is_none(), "{stderr}");
    }

    #[test]
    fn an_sdk_another_finder_provides_comes_first_and_asking_for_one_says_nothing() {
        let Some(python) = find("python3") else { return };
        let base = tempfile::tempdir().unwrap();
        let directory = directory_in(base.path()).unwrap();
        // A finder of its own, as an editable install adds one, providing a stand-in SDK from outside `sys.path`.
        let editable = tempfile::tempdir().unwrap();
        let sdk = editable.path().join("source/projections");
        std::fs::create_dir_all(&sdk).unwrap();
        std::fs::write(sdk.join("__init__.py"), "pinned = 'editable'\n").unwrap();
        let finder = editable.path().join("finder");
        std::fs::create_dir_all(&finder).unwrap();
        std::fs::write(
            finder.join("sitecustomize.py"),
            format!(
                "import importlib.machinery, sys\n\
                 class Editable:\n    \
                 @classmethod\n    \
                 def find_spec(cls, name, path=None, target=None):\n        \
                 return importlib.machinery.PathFinder.find_spec(name, [{source:?}]) if name == 'projections' else None\n\
                 sys.meta_path.append(Editable)\n",
                source = sdk.parent().unwrap().to_str().unwrap()
            ),
        )
        .unwrap();
        // Beside a `projections/` folder of definitions, which `sys.path` offers as a namespace package first.
        std::fs::create_dir_all(editable.path().join("projections")).unwrap();
        let (stdout, stderr) = run_python(
            &python,
            &directory,
            &[&finder],
            editable.path(),
            "import projections; print(projections.pinned)",
        )
        .unwrap();
        assert_eq!(stdout.trim(), "editable");
        assert!(fallback_warning(&stderr).is_none(), "{stderr}");

        // An exit handler the extractor registered before it imported the bundled copy still writes before the notice.
        let early = "import atexit, sys\natexit.register(lambda: sys.stderr.write('x' * 100000))\nimport projections";
        let (_, stderr) = run_python(&python, &directory, &[], editable.path(), early).unwrap();
        assert_eq!(stderr.lines().last(), Some(FALLBACK));

        // Probing for the SDK imports nothing, so the extractor didn't run with the bundled copy.
        let probe = "import importlib.util; print(importlib.util.find_spec('projections') is not None)";
        let (stdout, stderr) = run_python(&python, &directory, &[], editable.path(), probe).unwrap();
        assert_eq!(stdout.trim(), "True");
        assert!(fallback_warning(&stderr).is_none(), "{stderr}");
    }

    #[test]
    fn a_sitecustomize_the_fallback_hides_still_runs() {
        let Some(python) = find("python3") else { return };
        let base = tempfile::tempdir().unwrap();
        let directory = directory_in(base.path()).unwrap();
        let theirs = tempfile::tempdir().unwrap();
        std::fs::write(
            theirs.path().join("sitecustomize.py"),
            "import builtins\nbuiltins.CUSTOMIZED = 'theirs'\n",
        )
        .unwrap();
        let (stdout, stderr) = run_python(
            &python,
            &directory,
            &[theirs.path()],
            theirs.path(),
            "import sys, projections\nsys.stdout.write(CUSTOMIZED)",
        )
        .unwrap();
        assert_eq!(stdout, "theirs");
        assert!(fallback_warning(&stderr).is_some(), "{stderr}");
    }

    #[test]
    fn the_runner_finds_the_line_the_fallback_writes() {
        let module = String::from_utf8_lossy(FILES.iter().find(|(name, _)| *name == "sitecustomize.py").unwrap().1);
        assert!(module.contains(&format!("\"\\n{FALLBACK}\\n\"")), "{module}");
        let warning = fallback_warning(&format!("noise\r\n{FALLBACK}\r\n")).unwrap();
        assert_eq!(warning.message, &FALLBACK["warning: ".len()..]);
        assert!(fallback_warning("warning: something else\n").is_none());
    }

    /// A search path holding stand-in launchers, each printing a version of Python with this major version.
    fn launchers(versions: &[(&str, &str)]) -> (tempfile::TempDir, BTreeMap<String, String>) {
        let directory = tempfile::tempdir().unwrap();
        for (name, version) in versions {
            let path = launcher(directory.path(), name);
            #[cfg(unix)]
            crate::test_support::write_executable(&path, &format!("#!/bin/sh\necho Python {version}.12.0\n"));
            #[cfg(windows)]
            std::fs::write(&path, format!("@echo Python {version}.12.0\r\n")).unwrap();
        }
        let mut environment = BTreeMap::from([("PATH".to_owned(), directory.path().to_string_lossy().into_owned())]);
        if let Ok(root) = std::env::var("SystemRoot") {
            environment.insert("SystemRoot".into(), root);
        }
        (directory, environment)
    }

    fn launcher(directory: &Path, name: &str) -> PathBuf {
        directory.join(if cfg!(windows) { format!("{name}.cmd") } else { name.to_owned() })
    }

    fn argv(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|part| (*part).to_owned()).collect()
    }

    #[test]
    fn a_bare_python3_runs_python_when_python3_is_missing_or_python_2() {
        let (directory, environment) = launchers(&[("python", "3")]);
        let python = launcher(directory.path(), "python").to_string_lossy().into_owned();
        assert_eq!(
            *launch(&argv(&["python3", "x.py"]), &environment).unwrap(),
            [python.clone(), "x.py".into()]
        );
        let (directory, environment) = launchers(&[("python3", "2"), ("python", "3")]);
        let python = launcher(directory.path(), "python").to_string_lossy().into_owned();
        assert_eq!(*launch(&argv(&["python3", "x.py"]), &environment).unwrap(), [python, "x.py".into()]);
    }

    #[test]
    fn the_name_as_written_comes_first_then_the_py_launcher() {
        let (directory, environment) = launchers(&[("python3", "3"), ("python", "3"), ("py", "3")]);
        let named = |name: &str| launcher(directory.path(), name).to_string_lossy().into_owned();
        assert_eq!(
            *launch(&argv(&["python", "x.py"]), &environment).unwrap(),
            [named("python"), "x.py".into()]
        );
        assert_eq!(
            *launch(&argv(&["python3", "x.py"]), &environment).unwrap(),
            [named("python3"), "x.py".into()]
        );
        let (directory, environment) = launchers(&[("python", "2"), ("py", "3")]);
        let py = launcher(directory.path(), "py").to_string_lossy().into_owned();
        assert_eq!(
            *launch(&argv(&["python", "x.py"]), &environment).unwrap(),
            [py, "-3".into(), "x.py".into()]
        );
    }

    #[test]
    fn no_python_3_fails_with_what_was_tried() {
        let (_directory, environment) = launchers(&[("python", "2")]);
        let error = launch(&argv(&["python3", "x.py"]), &environment).unwrap_err();
        assert!(format!("{error:#}").contains("none of python3, python or py -3"), "{error:#}");
    }

    #[test]
    fn other_programs_and_paths_run_as_written() {
        let environment = BTreeMap::new();
        for written in [
            argv(&["node", "x.mjs"]),
            argv(&["./python3", "x.py"]),
            argv(&["python3.12", "x.py"]),
        ] {
            assert!(matches!(launch(&written, &environment).unwrap(), Cow::Borrowed(_)), "{written:?}");
        }
    }
}
