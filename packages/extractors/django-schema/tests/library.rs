//! The `projections_django` library's own tests (`packages/extractors/sdk-python/django/tests`), its extension
//! conformance test among them, run with Python 3 and the Python SDK and the library on `PYTHONPATH`. They need no
//! Django. And the programs the built-in declares it runs.

use std::path::Path;
use std::process::Command;

#[test]
fn the_librarys_own_tests_pass() {
    let library = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-python/django");
    let sdk = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../cli/python");
    let path = std::env::join_paths([sdk, library.clone()]).unwrap();
    let output = Command::new("python3")
        .args(["-m", "unittest", "discover", "-s", "tests"])
        .current_dir(&library)
        .env_clear()
        // Windows' Python needs SystemRoot to load its sockets, which `unittest.mock` imports.
        .envs(
            ["PATH", "SystemRoot"]
                .into_iter()
                .filter_map(|name| std::env::var_os(name).map(|value| (name, value))),
        )
        .env("PYTHONPATH", path)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .output()
        .expect("Python 3 is required to test the Django library");
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

#[test]
fn the_programs_it_runs_are_the_machines_python_and_the_projects() {
    use projections_extractor_django_schema::programs;
    use serde_json::json;

    let named = |inputs| programs(&inputs).into_iter().map(|program| program.program).collect::<Vec<_>>();
    assert_eq!(named(json!({"python": "./.venv/bin/python"})), ["python3", "./.venv/bin/python"]);
    // The project's default is the machine's, named once.
    assert_eq!(named(json!({})), ["python3"]);
    assert!(named(json!({"snapshot": "schema.json"})).is_empty());
    // A bare name is installed when any name the library tries for it is.
    let alternatives = |inputs| {
        programs(&inputs)
            .into_iter()
            .map(|program| program.alternatives)
            .collect::<Vec<_>>()
    };
    assert_eq!(alternatives(json!({})), [["python", "py"]]);
    assert_eq!(alternatives(json!({"python": "python"})), [["python", "py"], ["python3", "py"]]);
    assert_eq!(alternatives(json!({"python": "./.venv/bin/python"}))[1], Vec::<String>::new());
}
