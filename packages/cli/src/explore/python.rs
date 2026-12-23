//! `python-dependencies` proposals. A project whose root holds a `pyproject.toml`, a lockfile or requirements files, or a
//! `setup.py` or `setup.cfg` that lists dependencies, gets the extractor's one proposal, which reads the root. Otherwise
//! each top-most directory holding a `pyproject.toml` or a lockfile (a workspace's members are under it) is proposed
//! with `inputs.root`, at most [`PROJECTS_PROPOSED_AT_MOST`](super::constants::PROJECTS_PROPOSED_AT_MOST), those
//! most likely published first ([`rank`]: outside test, fixture, example, docs and vendored directories, named by their
//! `pyproject.toml`, shallower, tracking a lockfile), the rest listed as not proposed with where they ranked.

use projections_extractor_catalog::candidacy::python_public_api as layout;
use serde_json::{Value, json};
use std::path::Path;

use super::policies::{Outcome, Policy};
use super::{candidate, rank, slug};

pub(super) const EXTRACTOR: &str = "python-dependencies";

/// Proposed per nested project ([`candidates`]), or the template's for the root's.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .detect(|scan, matched| setuptools(scan.root, matched))
    .propose(|scan, matched| Outcome::or_template(candidates(scan.root, scan.descriptor, &matched, scan.authored), matched))];

/// The nested projects proposed, each with `inputs.root`.
const CAP: rank::Cap = rank::projects("project", "root");

/// The manifest that makes its directory a Python project root, and names the project.
const MANIFEST: &str = "pyproject.toml";

/// The lockfiles that make their directory a Python project root.
const LOCKFILES: [&str; 3] = ["uv.lock", "poetry.lock", "pdm.lock"];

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

/// A nested Python project [`candidates`] found: its directory, the pattern and file that found it (its first project
/// file by path), and whether it has a lockfile.
struct Found<'a> {
    directory: &'a str,
    pattern: &'a str,
    file: &'a String,
    locked: bool,
}

/// The proposals from the detected files `matched` (pattern, file) in the repository at `root`, and the nested
/// projects past the cap marked not proposed; `None` for another extractor, or when the root is a Python project,
/// which the extractor's own proposal reads.
pub(super) fn candidates(root: &Path, descriptor: &Value, matched: &[(&str, &String)], authored: &[&Value]) -> Option<Vec<Value>> {
    if descriptor["id"] != EXTRACTOR
        || matched
            .iter()
            .any(|(_, file)| !file.contains('/') || file.starts_with("requirements/"))
    {
        return None;
    }
    let mut files: Vec<(&str, &str, &str, &String)> = matched
        .iter()
        .filter_map(|(pattern, file)| {
            let (directory, name) = file.rsplit_once('/')?;
            (name == MANIFEST || LOCKFILES.contains(&name)).then_some((directory, name, *pattern, *file))
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(b.0).then(a.3.cmp(b.3)));
    let mut directories: Vec<Found> = Vec::new();
    for (directory, name, pattern, file) in files {
        if directories.last().is_none_or(|found| found.directory != directory) {
            directories.push(Found {
                directory,
                pattern,
                file,
                locked: false,
            });
        }
        if let Some(found) = directories.last_mut() {
            found.locked |= name != MANIFEST;
        }
    }
    let top: Vec<&Found> = directories
        .iter()
        .filter(|found| {
            !directories
                .iter()
                .any(|other| other.directory != found.directory && found.directory.starts_with(&format!("{}/", other.directory)))
        })
        .collect();
    // IDs in path order, before ranking, so a project's ID doesn't depend on which others are proposed.
    let mut seen = std::collections::BTreeSet::new();
    let ids: Vec<String> = top
        .iter()
        .map(|found| {
            [slug(found.directory)]
                .into_iter()
                .chain((2..).map(|number| format!("{}-{number}", slug(found.directory))))
                .map(|suffix| format!("{EXTRACTOR}-{suffix}"))
                .find(|id| seen.insert(id.clone()))
                .unwrap_or_default()
        })
        .collect();
    let project = crate::project::directory(root);
    let ranked: Vec<rank::Project> = top
        .iter()
        .map(|found| rank::Project {
            directory: found.directory,
            name: name(&project, found.directory),
            size: rank::Size::Lockfile(found.locked),
            input: found.directory,
        })
        .collect();
    let proposals = rank::capped(&ranked, &CAP).into_iter().map(|(index, past_the_cap)| {
        let (found, id) = (top[index], &ids[index]);
        if let Some(reason) = past_the_cap {
            return super::not_proposed::entry(id, EXTRACTOR, found.directory, &reason);
        }
        let mut definition = descriptor["template"].clone();
        definition["id"] = json!(id);
        definition["title"] = json!(format!(
            "{}: {}",
            descriptor["title"].as_str().unwrap_or(EXTRACTOR),
            found.directory
        ));
        definition["inputs"] = json!({"root": found.directory});
        let adopted = authored
            .iter()
            .find(|item| item["id"] == id.as_str() || (item["extractor"] == EXTRACTOR && item["inputs"]["root"] == found.directory))
            .and_then(|item| item["id"].as_str());
        let basis = json!({"pattern": found.pattern, "count": 1, "examples": [found.file], "file": found.file, "projects": top.len()});
        candidate(descriptor, id, basis, adopted, definition)
    });
    Some(proposals.collect())
}

/// The project its `pyproject.toml` in `directory` names (`[project] name`, else Poetry's `[tool.poetry] name`), if
/// it names one.
fn name(project: &Path, directory: &str) -> Option<String> {
    let text = super::files::whole(project, &format!("{directory}/{MANIFEST}"), MAX_SETUP)?;
    let manifest = layout::manifest(&text).ok()?;
    [&manifest["project"]["name"], &manifest["tool"]["poetry"]["name"]]
        .into_iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .find(|name| !name.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::super::constants::PROJECTS_PROPOSED_AT_MOST;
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
        assert!(candidates(Path::new("."), &descriptor(), &matched(&files), &[]).is_none());
        let files: Vec<String> = ["requirements.txt"].map(str::to_owned).into();
        assert!(candidates(Path::new("."), &descriptor(), &matched(&files), &[]).is_none());
        assert!(candidates(Path::new("."), &json!({"id": "cargo-dependencies"}), &[], &[]).is_none());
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
        let found = candidates(Path::new("."), &descriptor(), &matched(&files), &[&adopted]).unwrap();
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

    #[test]
    fn nested_projects_past_the_cap_are_ranked_and_listed_as_not_proposed() {
        // Eight projects that sort before the published SDK, which tracks a lockfile: the SDK is proposed, and the
        // project ranked past the cap is listed as not proposed, never dropped.
        let root = tempfile::tempdir().unwrap();
        let mut files: Vec<String> = Vec::new();
        for index in 1..=PROJECTS_PROPOSED_AT_MOST {
            let directory = format!("aa/a{index}");
            std::fs::create_dir_all(root.path().join(&directory)).unwrap();
            std::fs::write(
                root.path().join(&directory).join(MANIFEST),
                format!("[project]\nname = \"a{index}\"\n"),
            )
            .unwrap();
            files.push(format!("{directory}/{MANIFEST}"));
        }
        std::fs::create_dir_all(root.path().join("sdk/python")).unwrap();
        std::fs::write(root.path().join("sdk/python").join(MANIFEST), "[project]\nname = \"acme\"\n").unwrap();
        std::fs::write(root.path().join("sdk/python/uv.lock"), "version = 1\n").unwrap();
        files.extend(["sdk/python/pyproject.toml".to_owned(), "sdk/python/uv.lock".to_owned()]);
        let found = candidates(root.path(), &descriptor(), &matched(&files), &[]).unwrap();
        let (proposed, left) = super::super::not_proposed::split(found);
        let ids: Vec<&str> = proposed.iter().map(|c| c["id"].as_str().unwrap()).collect();
        assert_eq!(ids.len(), PROJECTS_PROPOSED_AT_MOST);
        assert_eq!(ids[0], "python-dependencies-sdk-python");
        assert_eq!(proposed[0]["definition"]["inputs"], json!({"root": "sdk/python"}));
        let last = format!("aa/a{PROJECTS_PROPOSED_AT_MOST}");
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(
            left[0]["projection"],
            format!("python-dependencies-aa-a{PROJECTS_PROPOSED_AT_MOST}")
        );
        assert_eq!(left[0]["extractor"], EXTRACTOR);
        assert_eq!(left[0]["project"], last.as_str());
        let reason = left[0]["reason"].as_str().unwrap();
        assert!(
            reason.starts_with(&format!(
                "a project past the {PROJECTS_PROPOSED_AT_MOST} below the root explore proposes, ranked 9 of 9 (named \"a{PROJECTS_PROPOSED_AT_MOST}\", 2 directories deep, tracks no lockfile)"
            )),
            "{reason}"
        );
        assert!(
            reason.ends_with(&format!("write its definition by hand, with inputs.root {last:?}")),
            "{reason}"
        );
    }
}
