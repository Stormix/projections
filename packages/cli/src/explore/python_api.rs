//! `python-public-api` proposals: one for each Python library the repository holds. A `pyproject.toml` describes a
//! library when it declares a distribution (PEP 621's `[project]`) and publishes a package people import, which the
//! extractor's own rules find ([`layout::locate`]: the build backend's configuration, else the package named after the
//! project in `src/` or beside it). An application's `pyproject.toml` (a Django site, a service, a script) declares a
//! project but publishes no importable package, so its public API would always be empty: it isn't proposed, and is
//! listed as not proposed with the reason. So is a setuptools project whose packages only its `setup.py` lists
//! (`packages=find_packages()`), which the extractor doesn't read: its reason says so. A `pyproject.toml` that only
//! configures tools (`[tool.ruff]`) describes no project and is passed over.
//!
//! The root project's proposal is the extractor's own (`python-public-api`, reading the root); each library below the
//! root gets one with `inputs.root`, at most
//! [`LIBRARIES_PROPOSED_AT_MOST`](super::constants::LIBRARIES_PROPOSED_AT_MOST), those most likely published first
//! ([`rank`]), the rest listed as not proposed with where they ranked. Each proposal says why it is a library in
//! `basis.reason`.

use projections_extractor_catalog::candidacy::{
    SetupPyPackages, python_public_api as layout, python_public_api_modules, setup_py_packages,
};
use serde_json::{Value, json};
use std::path::Path;

use super::constants::MAX_SETUP;
use super::policies::{Outcome, Policy};
use super::{candidate, rank, slug};

pub(super) const EXTRACTOR: &str = "python-public-api";

/// Proposed per published project ([`candidates`]).
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).propose(|scan, matched| {
    let found = candidates(scan.root, scan.descriptor, &matched, scan.listing.files, scan.authored);
    Outcome::or_template(found, matched)
})];

/// What explore makes of one `pyproject.toml`.
enum Project {
    /// A library: it publishes these packages.
    Library(Vec<layout::Package>),
    /// It declares a distribution but publishes no package to import that these rules find. `setuptools`: whether
    /// setuptools builds it, running its `setup.py`, which may list some.
    Application { setuptools: bool },
    /// It only configures tools, or can't be read.
    ToolConfiguration,
}

/// The rule for what a `pyproject.toml` at `file` describes, given its `text` and the project's `files`.
fn classify(text: Option<&str>, directory: &str, files: &[String]) -> Project {
    let Some(manifest) = text.and_then(|text| layout::manifest(text).ok()) else {
        return Project::ToolConfiguration;
    };
    if !layout::declares_project(&manifest) {
        return Project::ToolConfiguration;
    }
    match layout::locate(Some(&manifest), &[], directory, files) {
        packages if packages.is_empty() => Project::Application {
            setuptools: layout::built_by_setuptools(&manifest),
        },
        packages => Project::Library(packages),
    }
}

/// The proposals for the detected `pyproject.toml` files `matched` (pattern, file) of the project at `root`, whose
/// `files` hold its sources; `None` for another extractor.
pub(super) fn candidates(
    root: &Path,
    descriptor: &Value,
    matched: &[(&str, &String)],
    files: &[String],
    authored: &[&Value],
) -> Option<Vec<Value>> {
    if descriptor["id"] != EXTRACTOR {
        return None;
    }
    let project = crate::project::directory(root);
    let mut manifests: Vec<(&str, &String)> = matched
        .iter()
        .filter(|(_, file)| file.as_str() == "pyproject.toml" || file.ends_with("/pyproject.toml"))
        .copied()
        .collect();
    // The root first, then by path.
    manifests.sort_by_key(|(_, file)| (file.contains('/'), file.to_string()));
    let mut found = Vec::new();
    let mut nested: Vec<Found> = Vec::new();
    for (pattern, file) in manifests {
        let directory = file.strip_suffix("pyproject.toml").unwrap_or_default().trim_end_matches('/');
        let text = std::fs::read_to_string(project.join(file)).ok();
        let packages = match classify(text.as_deref(), directory, files) {
            Project::ToolConfiguration => continue,
            Project::Application { setuptools } => {
                let script = layout::setup_script(directory);
                let listed = (setuptools && files.binary_search(&script).is_ok())
                    .then(|| super::files::whole(&project, &script, MAX_SETUP))
                    .flatten()
                    .and_then(|text| setup_py_packages(&text));
                let reason = match listed {
                    Some((line, packages)) => setup_py_reason(file, &script, line, &packages),
                    None => application_reason(file),
                };
                found.push(not_proposed(&id_for(directory), directory, &reason));
                continue;
            }
            Project::Library(packages) => packages,
        };
        let library = Found {
            pattern,
            file,
            directory,
            name: name(text.as_deref()),
            packages,
        };
        if directory.is_empty() {
            found.push(library.propose(descriptor, authored));
        } else {
            nested.push(library);
        }
    }
    let ranked: Vec<rank::Project> = nested
        .iter()
        .map(|library| rank::Project {
            directory: library.directory,
            name: library.name.clone(),
            size: rank::Size::SourceFiles(source_files(&library.packages, files)),
            input: library.directory,
        })
        .collect();
    for (index, past_the_cap) in rank::capped(&ranked, &rank::LIBRARIES) {
        let library = &nested[index];
        match past_the_cap {
            None => found.push(library.propose(descriptor, authored)),
            Some(reason) => found.push(not_proposed(&id_for(library.directory), library.directory, &reason)),
        }
    }
    Some(found)
}

/// A library `candidates` found: the pattern that matched its `pyproject.toml`, the file, its directory, the
/// distribution name it declares and the packages it publishes.
struct Found<'a> {
    pattern: &'a str,
    file: &'a String,
    directory: &'a str,
    name: Option<String>,
    packages: Vec<layout::Package>,
}

impl Found<'_> {
    /// Its proposal, adopted by the authored definition with its ID or reading its directory.
    fn propose(&self, descriptor: &Value, authored: &[&Value]) -> Value {
        let Self {
            pattern,
            file,
            directory,
            packages,
            ..
        } = self;
        let id = id_for(directory);
        let mut definition = descriptor["template"].clone();
        definition["id"] = json!(id);
        if !directory.is_empty() {
            definition["title"] = json!(format!("{}: {directory}", descriptor["title"].as_str().unwrap_or(EXTRACTOR)));
            definition["inputs"] = json!({"root": directory});
        }
        let adopted = authored
            .iter()
            .find(|item| {
                item["id"] == id.as_str()
                    || (item["extractor"] == EXTRACTOR && item["inputs"]["root"].as_str().unwrap_or_default() == *directory)
            })
            .and_then(|item| item["id"].as_str());
        let basis = json!({
            "pattern": pattern, "count": 1, "examples": [file], "file": file, "project": directory,
            "reason": library_reason(file, packages),
        });
        candidate(descriptor, &id, basis, adopted, definition)
    }
}

/// The distribution name a `pyproject.toml`'s `text` declares (`[project] name`), if any.
fn name(text: Option<&str>) -> Option<String> {
    let manifest = layout::manifest(text?).ok()?;
    let name = manifest["project"]["name"].as_str()?.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

/// The modules among `files` (sorted) that `packages` publish, as the extractor reads them: a stub in its source's
/// place, and none in a subpackage the build backend doesn't ship.
fn source_files(packages: &[layout::Package], files: &[String]) -> usize {
    packages.iter().map(|package| python_public_api_modules(package, files).len()).sum()
}

fn id_for(directory: &str) -> String {
    if directory.is_empty() {
        EXTRACTOR.to_owned()
    } else {
        format!("{EXTRACTOR}-{}", slug(directory))
    }
}

/// Why a project is proposed: what makes it a library.
fn library_reason(file: &str, packages: &[layout::Package]) -> String {
    let listed: Vec<String> = packages
        .iter()
        .map(|package| format!("`{}` ({})", package.name, package.path))
        .collect();
    format!(
        "a library: {file} declares a [project] and publishes {} {}, found by {}",
        if packages.len() == 1 { "the package" } else { "the packages" },
        listed.join(", "),
        packages[0].found_by
    )
}

/// Why a project that declares a distribution isn't proposed.
fn application_reason(file: &str) -> String {
    format!(
        "an application, not a library: {file} declares a [project] but publishes no package to import (none named after it in src/ or beside it, and no build backend lists one); name its packages in inputs.packages to read one anyway"
    )
}

/// Why a setuptools project whose packages only its `setup.py` (`script`) lists, from `line`, isn't proposed.
fn setup_py_reason(file: &str, script: &str, line: usize, packages: &SetupPyPackages) -> String {
    let passed = match packages {
        SetupPyPackages::Found(function) => format!("packages={function}(…)"),
        SetupPyPackages::Listed(_) => "packages=[…]".to_owned(),
        SetupPyPackages::Computed => "packages it computes".to_owned(),
    };
    format!(
        "a setuptools project whose packages only setup.py lists: {file} lists none, and {script}:{line} passes setup() {passed}, which explore doesn't read yet; name its packages in inputs.packages to read them"
    )
}

/// A project found but not proposed, marked for explore to list apart ([`super::not_proposed::MARK`]).
fn not_proposed(id: &str, directory: &str, reason: &str) -> Value {
    json!({super::not_proposed::MARK: true, "projection": id, "extractor": EXTRACTOR, "project": directory, "reason": reason})
}

#[cfg(test)]
mod tests {
    use super::super::constants::LIBRARIES_PROPOSED_AT_MOST;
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

    /// A project at `root` with `files`, each `(path, text)`; returns its file list.
    fn project(root: &Path, files: &[(&str, &str)]) -> Vec<String> {
        for (path, text) in files {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let mut listed: Vec<String> = files.iter().map(|(path, _)| (*path).to_owned()).collect();
        listed.sort();
        listed
    }

    fn explored(files: &[(&str, &str)], authored: &[&Value]) -> Vec<Value> {
        let root = tempfile::tempdir().unwrap();
        let listed = project(root.path(), files);
        let matched: Vec<(&str, &String)> = listed
            .iter()
            .filter(|file| file.ends_with("pyproject.toml"))
            .map(|file| ("**/pyproject.toml", file))
            .collect();
        candidates(root.path(), &descriptor(), &matched, &listed, authored).unwrap()
    }

    #[test]
    fn a_library_is_proposed_saying_why_and_an_application_is_not() {
        let found = explored(
            &[
                ("pyproject.toml", "[project]\nname = \"Acme-Ledger\"\n"),
                ("src/acme_ledger/__init__.py", ""),
                ("services/site/pyproject.toml", "[project]\nname = \"site\"\n"),
                ("services/site/manage.py", ""),
                ("tools/pyproject.toml", "[tool.ruff]\nline-length = 100\n"),
            ],
            &[],
        );
        assert_eq!(found.len(), 2, "{found:?}");
        assert_eq!(found[0]["id"], EXTRACTOR);
        assert_eq!(found[0]["definition"].get("inputs"), None);
        assert_eq!(found[0]["requiresTrust"], false);
        assert_eq!(
            found[0]["basis"]["reason"],
            "a library: pyproject.toml declares a [project] and publishes the package `acme_ledger` (src/acme_ledger), found by project.name"
        );
        assert_eq!(found[1][super::super::not_proposed::MARK], true);
        assert_eq!(found[1]["project"], "services/site");
        assert!(found[1]["reason"].as_str().unwrap().starts_with("an application, not a library"));
    }

    #[test]
    fn a_setuptools_project_whose_setup_py_finds_its_packages_says_so_and_stays_unproposed() {
        // apache/superset: setuptools builds it, its [project] name isn't a package, and setup.py finds `superset`.
        let backend = "[build-system]\nrequires = [\"setuptools\"]\nbuild-backend = \"setuptools.build_meta\"\n";
        let manifest = format!("{backend}[project]\nname = \"apache_superset\"\ndynamic = [\"version\"]\n");
        let setup =
            "from setuptools import find_packages, setup\n\nsetup(\n    name=\"apache_superset\",\n    packages=find_packages(),\n)\n";
        let hatch = "[build-system]\nbuild-backend = \"hatchling.build\"\n[project]\nname = \"stale\"\n";
        let found = explored(
            &[
                ("pyproject.toml", &manifest),
                ("setup.py", setup),
                ("superset/__init__.py", ""),
                ("tools/stale/pyproject.toml", hatch),
                ("tools/stale/setup.py", setup),
                ("tools/stale/superset/__init__.py", ""),
            ],
            &[],
        );
        let reasons: Vec<(&Value, &str)> = found
            .iter()
            .map(|c| (&c[super::super::not_proposed::MARK], c["reason"].as_str().unwrap_or_default()))
            .collect();
        assert_eq!(
            reasons,
            [
                (
                    &json!(true),
                    "a setuptools project whose packages only setup.py lists: pyproject.toml lists none, and setup.py:5 passes setup() packages=find_packages(…), which explore doesn't read yet; name its packages in inputs.packages to read them"
                ),
                // Hatch builds it, so its setup.py lists nothing.
                (&json!(true), application_reason("tools/stale/pyproject.toml").as_str()),
            ]
        );
    }

    #[test]
    fn libraries_below_the_root_are_proposed_with_their_root_and_adopted_by_it() {
        let adopted = json!({"id": "sdk-api", "extractor": EXTRACTOR, "inputs": {"root": "sdk/python"}});
        let found = explored(
            &[
                (
                    "sdk/python/pyproject.toml",
                    "[project]\nname = \"acme-sdk\"\n[tool.hatch.build.targets.wheel]\npackages = [\"acme\"]\n",
                ),
                ("sdk/python/acme/__init__.py", ""),
                ("plugins/flat/pyproject.toml", "[project]\nname = \"flat\"\n"),
                ("plugins/flat/flat.py", ""),
            ],
            &[&adopted],
        );
        let summary: Vec<(&str, &Value, &Value)> = found
            .iter()
            .map(|c| (c["id"].as_str().unwrap(), &c["definition"]["inputs"]["root"], &c["adopted"]))
            .collect();
        assert_eq!(
            summary,
            [
                ("python-public-api-plugins-flat", &json!("plugins/flat"), &Value::Null),
                ("python-public-api-sdk-python", &json!("sdk/python"), &json!("sdk-api")),
            ]
        );
        assert_eq!(found[0]["definition"]["title"], "Python public API: plugins/flat");
        assert!(
            found[1]["basis"]["reason"]
                .as_str()
                .unwrap()
                .contains("tool.hatch.build.targets.wheel.packages")
        );
    }

    #[test]
    fn libraries_past_the_cap_are_listed_as_not_proposed() {
        let mut files = Vec::new();
        let names: Vec<String> = (0..=LIBRARIES_PROPOSED_AT_MOST).map(|index| format!("plugin{index}")).collect();
        let manifests: Vec<(String, String)> = names
            .iter()
            .map(|name| (format!("plugins/{name}/pyproject.toml"), format!("[project]\nname = \"{name}\"\n")))
            .collect();
        let modules: Vec<String> = names.iter().map(|name| format!("plugins/{name}/{name}.py")).collect();
        for (path, text) in &manifests {
            files.push((path.as_str(), text.as_str()));
        }
        for module in &modules {
            files.push((module.as_str(), ""));
        }
        let found = explored(&files, &[]);
        let proposed = found.iter().filter(|c| c[super::super::not_proposed::MARK] != true).count();
        assert_eq!(proposed, LIBRARIES_PROPOSED_AT_MOST);
        assert!(found.last().unwrap()["reason"].as_str().unwrap().contains("inputs.root"));
    }

    #[test]
    fn the_published_library_is_proposed_before_docs_snippets_and_test_fixtures() {
        // Test fixtures and a docs site's frozen snippet projects sort before the published SDK, and fill the cap.
        let mut directories = vec!["core/viztest/python".to_owned(), "core/viztest/sdks/python".to_owned()];
        directories.extend((0..6).map(|index| format!("docs/versioned_docs/version-0.{index}/snippets/app")));
        directories.push("sdk/python".to_owned());
        let mut owned: Vec<(String, String)> = Vec::new();
        for (index, directory) in directories.iter().enumerate() {
            let name = format!("package{index}");
            owned.push((format!("{directory}/pyproject.toml"), format!("[project]\nname = \"{name}\"\n")));
            owned.push((format!("{directory}/src/{name}/__init__.py"), String::new()));
        }
        owned.push(("sdk/python/src/package8/client.py".to_owned(), String::new()));
        owned.push((
            "apps/site/pyproject.toml".to_owned(),
            "[build-system]\nbuild-backend = \"setuptools.build_meta\"\n[project]\nname = \"site\"\n".to_owned(),
        ));
        owned.push((
            "apps/site/setup.py".to_owned(),
            "from setuptools import find_packages, setup\nsetup(packages=find_packages())\n".to_owned(),
        ));
        let files: Vec<(&str, &str)> = owned.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
        let found = explored(&files, &[]);
        let proposed: Vec<&str> = found
            .iter()
            .filter(|c| c[super::super::not_proposed::MARK] != true)
            .map(|c| c["definition"]["inputs"]["root"].as_str().unwrap())
            .collect();
        assert_eq!(proposed[0], "sdk/python", "{found:?}");
        assert_eq!(proposed.len(), LIBRARIES_PROPOSED_AT_MOST);
        let left: Vec<&Value> = found.iter().filter(|c| c[super::super::not_proposed::MARK] == true).collect();
        assert_eq!(left.len(), 2, "{left:?}");
        let application = left.iter().find(|item| item["project"] == "apps/site").unwrap();
        assert!(
            application["reason"].as_str().unwrap().contains("packages=find_packages(…)"),
            "{application:?}"
        );
        let capped = left
            .iter()
            .find(|item| item["project"] == "docs/versioned_docs/version-0.5/snippets/app")
            .unwrap();
        assert!(
            capped["reason"]
                .as_str()
                .unwrap()
                .starts_with("a library past the 8 below the root explore proposes, ranked 9 of 9 (under docs/, named \"package7\", 5 directories deep, 1 source file)"),
            "{left:?}"
        );
    }
    #[test]
    fn a_library_is_as_large_as_the_modules_the_extractor_reads() {
        // Equally deep and named: seven of three modules, one of a single module, and one of two stubs.
        let mut owned: Vec<(String, String)> = Vec::new();
        for index in 0..7 {
            let name = format!("plugin{index}");
            owned.push((format!("plugins/{name}/pyproject.toml"), format!("[project]\nname = \"{name}\"\n")));
            for module in ["__init__", "a", "b"] {
                owned.push((format!("plugins/{name}/{name}/{module}.py"), String::new()));
            }
        }
        owned.push((
            "plugins/small/pyproject.toml".to_owned(),
            "[project]\nname = \"small\"\n".to_owned(),
        ));
        owned.push(("plugins/small/small.py".to_owned(), String::new()));
        owned.push((
            "plugins/stubs/pyproject.toml".to_owned(),
            "[project]\nname = \"stubs\"\n".to_owned(),
        ));
        owned.push(("plugins/stubs/stubs/__init__.pyi".to_owned(), String::new()));
        owned.push(("plugins/stubs/stubs/client.pyi".to_owned(), String::new()));
        let files: Vec<(&str, &str)> = owned.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
        let found = explored(&files, &[]);
        let left: Vec<&Value> = found.iter().filter(|c| c[super::super::not_proposed::MARK] == true).collect();
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(left[0]["project"], "plugins/small");
        assert!(left[0]["reason"].as_str().unwrap().contains("1 source file)"), "{left:?}");
    }
}
