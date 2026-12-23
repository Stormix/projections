//! Python projects and the packages their lockfile resolves: `uv.lock`,
//! `poetry.lock`, `pdm.lock` or pinned requirements files, and a setuptools
//! project's `install_requires`, read from the revision's files without Python
//! and without installing anything.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-python-packages` library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_python_packages::{defaults, extract};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub const ID: &str = "python-dependencies";

/// Whether the setuptools files at the repository's root (`setup.py`, `setup.cfg`) list any dependency or extra, read
/// statically or not: what `projections explore` proposes this extractor for, as their `detects` patterns match any
/// `setup.py` or `setup.cfg`. `read` reads a repository file, `None` when the revision doesn't have it.
pub use projections_extractor_python_packages::setuptools::lists_dependencies as setuptools_lists_dependencies;

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Python dependencies",
        description: "Python projects and the packages uv.lock, poetry.lock, pdm.lock or pinned requirements files resolve for them",
        schema: "graph/v0",
        renderer: "dependencies",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "root":"Repository-relative project or workspace root; default \".\"",
            "manager":"uv, poetry, pdm or requirements; default from the lockfile present",
            "requirements":"Array of requirements files relative to the root; default requirements*.txt and requirements/*.txt"
        }),
        template_inputs: None,
        template_execution: None,
        detects: &[
            "pyproject.toml",
            "uv.lock",
            "poetry.lock",
            "pdm.lock",
            "requirements*.txt",
            "requirements/*.txt",
            "setup.py",
            "setup.cfg",
            "**/pyproject.toml",
            "**/uv.lock",
            "**/poetry.lock",
            "**/pdm.lock",
        ],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let root = path(inputs, "root").unwrap_or_default();
    let mut hints = under(
        &root,
        &[
            "**/pyproject.toml",
            "uv.lock",
            "poetry.lock",
            "pdm.lock",
            "requirements*.txt",
            "requirements/**",
            "setup.py",
            "setup.cfg",
            "Pipfile",
            "Pipfile.lock",
        ],
    );
    for requirements in globs(inputs, &["requirements"]) {
        hints.extend(under(&root, &[&requirements]));
    }
    hints
}

/// The default pipeline of the `python-packages` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}
