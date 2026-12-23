//! `python-dependencies` proposals. A project whose root holds a `pyproject.toml`, a lockfile or requirements files, or a
//! `setup.py` or `setup.cfg` that lists dependencies, gets the extractor's one proposal, which reads the root. Otherwise
//! each top-most directory holding a `pyproject.toml` or a lockfile (a workspace's members are under it) is proposed
//! with `inputs.root`, at most [`MOST`] of them, by path.

use serde_json::{Value, json};
use std::path::Path;

use super::policies::{Outcome, Policy};
use super::{candidate, slug};

pub(super) const EXTRACTOR: &str = "python-dependencies";

/// Proposed per nested project ([`candidates`]), or the template's for the root's.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .detect(|scan, matched| setuptools(scan.root, matched))
    .propose(|scan, matched| Outcome::or_template(candidates(scan.descriptor, &matched, scan.authored), matched))];

/// Nested Python projects proposed at most.
const MOST: usize = 8;

/// Files that make their directory a Python project root.
const ROOTS: [&str; 4] = ["pyproject.toml", "uv.lock", "poetry.lock", "pdm.lock"];

/// setuptools' files, detected at the root, which hold what the extractor reads only when they list dependencies.
const SETUPTOOLS: [&str; 2] = ["setup.py", "setup.cfg"];

/// The largest root manifest or setuptools file read: they are a few kilobytes, and each is read whole.
const MAX_SETUP: u64 = 4 * 1024 * 1024;

/// The detected files of `matched`, the root's `setup.py` and `setup.cfg` only when they list dependencies or extras,
/// read or not (a value `setup.py` computes is proposed with its limitation), as the extractor reads them: never run.
fn setuptools<'a>(root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    if !matched.iter().any(|(_, file)| SETUPTOOLS.contains(&file.as_str())) {
        return matched;
    }
    let project = crate::project::directory(root);
    let read = |file: &str| Ok(super::files::whole(&project, file, MAX_SETUP));
    let lists = projections_extractor_catalog::candidacy::python_setuptools_dependencies(&read).unwrap_or(false);
    matched
        .into_iter()
        .filter(|(_, file)| lists || !SETUPTOOLS.contains(&file.as_str()))
        .collect()
}

/// The proposals from the detected files `matched` (pattern, file); `None` for another extractor, or when the root is a
/// Python project, which the extractor's own proposal reads.
pub(super) fn candidates(descriptor: &Value, matched: &[(&str, &String)], authored: &[&Value]) -> Option<Vec<Value>> {
    if descriptor["id"] != EXTRACTOR
        || matched
            .iter()
            .any(|(_, file)| !file.contains('/') || file.starts_with("requirements/"))
    {
        return None;
    }
    let mut directories: Vec<(&str, &str, &String)> = matched
        .iter()
        .filter_map(|(pattern, file)| {
            let (directory, name) = file.rsplit_once('/')?;
            ROOTS.contains(&name).then_some((directory, *pattern, *file))
        })
        .collect();
    directories.sort_by(|a, b| a.0.cmp(b.0));
    directories.dedup_by(|later, earlier| later.0 == earlier.0);
    let top: Vec<(&str, &str, &String)> = directories
        .iter()
        .filter(|(directory, ..)| {
            !directories
                .iter()
                .any(|(other, ..)| other != directory && directory.starts_with(&format!("{other}/")))
        })
        .copied()
        .collect();
    let mut seen = std::collections::BTreeSet::new();
    Some(
        top.iter()
            .take(MOST)
            .map(|(directory, pattern, file)| {
                let id = [slug(directory)]
                    .into_iter()
                    .chain((2..).map(|number| format!("{}-{number}", slug(directory))))
                    .map(|suffix| format!("{EXTRACTOR}-{suffix}"))
                    .find(|id| seen.insert(id.clone()))
                    .unwrap_or_default();
                let mut definition = descriptor["template"].clone();
                definition["id"] = json!(id);
                definition["title"] = json!(format!("{}: {directory}", descriptor["title"].as_str().unwrap_or(EXTRACTOR)));
                definition["inputs"] = json!({"root": directory});
                let adopted = authored
                    .iter()
                    .find(|item| item["id"] == id.as_str() || (item["extractor"] == EXTRACTOR && item["inputs"]["root"] == *directory))
                    .and_then(|item| item["id"].as_str());
                let basis = json!({"pattern": pattern, "count": 1, "examples": [file], "file": file, "projects": top.len()});
                candidate(descriptor, &id, basis, adopted, definition)
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn descriptor() -> Value {
        crate::extractors::catalog()["extractors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == EXTRACTOR)
            .unwrap()
            .clone()
    }

    fn matched(files: &[String]) -> Vec<(&'static str, &String)> {
        files.iter().map(|file| ("**/pyproject.toml", file)).collect()
    }

    #[test]
    fn a_root_project_keeps_the_extractors_own_proposal() {
        let files: Vec<String> = ["pyproject.toml", "uv.lock", "packages/api/pyproject.toml"]
            .map(str::to_owned)
            .into();
        assert!(candidates(&descriptor(), &matched(&files), &[]).is_none());
        let files: Vec<String> = ["requirements.txt"].map(str::to_owned).into();
        assert!(candidates(&descriptor(), &matched(&files), &[]).is_none());
        assert!(candidates(&json!({"id": "cargo-dependencies"}), &[], &[]).is_none());
    }

    #[test]
    fn setuptools_files_are_detected_only_when_they_list_dependencies() {
        let kept = |files: &[(&str, &str)]| -> Vec<String> {
            let root = tempfile::tempdir().unwrap();
            for (file, text) in files {
                std::fs::write(root.path().join(file), text).unwrap();
            }
            let names: Vec<String> = files.iter().map(|(file, _)| (*file).to_owned()).collect();
            let matched: Vec<(&str, &String)> = names.iter().map(|file| (file.as_str(), file)).collect();
            setuptools(root.path(), matched).into_iter().map(|(_, file)| file.clone()).collect()
        };
        let setup = |arguments: &str| format!("from setuptools import setup\nsetup(name='demo'{arguments})\n");
        for (case, files) in [
            ("a literal", vec![("setup.py", setup(", install_requires=['invoke>=2.0']"))]),
            (
                "a name bound to a literal",
                vec![(
                    "setup.py",
                    format!("REQUIRES = ['invoke']\n{}", setup(", install_requires=REQUIRES")),
                )],
            ),
            ("a computed value", vec![("setup.py", setup(", install_requires=load()"))]),
            ("extras alone", vec![("setup.py", setup(", extras_require={'cli': ['click']}"))]),
            (
                "setup.cfg",
                vec![("setup.cfg", "[options]\ninstall_requires =\n    invoke\n".to_owned())],
            ),
            (
                "a file directive",
                vec![("setup.cfg", "[options]\ninstall_requires = file: requirements.in\n".to_owned())],
            ),
        ] {
            let names: Vec<&str> = files.iter().map(|(file, _)| *file).collect();
            let files: Vec<(&str, &str)> = files.iter().map(|(file, text)| (*file, text.as_str())).collect();
            assert_eq!(kept(&files), names, "{case}");
        }
        for (case, files) in [
            ("no dependencies", vec![("setup.py", setup(""))]),
            ("an empty list", vec![("setup.py", setup(", install_requires=[]"))]),
            ("only ** arguments", vec![("setup.py", setup(", **metadata"))]),
            ("no setup() call", vec![("setup.py", "import build\nbuild.run()\n".to_owned())]),
            ("metadata only", vec![("setup.cfg", "[metadata]\nname = demo\n".to_owned())]),
        ] {
            let files: Vec<(&str, &str)> = files.iter().map(|(file, text)| (*file, text.as_str())).collect();
            assert!(kept(&files).is_empty(), "{case}");
        }
        // A pyproject.toml is proposed whatever setuptools declares; a static [project] makes setuptools' lists ignored.
        let pyproject = "[project]\nname = \"demo\"\n";
        let files = [
            ("pyproject.toml", pyproject),
            ("setup.py", "from setuptools import setup\nsetup(install_requires=['x'])\n"),
        ];
        assert_eq!(kept(&files), ["pyproject.toml"]);
    }

    #[test]
    fn nested_projects_are_proposed_at_their_top_most_directories() {
        let files: Vec<String> = [
            "backend/pyproject.toml",
            "backend/uv.lock",
            "backend/packages/api/pyproject.toml",
            "services/worker/poetry.lock",
            "services/worker/pyproject.toml",
        ]
        .map(str::to_owned)
        .into();
        let adopted = json!({"id": "worker-deps", "extractor": EXTRACTOR, "inputs": {"root": "services/worker"}});
        let found = candidates(&descriptor(), &matched(&files), &[&adopted]).unwrap();
        let summary: Vec<(&str, &Value, &Value)> = found
            .iter()
            .map(|c| (c["id"].as_str().unwrap(), &c["definition"]["inputs"]["root"], &c["adopted"]))
            .collect();
        assert_eq!(
            summary,
            [
                ("python-dependencies-backend", &json!("backend"), &Value::Null),
                (
                    "python-dependencies-services-worker",
                    &json!("services/worker"),
                    &json!("worker-deps")
                ),
            ]
        );
        assert_eq!(found[0]["definition"]["title"], "Python dependencies: backend");
        assert_eq!(found[0]["requiresTrust"], false);
    }
}
