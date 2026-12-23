//! What setuptools declares outside `pyproject.toml`, read without running anything: `setup.cfg`'s `[metadata] name`,
//! `[options] python_requires` and `install_requires`, and `[options.extras_require]`, the same keywords passed to
//! `setup()` in `setup.py` as literals (or, for `install_requires` and `extras_require`, as a module-level name bound
//! exactly once to one), and the files a `file:` directive names (in `setup.cfg`, or `[tool.setuptools.dynamic]`).
//! `setup.py` is tokenized, never run, so a value it computes isn't read: [`Setuptools::unread`] says where.

use crate::graph::Project;
use crate::model::{DEPENDENCIES, Declaration, OPTIONAL};
use crate::pyproject::{Manifest, declares, dependency};
use crate::requirement::normalize;
use anyhow::Result;
pub use packages::Packages;
use projections_extractor_sdk::Diagnostic;
use serde_json::json;
use setup_py::{Argument, extras_table, strings, text};
use sources::{Item, Sources, evidenced};

mod bindings;
mod packages;
mod setup_cfg;
mod setup_py;
mod sources;
#[cfg(test)]
mod tests;
mod tokens;

/// setuptools' declarative configuration.
pub const SETUP_CFG: &str = "setup.cfg";
/// setuptools' setup script.
pub const SETUP_PY: &str = "setup.py";
/// The root manifest setuptools reads `[project]` and `[tool.setuptools.dynamic]` from.
const PYPROJECT: &str = "pyproject.toml";

/// What a project's setuptools configuration declares.
#[derive(Debug, Default)]
pub struct Setuptools {
    /// The project's name, as written, where `[project]` doesn't name it and `setup.py` or `setup.cfg` passes it as a
    /// literal, so the project has the ID `[project] name` would give it.
    pub name: Option<String>,
    /// The project's `python_requires`, where `[project]` doesn't declare `requires-python` (or lists it in `dynamic`)
    /// and `setup.py` or `setup.cfg` passes it as a literal.
    pub requires_python: Option<String>,
    /// The dependencies and extras it declares where they can be read without running anything.
    pub declarations: Vec<Declaration>,
    /// Whether it declares the project's dependencies or extras at all, read or not.
    pub declares: bool,
    /// Whether it names dependencies or extras it can't read: a value `setup.py` computes, or a `file:` directive whose
    /// file isn't read.
    pub declares_unread: bool,
    /// What it declares that isn't read, each located where it is declared, its message a sentence the extraction's
    /// limitations can say.
    pub unread: Vec<Diagnostic>,
}

/// Which of the project's dependency lists setuptools takes from outside `[project]`: all of them without a `[project]`
/// table, else only those its `dynamic` names (PEP 621), so `install_requires` beside a static `[project]` is ignored,
/// as setuptools ignores it. `None` for a Poetry project without `[project]`, which declares them in `[tool.poetry]`.
fn outside(manifest: Option<&Manifest>) -> Option<(bool, bool)> {
    let Some(document) = manifest.map(|manifest| &manifest.document) else {
        return Some((true, true));
    };
    let Some(project) = document.get("project") else {
        return document["tool"].get("poetry").is_none().then_some((true, true));
    };
    let dynamic = |key: &str| {
        project["dynamic"]
            .as_array()
            .is_some_and(|keys| keys.iter().any(|item| item.as_str() == Some(key)))
    };
    Some((dynamic("dependencies"), dynamic("optional-dependencies")))
}

/// Which of the project's name and `requires-python` setuptools takes from outside `[project]`: both without a
/// `[project]` table (and not for a Poetry project, which names itself in `[tool.poetry]`), else only `requires-python`,
/// when `dynamic` lists it. `[project]` always names the project.
fn metadata_outside(manifest: Option<&Manifest>) -> (bool, bool) {
    let Some(document) = manifest.map(|manifest| &manifest.document) else {
        return (true, true);
    };
    let Some(project) = document.get("project") else {
        let outside = document["tool"].get("poetry").is_none();
        return (outside, outside);
    };
    let dynamic = project["dynamic"]
        .as_array()
        .is_some_and(|keys| keys.iter().any(|item| item.as_str() == Some("requires-python")));
    (false, dynamic)
}

/// The value setuptools takes for a metadata keyword: `setup.py`'s literal, unless it passes none or an empty one,
/// which setuptools fills from `setup.cfg`'s. `None` when `setup.py` computes it, or neither passes it.
fn metadata(py: Option<&Argument>, cfg: Option<&setup_cfg::CfgValue>) -> Option<String> {
    let from_cfg = || cfg.and_then(setup_cfg::CfgValue::text).map(str::to_owned);
    let Some(argument) = py else {
        return from_cfg();
    };
    match argument.value.as_ref().and_then(text) {
        Some(value) if value.trim().is_empty() => from_cfg(),
        value => value.map(str::to_owned),
    }
}

/// What the project in `base` (empty for the repository's root, else ending in `/`) declares through setuptools,
/// beside its root `manifest`. `read` reads a repository file, `None` when the revision doesn't have it.
pub fn read(manifest: Option<&Manifest>, base: &str, read: &dyn Fn(&str) -> Result<Option<String>>) -> Result<Setuptools> {
    let mut setuptools = Setuptools::default();
    let Some((dependencies, extras)) = outside(manifest) else {
        return Ok(setuptools);
    };
    let sources = Sources::read(manifest, base, read)?;
    let py = sources.py.as_ref();
    let (name, requires_python) = metadata_outside(manifest);
    if name {
        setuptools.name = metadata(py.and_then(|py| py.name.as_ref()), sources.cfg.name.as_ref());
    }
    if requires_python {
        setuptools.requires_python = metadata(py.and_then(|py| py.python_requires.as_ref()), sources.cfg.python_requires.as_ref());
    }
    let mut missing = vec![];
    if !dependencies {
        let ignored = py.and_then(|py| py.install_requires.as_ref()).map(|argument| argument.line);
        setuptools.ignored(
            &sources,
            "install_requires",
            "dependencies",
            ignored,
            sources.cfg.install_requires.as_ref(),
        );
    } else if !setuptools.dependencies(&sources)? {
        missing.push("install_requires");
    }
    if !extras {
        let ignored = py.and_then(|py| py.extras_require.as_ref()).map(|argument| argument.line);
        let cfg = sources.cfg.extras_require.first().map(|(_, value)| value);
        setuptools.ignored(&sources, "extras_require", "optional-dependencies", ignored, cfg);
    } else if !setuptools.extras(&sources)? {
        missing.push("extras_require");
    }
    setuptools.unreadable_call(&sources, &missing);
    setuptools.declares |= missing.len() < usize::from(dependencies) + usize::from(extras);
    Ok(setuptools)
}

impl Setuptools {
    /// Reads the project's dependencies from the first source setuptools takes them from: `[tool.setuptools.dynamic]`,
    /// `setup.py`'s `install_requires` (unless it is empty, which setuptools fills from `setup.cfg`), then `setup.cfg`.
    /// Whether one declares them.
    fn dependencies(&mut self, sources: &Sources) -> Result<bool> {
        if let Some(directive) = sources.dynamic("dependencies") {
            let items = self.directive(directive, sources, "tool.setuptools.dynamic.dependencies")?;
            self.declare(items, DEPENDENCIES, None, None);
            return Ok(true);
        }
        let cfg = sources.cfg.install_requires.as_ref();
        if let Some(argument) = sources.py.as_ref().and_then(|py| py.install_requires.as_ref()) {
            match argument.value.as_ref().and_then(strings) {
                Some(items) if items.is_empty() && cfg.is_some() => {}
                Some(items) => {
                    self.declare(evidenced(&sources.py_path, items), DEPENDENCIES, None, None);
                    return Ok(true);
                }
                None => {
                    self.declares_unread = true;
                    self.unread
                        .push(sources::computed(&sources.py_path, "install_requires", argument.line));
                    return Ok(true);
                }
            }
        }
        let Some(value) = cfg else {
            return Ok(false);
        };
        let items = self.cfg_list(value, sources)?;
        self.declare(items, DEPENDENCIES, None, None);
        Ok(true)
    }

    /// Reads the project's extras as [`Setuptools::dependencies`] reads its dependencies. An `extras_require` key
    /// `extra:marker` adds the marker, and `:marker` declares dependencies under it.
    fn extras(&mut self, sources: &Sources) -> Result<bool> {
        if let Some(table) = sources.dynamic("optional-dependencies") {
            for (extra, directive) in table.as_object().into_iter().flatten() {
                let label = format!("tool.setuptools.dynamic.optional-dependencies.{extra}");
                let items = self.directive(directive, sources, &label)?;
                self.declare(items, OPTIONAL, Some(extra), None);
            }
            return Ok(true);
        }
        let cfg = &sources.cfg.extras_require;
        if let Some(argument) = sources.py.as_ref().and_then(|py| py.extras_require.as_ref()) {
            match argument.value.as_ref().and_then(extras_table) {
                Some(table) if table.is_empty() && !cfg.is_empty() => {}
                Some(table) => {
                    for (key, items) in table {
                        let (extra, marker) = key.split_once(':').unwrap_or((key.as_str(), ""));
                        let marker = Some(marker.trim()).filter(|marker| !marker.is_empty());
                        let extra = Some(extra.trim()).filter(|extra| !extra.is_empty());
                        let kind = if extra.is_some() { OPTIONAL } else { DEPENDENCIES };
                        self.declare(evidenced(&sources.py_path, items), kind, extra, marker);
                    }
                    return Ok(true);
                }
                None => {
                    self.declares_unread = true;
                    self.unread
                        .push(sources::computed(&sources.py_path, "extras_require", argument.line));
                    return Ok(true);
                }
            }
        }
        for (extra, value) in cfg {
            let items = self.cfg_list(value, sources)?;
            self.declare(items, OPTIONAL, Some(extra), None);
        }
        Ok(!cfg.is_empty())
    }

    /// Says why `setup.py` may pass the `missing` keywords no source declares, unread: through `**`, or from a
    /// `setup()` call this extractor can't find.
    fn unreadable_call(&mut self, sources: &Sources, missing: &[&str]) {
        let Some(py) = sources.py.as_ref().filter(|_| !missing.is_empty()) else {
            return;
        };
        let keys = missing.join(" or ");
        let diagnostic = match py.splat {
            Some(line) => sources::splatted(&sources.py_path, &keys, line),
            None if !py.called => sources::uncalled(&sources.py_path, &keys),
            None => return,
        };
        self.declares = true;
        self.unread.push(diagnostic);
    }

    /// Says that setuptools ignores `key` where `setup.py` (at `py`) or `setup.cfg` (`cfg`) declares it: `[project]`
    /// doesn't list `field` in `dynamic`.
    fn ignored(&mut self, sources: &Sources, key: &str, field: &str, py: Option<usize>, cfg: Option<&setup_cfg::CfgValue>) {
        let located = py
            .map(|line| (sources.py_path.clone(), line))
            .or_else(|| cfg.map(|value| (sources.cfg_path.clone(), value.line)));
        if let Some((file, line)) = located {
            self.declares = true;
            self.unread.push(sources::static_project(sources, key, field, &file, line));
        }
    }

    /// Puts its declarations, name and `requires_python` in the root project of `projects`, adding one where a uv
    /// workspace's root declares nothing in its manifest but setuptools names it or declares dependencies for it.
    pub fn apply(&mut self, projects: &mut Vec<Project>) {
        let root = projects.first().is_some_and(|project| project.directory.is_empty());
        if !root && (self.name.is_some() || !self.declarations.is_empty()) {
            projects.insert(0, Project::default());
        } else if !root {
            return;
        }
        let project = &mut projects[0];
        if let Some(name) = self.name.take().filter(|_| project.name.is_none()) {
            project.name = Some(normalize(&name));
            project.label = Some(name);
        }
        if project.requires_python.is_none() {
            project.requires_python = self.requires_python.take();
        }
        project.declarations.append(&mut self.declarations);
    }

    /// Whether it lists any dependency or extra for the project, read or not: one it reads, a value `setup.py` computes,
    /// or a `file:` directive whose file isn't read. Not an empty list, nor a `**` argument or a `setup.py` without a
    /// `setup()` call this extractor can read, which may pass nothing.
    pub fn lists_dependencies(&self) -> bool {
        !self.declarations.is_empty() || self.declares_unread
    }

    /// Whether anything declares the dependencies of `projects` where this extractor reads them, beside a lockfile or
    /// requirements files: it, a project's declarations, or a manifest's dependency tables, empty or not.
    pub fn declared(&self, projects: &[Project]) -> bool {
        self.declares
            || projects
                .iter()
                .any(|project| !project.declarations.is_empty() || project.document.as_ref().is_some_and(declares))
    }

    /// Declares each of `items` that names a package as `kind`, for `extra`, under `marker` too.
    fn declare(&mut self, items: Vec<Item>, kind: &'static str, extra: Option<&str>, marker: Option<&str>) {
        for item in items {
            let Some(mut dependency) = dependency(&item.text) else {
                continue;
            };
            if let Some(marker) = marker {
                dependency.marker = Some(match dependency.marker {
                    Some(own) => format!("({marker}) and ({own})"),
                    None => marker.to_owned(),
                });
            }
            self.declarations.push(Declaration {
                kind,
                group: extra.map(normalize),
                file: None,
                dependency,
                pinned: None,
                evidence: json!([{"kind":"manifest","source":item.file,"location":{"line":item.line}}]),
            });
        }
    }
}

/// Whether the setuptools files at the repository's root list any dependency or extra
/// ([`Setuptools::lists_dependencies`]) beside its root `pyproject.toml`, if any: what `projections explore` proposes this
/// extractor for when the root has neither a lockfile nor requirements files. A `pyproject.toml` that isn't TOML is
/// left out, as its own proposal reports it. `read` reads a repository file, `None` when the revision doesn't have it.
pub fn lists_dependencies(file: &dyn Fn(&str) -> Result<Option<String>>) -> Result<bool> {
    let manifest = file(PYPROJECT)?.and_then(|text| {
        Some(Manifest {
            document: crate::lockfile::toml(&text, PYPROJECT).ok()?,
            path: PYPROJECT.to_owned(),
        })
    });
    Ok(read(manifest.as_ref(), "", file)?.lists_dependencies())
}

/// The `packages` `setup.py`'s `text` passes to its `setup()` call, with the line of the keyword, read from its tokens
/// without running it: `None` when it passes none (or an empty list), or calls no `setup()` this reader finds.
pub fn packages(text: &str) -> Option<(usize, Packages)> {
    setup_py::setup_py(text).packages
}

/// A requirement line without its comment: a `#` at its start, or after whitespace (a URL's `#egg=` fragment stays).
pub(super) fn without_comment(text: &str) -> &str {
    let text = text.trim();
    if text.starts_with('#') {
        return "";
    }
    match text.find(" #").or_else(|| text.find("\t#")) {
        Some(at) => text[..at].trim_end(),
        None => text,
    }
}
