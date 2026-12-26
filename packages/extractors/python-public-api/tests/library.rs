//! The `projections_python` library's own tests (`packages/extractors/sdk-python/python/tests`), its extension
//! conformance test among them, run with Python 3 and the Python SDK and the library on `PYTHONPATH`. And the programs
//! the built-in declares it runs.

use std::path::Path;
use std::process::Command;

#[test]
fn the_librarys_own_tests_pass() {
    let library = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-python/python");
    let sdk = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../cli/python");
    let path = std::env::join_paths([sdk, library.clone()]).unwrap();
    let output = Command::new("python3")
        .args(["-m", "unittest", "discover", "-s", "tests"])
        .current_dir(&library)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("PYTHONPATH", path)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .output()
        .expect("Python 3 is required to test the Python library");
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

#[test]
fn the_programs_it_runs_are_the_parser_and_the_machines_python() {
    use projections_extractor_python_public_api::programs;
    use serde_json::json;

    let named = |inputs| programs(&inputs).into_iter().map(|program| program.program).collect::<Vec<_>>();
    assert_eq!(named(json!({"python": "python3.12"})), ["python3.12", "python3"]);
    // The parser's default is the machine's, named once.
    assert_eq!(named(json!({})), ["python3"]);
    assert_eq!(named(json!({"python": "python3"})), ["python3"]);
}
