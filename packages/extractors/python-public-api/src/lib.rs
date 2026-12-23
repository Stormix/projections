//! A Python package's public API, read statically: the default pipeline of the
//! [`projections_extractor_python_api`] library's stages. No code of the examined repository runs, so it needs no
//! `--trust`.

use anyhow::Result;
use projections_extractor_python_api::constants::{DEFAULT_LAUNCHERS, DEFAULT_PYTHON, PYPROJECT, SCHEMA};
use projections_extractor_python_api::{defaults, extract};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub use projections_extractor_python_api::{interpreter, layout, modules, requires};

pub const ID: &str = "python-public-api";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Python public API",
        description: "A Python package's public modules, functions, classes and constants, parsed without importing it",
        schema: SCHEMA,
        renderer: "api",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        // A function of the files: `ast.unparse` writes the same text on every Python from 3.9, and a Python too old
        // for the source's syntax fails rather than reading it differently.
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "root": "The project's directory, holding pyproject.toml, relative to the repository; default the root",
            "packages": "Import names of the packages to read (`acme`, `acme.client`); default those pyproject.toml publishes",
            "python": "Python 3.9+ interpreter that parses the sources with its standard library, by name on PATH or absolute path; default python3, python or py -3"
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["pyproject.toml", "**/pyproject.toml"],
    }
}

/// Parsing runs only the interpreter's standard library, never the repository's code, so it needs no trust: an
/// interpreter inside the repository, which the repository controls, is refused ([`interpreter::resolve`]).
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;
    under_input(inputs, "root", &[PYPROJECT, "**/*.py", "**/*.pyi"])
}

/// The programs this extractor runs with `inputs`, which `projections doctor` and `explore` check are installed.
pub fn programs(inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    let program = projections_extractor_sdk::Program::named(
        inputs,
        "python",
        DEFAULT_PYTHON,
        "install Python 3.9 or newer (https://www.python.org/downloads/); only its standard library is used",
    );
    // Without inputs.python, every default launcher would do.
    if inputs.get("python").is_some() {
        return vec![program];
    }
    let alternatives: Vec<&str> = DEFAULT_LAUNCHERS.iter().skip(1).map(|launcher| launcher[0]).collect();
    vec![program.or(&alternatives)]
}

pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}
