//! The core of the `python-dependencies` built-in, public so a team composes its own package conventions on top of it
//! rather than fork it: Python projects and the packages their lockfile resolves (`uv.lock`, `poetry.lock`, `pdm.lock`
//! or pinned requirements files), read from the revision's files without Python and without installing anything.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory:
//! [`projects_stage`] ([`STAGE_PROJECTS`]) reads `pyproject.toml` (a uv workspace's members too) and what setuptools
//! declares beside it ([`setuptools::read`]), and chooses the [`Manager`]
//! ([`Options`]), [`lockfile()`] ([`STAGE_LOCKFILE`]) reads its lockfile (or requirements files) and applies what it
//! records the projects declaring, and [`graph_stage`] ([`STAGE_GRAPH`]) draws the projects, the packages and what
//! depends on what. A team's conventions are stages of its own: one before [`STAGE_GRAPH`] can
//! change what was read; one after it can annotate what was drawn, with [`Database::project`] and [`Database::locked`]
//! saying which project or locked package each entity is drawn from. [`main`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_python_packages::{STAGE_GRAPH, Stage, defaults};
//! use serde_json::json;
//!
//! fn main() -> std::process::ExitCode {
//!     // Packages from the company's own index are its own.
//!     let internal = Stage::new("internal-packages", |database| {
//!         let internal: Vec<String> = database
//!             .entities
//!             .iter()
//!             .filter_map(|entity| entity["id"].as_str())
//!             .filter(|id| {
//!                 database
//!                     .locked(id)
//!                     .is_some_and(|package| package.source.as_deref().is_some_and(|source| source.starts_with("https://pypi.example.com/")))
//!             })
//!             .map(str::to_owned)
//!             .collect();
//!         for entity in &mut database.entities {
//!             if entity["id"].as_str().is_some_and(|id| internal.iter().any(|known| known == id)) {
//!                 entity["data"]["internal"] = json!(true);
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_python_packages::main(|options| defaults(options).after(STAGE_GRAPH, [internal]))
//! }
//! ```

mod failure;
mod graph;
mod lockfile;
mod model;
mod options;
mod pipeline;
mod pyproject;
mod requirement;
pub mod setuptools;
mod version;

pub use graph::{Graph, Project, graph};
pub use lockfile::{
    pdm::parse as parse_pdm, poetry::parse as parse_poetry, requirements::parse as parse_requirements, toml, uv::parse as parse_uv,
};
pub use model::{DEPENDENCIES, DEV, Declaration, Dependency, Locked, Lockfile, OPTIONAL};
pub use options::{Options, options};
pub use pipeline::{
    Databases, Pipeline, STAGE_GRAPH, STAGE_LOCKFILE, STAGE_PROJECTS, Stage, defaults, graph_stage, lockfile, projects_stage,
};
pub use pyproject::{Manifest, poetry_dependency};
pub use requirement::{Requirement, marker_extra, normalize, parse as parse_requirement};
pub use version::{compare_versions, compatible_line};

use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic, extraction, fail, glob, repository_path};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::process::ExitCode;

/// The built-in's name, which [`main`] reports its failures under.
pub const EXTRACTOR: &str = "python-dependencies";

/// The lockfiles read, in the order a tie is reported.
pub const LOCKFILES: [&str; 3] = ["uv.lock", "poetry.lock", "pdm.lock"];

/// What stages share: the revision they read, its projects and lockfile, and the entities, relationships and metadata
/// they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// Whether the revision has the project (its manifest, a lockfile or its requirements files), by
    /// [`STAGE_PROJECTS`]: a revision without it has no packages, and its extraction is absent.
    pub present: bool,
    /// `inputs.root` as a prefix of repository paths: empty for the repository's root, else ending in `/`.
    pub base: String,
    /// The root's `pyproject.toml`, by [`STAGE_PROJECTS`].
    pub manifest: Option<Manifest>,
    /// The manager whose files are read, by [`STAGE_PROJECTS`]; none without a lockfile or a configured manager.
    pub manager: Option<Manager>,
    /// The requirements files, by [`STAGE_PROJECTS`].
    pub requirement_files: Vec<String>,
    /// The projects, the root first, by [`STAGE_PROJECTS`]; [`STAGE_LOCKFILE`] applies what the lockfile records them
    /// declaring.
    pub projects: Vec<Project>,
    /// Whether anything declares the projects' dependencies where this extractor reads them, by [`STAGE_PROJECTS`]: a
    /// lockfile, requirements files, a manifest's dependency tables (empty or not), or setuptools' `install_requires` or
    /// `extras_require` ([`setuptools::read`]). Without one, the limitations say so, so a graph of the project alone
    /// never passes for a project without dependencies.
    pub declared: bool,
    /// What declares dependencies but isn't read (a computed `install_requires` in `setup.py`), by [`STAGE_PROJECTS`],
    /// each located where it is declared and said in the limitations.
    pub unread: Vec<Diagnostic>,
    /// The lockfile, or the requirements files standing in for one, by [`STAGE_LOCKFILE`].
    pub lockfile: Option<Lockfile>,
    /// Each project's entity ID, with its index into [`Database::projects`], by [`STAGE_GRAPH`].
    pub project_ids: BTreeMap<String, usize>,
    /// Each locked package's entity ID, with its index into the lockfile's packages, by [`STAGE_GRAPH`].
    pub packages: BTreeMap<String, usize>,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`]. [`extract`] sorts both by ID.
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// The extraction's metadata, by [`STAGE_GRAPH`].
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            present: false,
            base: String::new(),
            manifest: None,
            manager: None,
            requirement_files: vec![],
            projects: vec![],
            declared: false,
            unread: vec![],
            lockfile: None,
            project_ids: BTreeMap::new(),
            packages: BTreeMap::new(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The revision's file `path`, when it has it, failing with `summary` when it can't be read.
    fn read(&self, path: &str, summary: &str) -> Result<Option<String>> {
        // The revision's files are in byte order.
        if self.cx.files()?.binary_search_by(|file| file.as_str().cmp(path)).is_ok() {
            Ok(Some(
                self.cx
                    .read_source(path)
                    .map_err(|error| failure::failing(summary, Some(path), error))?,
            ))
        } else {
            Ok(None)
        }
    }

    /// The projects stage: the root's `pyproject.toml` in `root`, the [`manager`] whose files are read (`manager`, else
    /// the one its files show), the requirements files (`requirements`, else the root's), and the [`projects`] (a
    /// uv workspace's members too) ([`Options`], each checked and normalized as its input is).
    pub fn read_projects(&mut self, root: &str, manager: Option<Manager>, requirements: Option<&[String]>) -> Result<()> {
        let cx = self.cx;
        let prefix = options::project_root(root)?;
        if let Some(requirements) = requirements {
            options::check_requirements(requirements)?;
        }
        let files = cx.files()?;
        let base = if prefix.is_empty() { String::new() } else { format!("{prefix}/") };
        let present: BTreeSet<&str> = files.iter().map(String::as_str).collect();
        let manifest_path = format!("{base}pyproject.toml");
        let lockfiles: Vec<&str> = LOCKFILES
            .into_iter()
            .filter(|name| present.contains(format!("{base}{name}").as_str()))
            .collect();
        let requirement_files = requirement_files(requirements, files, &base)?;
        // The subject is the project: its manifest, a lockfile or its requirements files. Its anchor is whichever of
        // them this revision has, else the manifest, so a revision without the project (before it was added) is absent
        // and has no packages, and one lockfile's absence beside another's isn't a missing input.
        let setup_files = [setuptools::SETUP_CFG, setuptools::SETUP_PY].map(|name| format!("{base}{name}"));
        let anchor = if present.contains(manifest_path.as_str()) {
            manifest_path.clone()
        } else if let Some(name) = lockfiles.first() {
            format!("{base}{name}")
        } else if let Some(file) = requirement_files.first() {
            file.clone()
        } else {
            setup_files
                .into_iter()
                .find(|file| present.contains(file.as_str()))
                .unwrap_or_else(|| manifest_path.clone())
        };
        if !cx.subject_exists(&anchor)? {
            return Ok(());
        }
        self.present = true;
        let manifest = match self.read(&manifest_path, UNREADABLE_MANIFEST)? {
            Some(text) => Some(Manifest {
                document: lockfile::toml(&text, &manifest_path).map_err(|error| failure::toml(NOT_TOML, &manifest_path, &text, error))?,
                path: manifest_path,
            }),
            None => None,
        };
        self.manager = crate::manager(manager, manifest.as_ref(), &lockfiles, !requirement_files.is_empty())?;
        let mut projects = projects(cx, files, &base, manifest.as_ref())?;
        let mut setuptools = setuptools::read(manifest.as_ref(), &base, &|path| self.read(path, UNREADABLE_SETUP))?;
        setuptools.apply(&mut projects);
        self.declared = !lockfiles.is_empty() || !requirement_files.is_empty() || setuptools.declared(&projects);
        self.unread = setuptools.unread;
        let nothing = (!self.declared).then(|| Diagnostic::new(NOTHING_DECLARED));
        for diagnostic in self.unread.iter().chain(&nothing) {
            cx.warn(diagnostic.clone());
        }
        self.projects = projects;
        (self.base, self.manifest, self.requirement_files) = (base, manifest, requirement_files);
        Ok(())
    }

    /// The lockfile stage: the manager's lockfile (or its requirements files), with what it records the projects
    /// declaring [`apply`]d to them. A lockfile its manager can't have written fails, naming it.
    pub fn read_lockfile(&mut self) -> Result<()> {
        let lockfile = match self.manager {
            Some(Manager::Requirements) => {
                let read = |file: &str| {
                    let summary =
                        "A requirements file can't be read: save it as UTF-8, at most 32 MiB, or leave it out with inputs.requirements";
                    self.read(file, summary)
                };
                Some(lockfile::requirements::parse(&self.requirement_files, &read)?)
            }
            Some(manager) => {
                let name = manager.lockfile().unwrap_or_default();
                let path = format!("{}{name}", self.base);
                let summary = format!(
                    "The lockfile can't be read: save it as UTF-8, at most 32 MiB, or lock again with {} to rewrite it",
                    manager.name()
                );
                match self.read(&path, &summary)? {
                    Some(text) => Some(
                        match manager {
                            Manager::Uv => lockfile::uv::parse(&path, &text),
                            Manager::Poetry => lockfile::poetry::parse(&path, &text),
                            _ => lockfile::pdm::parse(&path, &text),
                        }
                        .map_err(|error| {
                            let summary = format!(
                                "The lockfile isn't one {0} writes: fix it, or lock again with {0} to rewrite it",
                                manager.name()
                            );
                            failure::toml(&summary, &path, &text, error)
                        })?,
                    ),
                    None => None,
                }
            }
            None => None,
        };
        if let Some(lockfile) = &lockfile {
            apply(&mut self.projects, lockfile);
        }
        self.lockfile = lockfile;
        Ok(())
    }

    /// The graph stage: [`graph`] of the projects and the lockfile, with the metadata: the manager, the lockfile and
    /// its version, the requirements files, what no locked package resolves, what was skipped, and the limitations.
    pub fn draw(&mut self) -> Result<()> {
        if !self.present {
            return Ok(());
        }
        let (manager, lockfile) = (self.manager, self.lockfile.as_ref());
        let graph = graph(&self.projects, lockfile)?;
        let mut metadata = json!({
            "manager": manager.map(Manager::name),
            "lockfile": lockfile.filter(|_| manager != Some(Manager::Requirements)).map(|l| &l.path),
            "unresolved": graph.unresolved,
        });
        if let Some(version) = lockfile.and_then(|l| l.version.clone()) {
            metadata["lockfileVersion"] = version;
        }
        let nothing = (!self.declared).then_some(NOTHING_DECLARED);
        let mut limitations: Vec<&str> = self
            .unread
            .iter()
            .map(|diagnostic| diagnostic.message.as_str())
            .chain(nothing)
            .collect();
        match (manager, lockfile) {
            (Some(Manager::Requirements), Some(lockfile)) => {
                metadata["requirements"] = json!(self.requirement_files);
                limitations.push(
                    "Requirements files record no dependency graph: each requirement is a direct dependency of the project, unless `# via` annotations from pip-compile or uv pip compile say what pulls it in. A requirement that declares a range rather than pinning one version with `==` shows its specifier without a resolved version, and what it pulls in isn't in the graph.",
                );
                if !lockfile.skipped.is_empty() {
                    metadata["skipped"] = json!(lockfile.skipped);
                    limitations.push(
                        "Requirement lines that name no package to install from an index (URLs, paths, archives, editable installs) aren't in the graph; metadata.skipped lists them.",
                    );
                }
            }
            (_, Some(lockfile)) => {
                limitations.push(
                    "Every extra and dependency group a project declares is included; a package's extras are followed only where a dependency in the graph requests them.",
                );
                if manager != Some(Manager::Uv) && locked_more_than_once(lockfile) {
                    limitations.push(
                        "The lockfile doesn't record which copy of a package locked at several versions each dependency uses, so a dependency on one points at every copy.",
                    );
                }
            }
            (_, None) => limitations.push(
                "No lockfile was read, so dependencies show their declared ranges without resolved versions or the packages they pull in.",
            ),
        }
        limitations.push(
            "Environment markers are recorded on relationships as `marker` but not evaluated: the graph covers every platform and Python version at once.",
        );
        metadata["limitations"] = json!(limitations);
        if let Value::Object(metadata) = metadata {
            self.metadata.extend(metadata);
        }
        self.entities.extend(graph.entities);
        self.relationships.extend(graph.relationships);
        self.project_ids.extend(graph.projects);
        self.packages.extend(graph.packages);
        Ok(())
    }

    /// The project an entity (`project:api`) is drawn from.
    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects.get(*self.project_ids.get(id)?)
    }

    /// The locked package a package's entity (`package:httpx`) is drawn from; none for a project, or a package no
    /// lockfile entry resolves.
    pub fn locked(&self, id: &str) -> Option<&Locked> {
        self.lockfile.as_ref()?.packages.get(*self.packages.get(id)?)
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`]. Its entities and
/// relationships are sorted by ID.
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    database.entities.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    database.relationships.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    let metadata = (!database.metadata.is_empty()).then_some(Value::Object(database.metadata));
    Ok(extraction("graph/v0", database.entities, database.relationships, metadata))
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::main`]). The built-in is `main(defaults)`.
pub fn main(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::main(EXTRACTOR, |cx| extract(cx, compose))
}

/// The package manager whose files are read.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Manager {
    Uv,
    Poetry,
    Pdm,
    Requirements,
}

impl Manager {
    /// Every manager, in the order a tie is reported.
    pub const ALL: [Manager; 4] = [Manager::Uv, Manager::Poetry, Manager::Pdm, Manager::Requirements];

    /// Its name, as `inputs.manager` and the metadata write it.
    pub fn name(self) -> &'static str {
        match self {
            Manager::Uv => "uv",
            Manager::Poetry => "poetry",
            Manager::Pdm => "pdm",
            Manager::Requirements => "requirements",
        }
    }

    /// The lockfile it writes; none for requirements files.
    pub fn lockfile(self) -> Option<&'static str> {
        match self {
            Manager::Uv => Some("uv.lock"),
            Manager::Poetry => Some("poetry.lock"),
            Manager::Pdm => Some("pdm.lock"),
            Manager::Requirements => None,
        }
    }
}

/// The manager whose files are read: `requested` ([`Options::manager`]); the one lockfile
/// present; of several, the one whose `[tool.<manager>]` table the root
/// manifest has; requirements files; else, without a lockfile, the manager the
/// manifest configures, if any.
pub fn manager(requested: Option<Manager>, manifest: Option<&Manifest>, lockfiles: &[&str], requirements: bool) -> Result<Option<Manager>> {
    if let Some(manager) = requested {
        return Ok(Some(manager));
    }
    let configured = |manager: Manager| manifest.is_some_and(|m| m.document["tool"].get(manager.name()).is_some());
    let locked: Vec<Manager> = Manager::ALL
        .into_iter()
        .filter(|m| m.lockfile().is_some_and(|file| lockfiles.contains(&file)))
        .collect();
    match locked.as_slice() {
        [one] => return Ok(Some(*one)),
        [] => {}
        several => {
            let hinted: Vec<Manager> = several.iter().copied().filter(|m| configured(*m)).collect();
            if let [one] = hinted.as_slice() {
                return Ok(Some(*one));
            }
            return Err(fail(
                "Lockfiles of several package managers are present: set inputs.manager to the one to read",
                Some(Diagnostic::new(format!("Several lockfiles ({})", lockfiles.join(", ")))),
            ));
        }
    }
    if requirements {
        return Ok(Some(Manager::Requirements));
    }
    Ok([Manager::Uv, Manager::Poetry, Manager::Pdm].into_iter().find(|m| configured(*m)))
}

/// The requirements files `requested` names ([`Options::requirements`], globs relative to the root), else the root's
/// `requirements*.txt` and `requirements/*.txt`, `requirements.txt` first.
pub fn requirement_files(requested: Option<&[String]>, files: &[String], base: &str) -> Result<Vec<String>> {
    if let Some(requested) = requested {
        options::check_requirements(requested)?;
        let mut selected = vec![];
        for name in requested {
            let pattern = repository_path(name)
                .and_then(|name| glob(&format!("{base}{name}")))
                .map_err(|error| options::invalid_requirements(&error))?;
            selected.extend(files.iter().filter(|file| pattern.is_match(file)).cloned());
        }
        selected.dedup();
        return Ok(selected);
    }
    let mut selected: Vec<String> = files
        .iter()
        .filter(|file| {
            let Some(relative) = file.strip_prefix(base) else {
                return false;
            };
            let in_directory = relative.strip_prefix("requirements/").is_some_and(|name| !name.contains('/'));
            relative.ends_with(".txt") && (in_directory || (relative.starts_with("requirements") && !relative.contains('/')))
        })
        .cloned()
        .collect();
    selected.sort_by_key(|file| (!file.ends_with("/requirements.txt") && file != "requirements.txt", file.clone()));
    Ok(selected)
}

/// The root project and, for a uv workspace, its members: each directory with a
/// `pyproject.toml` that a `members` glob matches and no `exclude` glob does.
/// The root is a project when it is named, declares dependencies, or has no members.
pub fn projects(cx: &Context, files: &[String], base: &str, manifest: Option<&Manifest>) -> Result<Vec<Project>> {
    let Some(manifest) = manifest else {
        return Ok(vec![Project::default()]);
    };
    let mut projects = vec![project(manifest, "")?];
    if let Some((members, exclude)) = manifest.workspace() {
        let globs = |patterns: &[String]| {
            patterns
                .iter()
                .map(|g| glob(g.trim_end_matches('/')))
                .collect::<Result<Vec<_>>>()
                .map_err(|error| {
                    failure::failing(
                        "A uv workspace's members aren't globs this extractor reads: fix the pattern the first error names",
                        Some(&manifest.path),
                        error,
                    )
                })
        };
        let (members, exclude) = (globs(&members)?, globs(&exclude)?);
        let mut directories: Vec<&str> = files
            .iter()
            .filter_map(|file| file.strip_prefix(base)?.strip_suffix("/pyproject.toml"))
            .filter(|directory| members.iter().any(|g| g.is_match(directory)) && !exclude.iter().any(|g| g.is_match(directory)))
            .collect();
        directories.sort();
        for directory in directories {
            let path = format!("{base}{directory}/pyproject.toml");
            let text = cx
                .read_source(&path)
                .map_err(|error| failure::failing(UNREADABLE_MANIFEST, Some(&path), error))?;
            let member = Manifest {
                document: lockfile::toml(&text, &path).map_err(|error| failure::toml(NOT_TOML, &path, &text, error))?,
                path,
            };
            projects.push(project(&member, directory)?);
        }
        let root = &projects[0];
        if root.name.is_none() && root.declarations.is_empty() && projects.len() > 1 {
            projects.remove(0);
        }
    }
    Ok(projects)
}

/// A project read from its manifest, in `directory` (empty for the root). A manifest whose entries aren't as the
/// packaging standards define them fails, naming the entry.
pub fn project(manifest: &Manifest, directory: &str) -> Result<Project> {
    read_project(manifest, directory).map_err(|error| {
        failure::in_file(
            "A pyproject.toml has an entry this extractor can't read: fix the one the first error names",
            &manifest.path,
            error,
        )
    })
}

/// The summary of a `pyproject.toml` that isn't TOML.
const NOT_TOML: &str = "A pyproject.toml doesn't parse as TOML: fix it";

/// The limitation of a project nothing declares dependencies for where this extractor reads them.
pub const NOTHING_DECLARED: &str = "No dependency source was found: no lockfile or requirements files, no dependencies in pyproject.toml, and no install_requires or extras_require in setup.cfg or setup.py. The graph has only the project, which doesn't mean it has no dependencies.";

/// The summary of a `setup.cfg` or `setup.py` that can't be read.
const UNREADABLE_SETUP: &str = "A setup.cfg or setup.py can't be read: save it as UTF-8, at most 32 MiB";

/// The summary of a `pyproject.toml` that can't be read.
const UNREADABLE_MANIFEST: &str = "A pyproject.toml can't be read: save it as UTF-8, at most 32 MiB";

fn read_project(manifest: &Manifest, directory: &str) -> Result<Project> {
    Ok(Project {
        name: manifest.name().map(requirement::normalize),
        label: manifest.name().map(str::to_owned),
        directory: directory.to_owned(),
        manifest: Some(manifest.path.clone()),
        document: Some(manifest.document.clone()),
        version: manifest.version().map(str::to_owned),
        requires_python: manifest.requires_python()?,
        build_backend: manifest.build_backend()?,
        build_requires: manifest.build_requires()?,
        declarations: manifest.declarations()?,
    })
}

/// What the lockfile records the projects declaring: a uv member's resolved
/// requirements replace its manifest's, and the root's (a virtual workspace's
/// dependency groups, requirements files' pins) are added to the root project.
pub fn apply(projects: &mut Vec<Project>, lockfile: &Lockfile) {
    for project in projects.iter_mut() {
        if let Some(declarations) = project.name.as_ref().and_then(|name| lockfile.projects.get(name)) {
            project.declarations = declarations.clone();
        }
    }
    if lockfile.root.is_empty() {
        return;
    }
    if projects.first().is_none_or(|p| !p.directory.is_empty()) {
        projects.insert(0, Project::default());
    }
    let root: &mut Vec<Declaration> = &mut projects[0].declarations;
    // A uv lockfile records what a virtual root's manifest declares; requirements files add to it.
    if lockfile.root.iter().all(|d| d.file.is_none()) {
        root.clear();
    }
    root.extend(lockfile.root.iter().cloned());
}

/// Whether the lockfile locks one name at several versions.
fn locked_more_than_once(lockfile: &Lockfile) -> bool {
    let mut names = BTreeSet::new();
    lockfile.packages.iter().any(|p| !names.insert(p.name.as_str()))
}
