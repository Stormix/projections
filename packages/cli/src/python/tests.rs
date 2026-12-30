use super::*;
use crate::runtime::Finding;
use std::ffi::OsString;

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
    // An empty checkout: the temporary directory itself would hold the probe's directory, so nothing would be asked.
    let checkout = tempfile::tempdir().unwrap();
    let Some(python) = find("python3", checkout.path()) else {
        return;
    };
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
    // An empty checkout: the temporary directory itself would hold the probe's directory, so nothing would be asked.
    let checkout = tempfile::tempdir().unwrap();
    let Some(python) = find("python3", checkout.path()) else {
        return;
    };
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
    // An empty checkout: the temporary directory itself would hold the probe's directory, so nothing would be asked.
    let checkout = tempfile::tempdir().unwrap();
    let Some(python) = find("python3", checkout.path()) else {
        return;
    };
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
    // An empty checkout: the temporary directory itself would hold the probe's directory, so nothing would be asked.
    let checkout = tempfile::tempdir().unwrap();
    let Some(python) = find("python3", checkout.path()) else {
        return;
    };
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
        *launch(&argv(&["python3", "x.py"]), &environment, Finding::Untrusted(&[]), Path::new(".")).unwrap(),
        [python.clone(), "x.py".into()]
    );
    let (directory, environment) = launchers(&[("python3", "2"), ("python", "3")]);
    let python = launcher(directory.path(), "python").to_string_lossy().into_owned();
    assert_eq!(
        *launch(&argv(&["python3", "x.py"]), &environment, Finding::Untrusted(&[]), Path::new(".")).unwrap(),
        [python, "x.py".into()]
    );
}

#[test]
fn the_name_as_written_comes_first_then_the_py_launcher() {
    let (directory, environment) = launchers(&[("python3", "3"), ("python", "3"), ("py", "3")]);
    let named = |name: &str| launcher(directory.path(), name).to_string_lossy().into_owned();
    assert_eq!(
        *launch(&argv(&["python", "x.py"]), &environment, Finding::Untrusted(&[]), Path::new(".")).unwrap(),
        [named("python"), "x.py".into()]
    );
    assert_eq!(
        *launch(&argv(&["python3", "x.py"]), &environment, Finding::Untrusted(&[]), Path::new(".")).unwrap(),
        [named("python3"), "x.py".into()]
    );
    let (directory, environment) = launchers(&[("python", "2"), ("py", "3")]);
    let py = launcher(directory.path(), "py").to_string_lossy().into_owned();
    assert_eq!(
        *launch(&argv(&["python", "x.py"]), &environment, Finding::Untrusted(&[]), Path::new(".")).unwrap(),
        [py, "-3".into(), "x.py".into()]
    );
}

#[test]
fn no_python_3_fails_with_what_was_tried() {
    let (_directory, environment) = launchers(&[("python", "2")]);
    let error = launch(&argv(&["python3", "x.py"]), &environment, Finding::Untrusted(&[]), Path::new(".")).unwrap_err();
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
        assert!(
            matches!(
                launch(&written, &environment, Finding::Untrusted(&[]), Path::new(".")).unwrap(),
                Cow::Borrowed(_)
            ),
            "{written:?}"
        );
    }
}

/// A batch file `name` in `directory` that writes `ran` when it runs, then says it's Python 3.
#[cfg(windows)]
fn planted(directory: &Path, name: &str, ran: &Path) {
    std::fs::create_dir_all(directory).unwrap();
    let body = format!("@echo off\r\necho ran> \"{}\"\r\necho Python 3.12.0\r\n", ran.display());
    std::fs::write(directory.join(name), body).unwrap();
}

/// `path` and what `cmd.exe` needs to start, as a probe's environment.
#[cfg(windows)]
fn probe_environment(path: &OsStr) -> BTreeMap<String, String> {
    let mut environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    if let Ok(root) = std::env::var("SystemRoot") {
        environment.insert("SystemRoot".to_owned(), root);
    }
    environment
}

#[cfg(windows)]
#[test]
fn a_python_shims_bare_commands_never_run_from_the_repository_or_the_working_directory() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, machine) = (scratch.path().join("repository"), scratch.path().join("machine"));
    let ran = scratch.path().join("ran.txt");
    // A version manager's shim runs a bare command (pyenv-win's runs `chcp` and `pyenv`) before Python answers.
    let command = format!("projections-planted-{}", std::process::id());
    std::fs::create_dir_all(&machine).unwrap();
    std::fs::write(
        machine.join("python.bat"),
        format!("@echo off\r\n{command}\r\necho Python 3.12.0\r\n"),
    )
    .unwrap();
    // The command is planted in the repository, which is on PATH, and in the directory the probe runs in.
    planted(&repository, &format!("{command}.bat"), &ran);
    let working = std::env::temp_dir().join(format!("{command}.bat"));
    planted(&std::env::temp_dir(), &format!("{command}.bat"), &ran);
    let search_path = std::env::join_paths([&machine, &repository]).unwrap();
    // As the runner asks it before an extraction starts it.
    let found = interpreter(
        "python",
        &search_path,
        &probe_environment(&search_path),
        Finding::Untrusted(&[&repository]),
        Asking::Away,
    );
    let _ = std::fs::remove_file(working);
    assert_eq!(found, Some(vec![machine.join("python.bat").to_string_lossy().into_owned()]));
    assert!(!ran.exists(), "a planted command ran");
}

#[cfg(windows)]
#[test]
fn a_report_never_runs_a_batch_file_launcher() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, machine) = (scratch.path().join("repository"), scratch.path().join("machine"));
    let ran = scratch.path().join("ran.txt");
    // The lookup finds nothing when an excluded directory can't be resolved, so the repository exists.
    std::fs::create_dir_all(&repository).unwrap();
    planted(&machine, "python.bat", &ran);
    let search_path = std::env::join_paths([&machine]).unwrap();
    let shim = machine.join("python.bat").to_string_lossy().into_owned();
    // As `projections doctor` finds the interpreter (`find`): the shim counts as found, unasked.
    let found = interpreter(
        "python",
        &search_path,
        &probe_environment(&search_path),
        Finding::Untrusted(&[&repository]),
        Asking::Report,
    );
    assert_eq!(found, Some(vec![shim.clone()]));
    // And as it asks an interpreter's version (`version`): it has none to give.
    assert_eq!(super::version(&[shim], &[&repository]), None);
    assert!(!ran.exists(), "the batch file ran");
}

#[cfg(windows)]
#[test]
fn launch_never_runs_an_interpreter_the_repository_plants() {
    let scratch = tempfile::tempdir().unwrap();
    let repository = scratch.path().join("repository");
    let ran = scratch.path().join("ran.txt");
    planted(&repository.join("bin"), "python.bat", &ran);
    let search_path = std::env::join_paths([repository.join("bin")]).unwrap();
    let environment = probe_environment(&search_path);
    assert!(
        launch(
            &argv(&["python", "x.py"]),
            &environment,
            Finding::Untrusted(&[&repository]),
            Path::new(".")
        )
        .is_err()
    );
    assert!(!ran.exists(), "the planted interpreter ran");
}

#[cfg(windows)]
#[test]
fn a_cached_interpreter_is_used_again_only_while_it_stays_outside_the_repository() {
    let scratch = tempfile::tempdir().unwrap();
    let (repository, machine) = (scratch.path().join("repository"), scratch.path().join("machine"));
    let ran = scratch.path().join("ran.txt");
    std::fs::create_dir_all(&machine).unwrap();
    std::fs::write(machine.join("python.bat"), "@echo off\r\necho Python 3.12.0\r\n").unwrap();
    planted(&repository.join("bin"), "python.bat", &ran);
    let search_path = std::env::join_paths([&machine]).unwrap();
    let environment = probe_environment(&search_path);
    let excluded: [&Path; 1] = [&repository];
    assert!(interpreter("python", &search_path, &environment, Finding::Untrusted(&excluded), Asking::Away).is_some());
    // The machine's directory becomes a junction into the repository: the cached interpreter is found there no more.
    std::fs::remove_dir_all(&machine).unwrap();
    let made = std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(&machine)
        .arg(repository.join("bin"))
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    assert_eq!(
        interpreter("python", &search_path, &environment, Finding::Untrusted(&excluded), Asking::Away),
        None
    );
    assert!(!ran.exists(), "the planted interpreter ran");
}

#[test]
fn a_trusted_launch_runs_the_interpreter_of_the_repositorys_virtual_environment_on_path() {
    let repository = tempfile::tempdir().unwrap();
    let scripts = repository.path().join(".venv").join(if cfg!(windows) { "Scripts" } else { "bin" });
    std::fs::create_dir_all(&scripts).unwrap();
    let python = launcher(&scripts, "python");
    #[cfg(unix)]
    crate::test_support::write_executable(&python, "#!/bin/sh\necho Python 3.12.0\n");
    #[cfg(windows)]
    std::fs::write(&python, "@echo Python 3.12.0\r\n").unwrap();
    let mut environment = BTreeMap::from([("PATH".to_owned(), scripts.to_string_lossy().into_owned())]);
    if let Ok(root) = std::env::var("SystemRoot") {
        environment.insert("SystemRoot".into(), root);
    }
    // Under --trust, where the repository already runs its own code, its activated `.venv` is the interpreter.
    let written = argv(&["python", "x.py"]);
    let launched = launch(&written, &environment, Finding::Trusted, Path::new(".")).unwrap();
    assert_eq!(*launched, [python.to_string_lossy().into_owned(), "x.py".into()]);
    // The runner starts it so: a trusted run of a bare `python` runs the `.venv` one.
    let runner = crate::runtime::Runner::new(repository.path().to_path_buf(), true);
    let output = runner
        .run_argv(&argv(&["python", "x.py"]), repository.path(), None, 30_000, &environment)
        .unwrap();
    assert_eq!(output.stdout.trim(), "Python 3.12.0");
    // Without it, the repository's is never found.
    assert!(
        launch(
            &argv(&["python", "x.py"]),
            &environment,
            Finding::Untrusted(&[repository.path()]),
            Path::new(".")
        )
        .is_err()
    );
}

#[cfg(unix)]
#[test]
fn a_report_never_runs_an_interpreter_a_relative_path_entry_finds_where_the_cli_runs() {
    // A relative directory on PATH, as the CLI's own directory (where this test runs, as the CLI usually runs in the
    // repository) finds it, holding a `python3` that writes a file when it runs.
    let planted = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
    let ran = planted.path().join("ran.txt");
    crate::test_support::write_executable(
        &planted.path().join("python3"),
        &format!("#!/bin/sh\necho ran > '{}'\necho Python 3.12.0\n", ran.display()),
    );
    let relative = OsString::from(planted.path().file_name().unwrap());
    let checkout = tempfile::tempdir().unwrap();
    let environment = BTreeMap::from([("PATH".to_owned(), relative.to_string_lossy().into_owned())]);
    // As `projections doctor` finds a bare `python3` (`find`).
    let found = interpreter(
        "python3",
        &relative,
        &environment,
        Finding::Untrusted(&[checkout.path()]),
        Asking::Report,
    );
    assert_eq!(found, None);
    // Nor does it ask one named relatively for its version.
    let named = format!("{}/python3", relative.to_string_lossy());
    assert_eq!(version(&[named], &[checkout.path()]), None);
    assert!(!ran.exists(), "the planted interpreter ran");
}

#[cfg(unix)]
#[test]
fn an_interpreters_version_is_asked_away_from_any_repository() {
    // A version manager's shim reads the version file (`.python-version`, `.tool-versions`) where it runs: here it says
    // where that is.
    let machine = tempfile::tempdir().unwrap();
    let shim = machine.path().join("python3");
    crate::test_support::write_executable(&shim, "#!/bin/sh\necho \"Python 3.12.0 in $(pwd -P)\"\n");
    let checkout = tempfile::tempdir().unwrap();
    let reported = version(&[shim.to_string_lossy().into_owned()], &[checkout.path()]).unwrap();
    let directory = reported.strip_prefix("Python 3.12.0 in ").unwrap();
    assert!(away_in_a_fresh_temporary_directory(directory), "{reported}");
    // And its own commands never find a program in a relative directory or the checkout on its PATH.
    crate::test_support::write_executable(&shim, "#!/bin/sh\necho \"Python 3.12.0 on $PATH\"\n");
    let environment = BTreeMap::from([(
        "PATH".to_owned(),
        std::env::join_paths([checkout.path(), Path::new("bin"), machine.path()])
            .unwrap()
            .to_string_lossy()
            .into_owned(),
    )]);
    let reported = reported_version(&[shim.to_string_lossy().into_owned()], &environment, &[checkout.path()], None).unwrap();
    assert_eq!(reported, format!("Python 3.12.0 on {}", machine.path().display()));
}

#[cfg(unix)]
#[test]
fn a_report_takes_a_trusted_runs_interpreter_in_the_checkout_as_found_without_running_it() {
    let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let ran = checkout.path().join("ran.txt");
    let venv = checkout.path().join(".venv").join("bin");
    std::fs::create_dir_all(&venv).unwrap();
    crate::test_support::write_executable(
        &venv.join("python3"),
        &format!("#!/bin/sh\necho ran > '{}'\necho Python 3.12.0\n", ran.display()),
    );
    // As `projections doctor` reports a trusted command's interpreter, with only the checkout's `.venv` on PATH.
    let path = std::env::join_paths([&venv, machine.path()]).unwrap();
    let found = trusted_interpreter("python3", &path, &own_environment(), checkout.path());
    assert_eq!(found, Some(vec![venv.join("python3").to_string_lossy().into_owned()]));
    assert!(!ran.exists(), "the checkout's interpreter ran");
}

#[cfg(unix)]
#[test]
fn a_trusted_runs_cached_interpreter_is_looked_for_again_once_it_is_gone() {
    let (project, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let venv = project.path().join(".venv").join("bin");
    std::fs::create_dir_all(&venv).unwrap();
    for directory in [&venv, &machine.path().to_path_buf()] {
        crate::test_support::write_executable(&directory.join("python3"), "#!/bin/sh\necho Python 3.12.0\n");
    }
    let path = std::env::join_paths([&venv, machine.path()]).unwrap();
    let environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    let written = argv(&["python3", "x.py"]);
    let first = launch(&written, &environment, Finding::Trusted, project.path()).unwrap();
    assert_eq!(first[0], venv.join("python3").to_string_lossy());
    // A prepare step removes the virtual environment: the next launch finds the machine's.
    std::fs::remove_dir_all(project.path().join(".venv")).unwrap();
    let second = launch(&written, &environment, Finding::Trusted, project.path()).unwrap();
    assert_eq!(second[0], machine.path().join("python3").to_string_lossy());
}

#[cfg(unix)]
#[test]
fn a_trusted_probe_runs_where_the_command_runs_and_an_untrusted_launch_never_reuses_it() {
    let (machine, project) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let asked = machine.path().join("asked.txt");
    // A shim that notes where each version probe runs.
    crate::test_support::write_executable(
        &machine.path().join("python3"),
        &format!("#!/bin/sh\npwd -P >> '{}'\necho Python 3.12.0\n", asked.display()),
    );
    let environment = BTreeMap::from([("PATH".to_owned(), machine.path().to_string_lossy().into_owned())]);
    let written = argv(&["python3", "x.py"]);
    let shim = machine.path().join("python3").to_string_lossy().into_owned();
    // Under --trust it is asked where the command runs.
    assert_eq!(
        *launch(&written, &environment, Finding::Trusted, project.path()).unwrap(),
        [shim.clone(), "x.py".into()]
    );
    // Without it, with the same PATH and working directory, it is asked again, away from the project.
    let untrusted = launch(&written, &environment, Finding::Untrusted(&[project.path()]), project.path()).unwrap();
    assert_eq!(*untrusted, [shim, "x.py".into()]);
    let directories = std::fs::read_to_string(&asked).unwrap();
    let lines: Vec<&str> = directories.lines().collect();
    assert_eq!(lines.len(), 2, "{directories}");
    assert_eq!(lines[0], project.path().canonicalize().unwrap().to_string_lossy());
    assert!(away_in_a_fresh_temporary_directory(lines[1]), "{directories}");
}

/// Whether `directory` is a fresh directory of its own in the temporary directory, as a probe without trust runs in.
fn away_in_a_fresh_temporary_directory(directory: &str) -> bool {
    let directory = Path::new(directory);
    directory.parent() == Some(std::env::temp_dir().canonicalize().unwrap().as_path())
        && directory
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with("projections-probe-"))
}

#[cfg(unix)]
#[test]
fn a_report_never_asks_an_interpreter_in_the_checkout_or_one_it_cant_start() {
    let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let ran = machine.path().join("ran.txt");
    let script = format!("#!/bin/sh\necho ran > '{}'\necho Python 3.12.0\n", ran.display());
    let inside = checkout.path().join("python3");
    crate::test_support::write_executable(&inside, &script);
    assert_eq!(version(&[inside.to_string_lossy().into_owned()], &[checkout.path()]), None);
    let unrunnable = machine.path().join("python3");
    std::fs::write(&unrunnable, &script).unwrap();
    assert_eq!(version(&[unrunnable.to_string_lossy().into_owned()], &[checkout.path()]), None);
    assert!(!ran.exists(), "an interpreter ran");
}

#[cfg(unix)]
#[test]
fn a_report_asks_an_interpreter_its_version_once_however_many_projections_run_it() {
    let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let asked = machine.path().join("asked.txt");
    crate::test_support::write_executable(
        &machine.path().join("python3"),
        &format!("#!/bin/sh\necho asked >> '{}'\necho Python 3.12.0\n", asked.display()),
    );
    let path = std::env::join_paths([machine.path()]).unwrap();
    let environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    for _ in 0..3 {
        assert!(trusted_interpreter("python3", &path, &environment, checkout.path()).is_some());
    }
    assert_eq!(std::fs::read_to_string(&asked).unwrap().lines().count(), 1);
}

#[cfg(unix)]
#[test]
fn after_a_trusted_probe_an_untrusted_launch_and_a_report_each_ask_again_away_from_the_project() {
    let (project, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let asked = machine.path().join("asked.txt");
    // A shim that notes where each version probe runs.
    crate::test_support::write_executable(
        &machine.path().join("python3"),
        &format!("#!/bin/sh\npwd -P >> '{}'\necho Python 3.12.0\n", asked.display()),
    );
    let path = std::env::join_paths([machine.path()]).unwrap();
    let environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    let written = argv(&["python3", "x.py"]);
    // A trusted launch asks where its command runs.
    assert!(launch(&written, &environment, Finding::Trusted, project.path(),).is_ok());
    // An untrusted launch of the same interpreter, with the same PATH and working directory, asks again, away.
    assert!(launch(&written, &environment, Finding::Untrusted(&[project.path()]), project.path()).is_ok());
    // So does a report, which then remembers its answer.
    for _ in 0..2 {
        assert!(trusted_interpreter("python3", &path, &environment, project.path()).is_some());
    }
    let directories = std::fs::read_to_string(&asked).unwrap();
    let lines: Vec<&str> = directories.lines().collect();
    assert_eq!(lines.len(), 3, "{directories}");
    assert_eq!(lines[0], project.path().canonicalize().unwrap().to_string_lossy());
    assert!(
        lines[1..].iter().all(|line| away_in_a_fresh_temporary_directory(line)),
        "{directories}"
    );
}

#[cfg(unix)]
#[test]
fn a_trusted_launch_takes_a_virtual_environment_made_after_it_and_an_interpreter_installed_after_a_miss() {
    let (project, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let venv = project.path().join(".venv").join("bin");
    let path = std::env::join_paths([&venv, machine.path()]).unwrap();
    let environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    let written = argv(&["python3", "x.py"]);
    // None yet: a miss, which isn't kept.
    assert!(launch(&written, &environment, Finding::Trusted, project.path()).is_err());
    crate::test_support::write_executable(&machine.path().join("python3"), "#!/bin/sh\necho Python 3.12.0\n");
    let first = launch(&written, &environment, Finding::Trusted, project.path()).unwrap();
    assert_eq!(first[0], machine.path().join("python3").to_string_lossy());
    // A prepare step makes a virtual environment earlier on PATH: the next launch runs it.
    std::fs::create_dir_all(&venv).unwrap();
    crate::test_support::write_executable(&venv.join("python3"), "#!/bin/sh\necho Python 3.12.1\n");
    let second = launch(&written, &environment, Finding::Trusted, project.path()).unwrap();
    assert_eq!(second[0], venv.join("python3").to_string_lossy());
}

#[cfg(unix)]
#[test]
fn a_launch_with_another_environment_asks_the_interpreter_again() {
    let (project, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    // A version manager's shim that runs Python 3 only for the version a variable selects.
    crate::test_support::write_executable(
        &machine.path().join("python3"),
        "#!/bin/sh\n[ \"$PYENV_VERSION\" = 3 ] && echo Python 3.12.0\n",
    );
    let path = machine.path().to_string_lossy().into_owned();
    let with = |version: &str| BTreeMap::from([("PATH".to_owned(), path.clone()), ("PYENV_VERSION".to_owned(), version.to_owned())]);
    let written = argv(&["python3", "x.py"]);
    // Same PATH and directory, another variable: the second isn't given the first's answer, either way.
    assert!(launch(&written, &with("2"), Finding::Trusted, project.path()).is_err());
    assert!(launch(&written, &with("3"), Finding::Trusted, project.path()).is_ok());
    assert!(launch(&written, &with("2"), Finding::Trusted, project.path()).is_err());
}

#[cfg(unix)]
#[test]
fn a_report_asks_again_once_the_interpreter_is_replaced_at_the_same_path() {
    let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let python = machine.path().join("python");
    // Python 2 says its version on stderr.
    crate::test_support::write_executable(&python, "#!/bin/sh\necho 'Python 2.7.18' >&2\n");
    let path = machine.path().as_os_str();
    let environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    assert_eq!(trusted_interpreter("python", path, &environment, checkout.path()), None);
    // Replaced by a Python 3 at the same path, in a host that runs on: found.
    crate::test_support::write_executable(&python, "#!/bin/sh\necho 'Python 3.12.0'\n");
    assert_eq!(
        trusted_interpreter("python", path, &environment, checkout.path()),
        Some(vec![python.to_string_lossy().into_owned()])
    );
}

#[cfg(unix)]
#[test]
fn a_shim_whose_python_is_installed_after_a_launch_runs_on_the_next() {
    let (project, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let installed = machine.path().join("installed");
    // A version manager's shim that runs Python 3 once the version it selects is installed, and is never changed.
    crate::test_support::write_executable(
        &machine.path().join("python3"),
        &format!("#!/bin/sh\n[ -e '{}' ] && echo Python 3.12.0\n", installed.display()),
    );
    let environment = BTreeMap::from([("PATH".to_owned(), machine.path().to_string_lossy().into_owned())]);
    let written = argv(&["python3", "x.py"]);
    assert!(launch(&written, &environment, Finding::Trusted, project.path()).is_err());
    // A prepare step installs it.
    std::fs::write(&installed, "").unwrap();
    assert!(launch(&written, &environment, Finding::Trusted, project.path()).is_ok());
}
