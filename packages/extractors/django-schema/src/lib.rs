//! Initialized Django application model registry.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md):
//! everything it extracts is the public Python library `projections_django`
//! (`packages/extractors/sdk-python/django`), and its extraction is that
//! library's default composition, run by its program
//! (`packages/extractors/sdk-python/cmd/django-schema`) as a custom extractor
//! that composes its own conventions on top runs it. This crate describes it,
//! reads a pre-exported snapshot, which needs no Python, and runs the program.

use anyhow::Result;
use projections_extractor_python_support::Program;
use projections_extractor_sdk::{Context, Descriptor, Diagnostic, Failed, Trust, database_extraction, fail, input, pre_exported_snapshot};
use serde_json::{Value, json};

pub const ID: &str = "django-schema";

/// The built-in's program, which composes `projections_django.schema`'s `defaults`. Interim, as the bridge that runs it
/// is (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["django"],
    schema: "database/v0",
    validate,
};

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Django schema",
        description: "Initialized Django application model registry",
        schema: "database/v0",
        renderer: "database",
        trust: Trust::WhenExecutingTools,
        access: projections_extractor_sdk::Access::Checkout,
        determinism: projections_extractor_sdk::Determinism::Environmental,
        inputs: json!({
            "settings": "Django settings module",
            "root": "The directory the Django project's packages are imported from, relative to the project (the one holding manage.py, for a project in a subdirectory); default the project's root",
            "apps": "The app labels whose tables to keep; default every installed app",
            "python": "Python interpreter with the project's dependencies, such as ./.venv/bin/python; default python3",
            "database": "Database alias whose backend gives column types; default default",
            "snapshot": "Pre-exported effective schema",
        }),
        template_inputs: Some(json!({"settings":"app.settings"})),
        template_execution: None,
        detects: &["**/models.py", "**/models/__init__.py"],
    }
}

pub fn requires_trust(inputs: &Value) -> bool {
    inputs.get("snapshot").is_none()
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let snapshot = named(inputs, &["snapshot"]);
    if !snapshot.is_empty() {
        return snapshot;
    }
    under_input(
        inputs,
        "root",
        &[
            "**/models.py",
            "**/models/**",
            "**/migrations/**",
            "**/settings*.py",
            "**/settings/**",
            "**/apps.py",
        ],
    )
}

/// The programs this extractor runs with `inputs`, which `projections doctor` and `explore` check are installed: the
/// machine's Python, which runs its program, and the project's, which loads the models (one entry when both are
/// `python3`).
pub fn programs(inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    use projections_extractor_sdk::Program;

    if inputs.get("snapshot").is_some() {
        return Vec::new();
    }
    let machine = Program::fixed(
        "python3",
        "install Python 3.9 or newer (https://www.python.org/downloads/) on PATH, outside the repository, which runs the built-in's program",
    )
    .or(&["python", "py"]);
    let project = Program::named(
        inputs,
        "python",
        "python3",
        "install Python 3 (https://www.python.org/downloads/) with the project's Django",
    );
    // A bare `python3` or `python` runs as the library finds it: that name, then the other, then `py -3`.
    let project = match project.program.as_str() {
        "python3" => project.or(&["python", "py"]),
        "python" => project.or(&["python3", "py"]),
        _ => project,
    };
    if project.program == machine.program {
        return vec![project];
    }
    vec![machine, project]
}

/// The default composition of the `projections_django.schema` library's stages, run by its program; a snapshot is read
/// here, as the library reads it, so it needs no Python.
pub fn collect(cx: &Context) -> Result<Value> {
    if cx.definition()["inputs"].get("snapshot").is_some() {
        return snapshot(cx);
    }
    projections_extractor_python_support::run(cx, &PROGRAM)
}

/// The pre-exported schema `inputs.snapshot` names, failing as the library does.
fn snapshot(cx: &Context) -> Result<Value> {
    let filename = input(cx.definition(), "snapshot", None).map_err(|error| {
        fail(
            "inputs.snapshot isn't a file in the project: set it to the pre-exported schema's path",
            Some(Diagnostic::new(format!("{error:#}"))),
        )
    })?;
    pre_exported_snapshot(cx, filename).map_err(|error| {
        // A failure added as context is found by the error, not by its chain.
        if error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>()) {
            return error;
        }
        fail(
            "The pre-exported schema inputs.snapshot names can't be read: export it again as database/v0",
            Some(Diagnostic::new(format!("{error:#}"))),
        )
    })
}

/// That every column has a type, as `database/v0` requires.
fn validate(value: &Value) -> Result<()> {
    database_extraction(value.clone()).map(|_| ())
}
