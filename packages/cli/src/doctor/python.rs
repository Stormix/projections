//! Whether the Python `python-public-api` parses with is new enough for the project: it parses the sources with its
//! own `ast`, so one older than the project's `requires-python` fails on every module using newer syntax (PEP 758's
//! `except A, B:` before 3.14). The rule is the extractor's own ([`requires`]); this finds the interpreter it would run
//! as it finds it ([`interpreter::resolve`]), so one inside the checkout never runs, and asks it only for its version.

use projections_extractor_catalog::candidacy::{
    python_interpreter as interpreter, python_public_api as layout, python_requires as requires,
};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// The built-in extractor that parses with Python.
const EXTRACTOR: &str = "python-public-api";

/// Why the interpreter `definition` (a `python-public-api` one, of the project at `project` in the checkout at `root`)
/// parses with is older than its project requires, naming the version to install and `inputs.python`.
pub(crate) fn need(root: &Path, project: &Path, definition: &Value) -> Option<String> {
    let path = std::env::var("PATH").ok();
    unmet(root, project, definition, path.as_deref(), |prefix| {
        crate::python::version(prefix, &[root, project])
    })
}

/// [`need`], with the search path `path`, and `version` asking an interpreter's argv prefix for its version
/// (`Python 3.12.3`).
fn unmet(
    root: &Path,
    project: &Path,
    definition: &Value,
    path: Option<&str>,
    version: impl Fn(&[String]) -> Option<String>,
) -> Option<String> {
    if definition["extractor"] != EXTRACTOR {
        return None;
    }
    let inputs = &definition["inputs"];
    let directory = inputs["root"].as_str().unwrap_or_default().trim_end_matches('/');
    let read = |file: &str| std::fs::read_to_string(project.join(file)).ok();
    let manifest_file = if directory.is_empty() {
        "pyproject.toml".to_owned()
    } else {
        format!("{directory}/pyproject.toml")
    };
    let manifest = read(&manifest_file).and_then(|text| layout::manifest(&text).ok());
    let requirement = requires::declared(manifest.as_ref(), directory, read)?;
    let repositories: Vec<PathBuf> = [root, project]
        .iter()
        .filter_map(|directory| directory.canonicalize().ok())
        .collect();
    let (shown, reported) = asked(inputs.get("python"), path, &repositories, version)?;
    requires::unmet(&requirement, &shown, &reported)
}

/// The interpreter the extractor runs, as it is shown, and the version it reports: the one `inputs.python` (`named`)
/// names, else the first of the extractor's launchers that reports Python 3. `None` when there is none to ask: one
/// that's missing is reported as a missing program, and one inside `repositories` is refused when the extractor runs,
/// so it isn't run here either.
fn asked(
    named: Option<&Value>,
    path: Option<&str>,
    repositories: &[PathBuf],
    version: impl Fn(&[String]) -> Option<String>,
) -> Option<(String, String)> {
    let prefix = |launcher: &[&str]| -> Option<Vec<String>> {
        let file = interpreter::resolve(launcher[0], path, repositories).ok()?;
        Some(
            std::iter::once(file.to_string_lossy().into_owned())
                .chain(launcher[1..].iter().map(|part| (*part).to_owned()))
                .collect(),
        )
    };
    if let Some(named) = named {
        let program = named.as_str()?;
        return Some((program.to_owned(), version(&prefix(&[program])?)?));
    }
    interpreter::DEFAULT_LAUNCHERS.iter().find_map(|launcher| {
        let prefix = prefix(launcher)?;
        let reported = version(&prefix).filter(|reported| reported.starts_with("Python 3."))?;
        Some((prefix.join(" "), reported))
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use std::path::Path;

    /// [`super::unmet`] of a project that is its own checkout, with `PATH` `path`, every interpreter reporting `version`.
    fn unmet(project: &Path, definition: &serde_json::Value, path: Option<&str>, version: &str) -> Option<String> {
        super::unmet(project, project, definition, path, |_| Some(version.to_owned()))
    }

    #[test]
    fn an_interpreter_older_than_the_project_requires_is_a_need_naming_the_input() {
        let project = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(project.path().join("backend")).unwrap();
        std::fs::write(
            project.path().join("backend/pyproject.toml"),
            "[project]\nname = \"app\"\nrequires-python = \">=3.14,<4.0\"\n",
        )
        .unwrap();
        let python = std::env::current_exe().unwrap().display().to_string();
        let api = json!({"extractor": "python-public-api", "inputs": {"root": "backend", "python": python}});
        let found = unmet(project.path(), &api, None, "Python 3.12.3").unwrap();
        assert!(
            found.starts_with("backend/pyproject.toml requires Python >=3.14,<4.0, but "),
            "{found}"
        );
        assert!(found.contains("is Python 3.12"), "{found}");
        assert!(found.contains("install Python 3.14 or newer and set inputs.python"), "{found}");
        assert_eq!(unmet(project.path(), &api, None, "Python 3.14.0"), None);
        // A project that requires nothing, and other extractors, need nothing.
        let root = json!({"extractor": "python-public-api", "inputs": {"python": python}});
        assert_eq!(unmet(project.path(), &root, None, "Python 3.9.0"), None);
        let deps = json!({"extractor": "python-dependencies", "inputs": {"root": "backend", "python": python}});
        assert_eq!(unmet(project.path(), &deps, None, "Python 3.9.0"), None);
    }

    #[test]
    fn an_interpreter_inside_the_checkout_is_never_asked() {
        let checkout = tempfile::tempdir().unwrap();
        let tools = tempfile::tempdir().unwrap();
        std::fs::write(checkout.path().join("pyproject.toml"), "[project]\nrequires-python = \">=3.14\"\n").unwrap();
        std::fs::create_dir_all(checkout.path().join("bin")).unwrap();
        let owned = checkout.path().join("bin/python3");
        std::fs::write(&owned, "").unwrap();
        std::fs::write(tools.path().join("python3"), "").unwrap();
        let asked = std::cell::RefCell::new(Vec::new());
        let version = |prefix: &[String]| {
            asked.borrow_mut().push(prefix[0].clone());
            Some("Python 3.12.3".to_owned())
        };
        let named = json!({"extractor": "python-public-api", "inputs": {"python": owned.display().to_string()}});
        let default = json!({"extractor": "python-public-api", "inputs": {}});
        let only = std::env::join_paths([checkout.path().join("bin")]).unwrap();
        // Named by its path, or the only one on PATH, the checkout's own isn't run.
        assert_eq!(super::unmet(checkout.path(), checkout.path(), &named, None, version), None);
        assert_eq!(
            super::unmet(checkout.path(), checkout.path(), &default, only.to_str(), version),
            None
        );
        assert!(asked.borrow().is_empty(), "{:?}", asked.borrow());
        // Behind one outside it on PATH, it is passed over for that one.
        let both = std::env::join_paths([checkout.path().join("bin"), tools.path().to_owned()]).unwrap();
        assert!(super::unmet(checkout.path(), checkout.path(), &default, both.to_str(), version).is_some());
        assert_eq!(*asked.borrow(), [tools.path().join("python3").display().to_string()]);
    }
}
