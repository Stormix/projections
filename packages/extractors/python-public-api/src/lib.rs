//! A Python package's public API, read statically.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md):
//! everything it extracts is the public Python library `projections_python.api`
//! (`packages/extractors/sdk-python/python`), and its extraction is that
//! library's default composition, run by its program
//! (`packages/extractors/sdk-python/cmd/python-public-api`) as a custom
//! extractor that composes its own conventions on top runs it. This crate
//! describes it, and runs the program; a revision without the project's
//! manifest has no API, which needs no Python. No code of the examined
//! repository runs, so it needs no `--trust`.

use anyhow::Result;
use projections_extractor_python_support::{DEFAULT_LAUNCHERS, Program};
use projections_extractor_sdk::{Context, Descriptor, Trust, extraction, repository_path, text};
use serde_json::{Value, json};

pub const ID: &str = "python-public-api";

/// The extraction schema.
const SCHEMA: &str = "api/v0";

/// The ecosystem the extraction declares, which selects compatibility rules.
const ECOSYSTEM: &str = "python";

/// The project's manifest, the subject: a revision without it has no API.
const PYPROJECT: &str = "pyproject.toml";

/// The interpreter `projections doctor` and `explore` look for when `inputs.python` names none.
const DEFAULT_PYTHON: &str = "python3";

/// The built-in's program, which composes `projections_python.api`'s `defaults`. Interim, as the bridge that runs it is
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["python"],
    schema: SCHEMA,
    validate,
};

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
/// interpreter inside the repository, which the repository controls, is refused.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;
    under_input(inputs, "root", &[PYPROJECT, "**/*.py", "**/*.pyi"])
}

/// The programs this extractor runs with `inputs`, which `projections doctor` and `explore` check are installed: the
/// Python that parses the sources, and the machine's, which runs its program (one entry when both are `python3`).
pub fn programs(inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    use projections_extractor_sdk::Program;

    let alternatives: Vec<&str> = DEFAULT_LAUNCHERS.iter().skip(1).map(|launcher| launcher[0]).collect();
    let parser = Program::named(
        inputs,
        "python",
        DEFAULT_PYTHON,
        "install Python 3.9 or newer (https://www.python.org/downloads/); only its standard library is used",
    );
    // Without inputs.python, every default launcher would do.
    let parser = if inputs.get("python").is_some() {
        parser
    } else {
        parser.or(&alternatives)
    };
    let machine = Program::fixed(
        DEFAULT_PYTHON,
        "install Python 3.9 or newer (https://www.python.org/downloads/) on PATH, outside the repository, which runs the built-in's program",
    )
    .or(&alternatives);
    if parser.program == machine.program {
        return vec![parser];
    }
    vec![parser, machine]
}

/// The default composition of the `projections_python.api` library's stages, run by its program; a revision without
/// the project's manifest is absent here, as the library finds it, so it needs no Python.
pub fn collect(cx: &Context) -> Result<Value> {
    if without_manifest(cx)? {
        return Ok(extraction(SCHEMA, vec![], vec![], Some(json!({"ecosystem": ECOSYSTEM}))));
    }
    projections_extractor_python_support::run(cx, &PROGRAM)
}

/// Whether the revision lacks the manifest the library reads, when that is all it would find: valid inputs that name
/// no packages (`inputs.packages` missing or empty, which finds them from the manifest). Anything else, and any input
/// the library refuses, is the program's to say.
fn without_manifest(cx: &Context) -> Result<bool> {
    let inputs = &cx.definition()["inputs"];
    let valid = |name: &str| inputs.get(name).is_none_or(|value| text(value, name).is_ok());
    let names_none = inputs
        .get("packages")
        .is_none_or(|packages| packages.as_array().is_some_and(Vec::is_empty));
    if !names_none || !valid("root") || !valid("python") {
        return Ok(false);
    }
    let root = inputs.get("root").and_then(Value::as_str).unwrap_or(".");
    let Ok(root) = repository_path(root) else {
        return Ok(false);
    };
    let manifest = if root.is_empty() {
        PYPROJECT.to_owned()
    } else {
        format!("{root}/{PYPROJECT}")
    };
    // The subject, as the library checks it: absent too where a declared scope's glob holds it but the revision lacks it.
    // When it exists, the program reads it and says the extraction is present.
    Ok(!cx.subject_exists(&manifest)?)
}

/// That every declaration has its signature, as `api/v0` requires.
fn validate(value: &Value) -> Result<()> {
    let entities = value["entities"].as_array().into_iter().flatten();
    anyhow::ensure!(
        entities.into_iter().all(|entity| entity["data"]["signature"].is_string()),
        "Every Python API declaration must have `data.signature`"
    );
    Ok(())
}
