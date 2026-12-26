//! The core of the `composer-dependencies` built-in, public so a team composes its own package conventions on top of
//! it rather than fork it: the packages a repository's Composer projects need, from every `composer.json` (a monorepo's
//! packages too) and the `composer.lock` beside it, read from the revision's files with no PHP, no Composer and no
//! network.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory:
//! [`projects`] ([`STAGE_PROJECTS`]) finds and reads the projects' manifests under [`Options::root`] but those
//! [`Options::exclude`] matches, [`lockfiles`] ([`STAGE_LOCKFILES`]) reads their lockfiles, and [`graph_stage`]
//! ([`STAGE_GRAPH`]) resolves every requirement and draws the projects, the packages and what depends on what. The
//! definition's inputs are read once, into [`Options`], and a stage gets its part when it's made. A team's conventions
//! are stages of its own: one before
//! [`STAGE_GRAPH`] can change the projects or lockfiles read; one after it can annotate what was drawn, with
//! [`Database::project`] and [`Database::locked`] saying which manifest or locked package each entity is drawn from.
//! [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_composer::{STAGE_GRAPH, Stage, defaults};
//! use serde_json::json;
//!
//! fn main() -> std::process::ExitCode {
//!     // Each project names its owning team in `extra.owner`.
//!     let owners = Stage::new("owners", |database| {
//!         let owners: Vec<(String, String)> = database
//!             .entities
//!             .iter()
//!             .filter_map(|entity| entity["id"].as_str())
//!             .filter_map(|id| Some((id.to_owned(), database.project(id)?.json["extra"]["owner"].as_str()?.to_owned())))
//!             .collect();
//!         for (id, owner) in owners {
//!             if let Some(entity) = database.entities.iter_mut().find(|entity| entity["id"] == id.as_str()) {
//!                 entity["data"]["owner"] = json!(owner);
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_composer::run(|options| defaults(options).after(STAGE_GRAPH, [owners]))
//! }
//! ```

mod constraint;
mod data;
mod graph;
mod identity;
mod lockfile;
mod manifest;
mod options;
mod paths;
mod pipeline;
mod resolve;

pub use graph::{Graph, graph};
pub use identity::project as project_id;
pub use lockfile::{LOCKFILE, Locked, Lockfile};
pub use manifest::{Manifest, PHP, REQUIRE, REQUIRE_DEV, Requirement, is_platform, requirements};
pub use options::{Options, options};
pub use paths::{MANIFEST, ignored};
pub use pipeline::{Databases, Pipeline, STAGE_GRAPH, STAGE_LOCKFILES, STAGE_PROJECTS, Stage, defaults, graph_stage, lockfiles, projects};
pub use resolve::Lock;

use anyhow::Result;
use paths::join;
use projections_extractor_sdk::{Context, Diagnostic, basename, extraction, fail, globs};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "composer-dependencies";

/// What the extraction can't tell, in its metadata: [`STAGE_GRAPH`] adds one for each name several projects share.
pub const LIMITATIONS: [&str; 4] = [
    "Every composer.json is a project, outside vendor, node_modules and test fixture directories. Each is resolved with the composer.lock beside it, else with the lockfile of a project that installs it from a path repository; without either, its requirements are constraints with no versions and no packages of their own.",
    "A required name is the repository's own project when a lockfile installs it from a path repository, when some project's path repository installs from a project of that name, or when some project replaces it. Composer reads repositories from the root package only; any project's path repositories count here.",
    "Platform requirements (php, ext-*, lib-*, composer-plugin-api) aren't packages: a project's are its php, platform and platformDev data, and a locked package's aren't drawn.",
    "Only the files are read: neither repositories other than path ones (VCS, Satis, private Packagist) nor Composer's resolution is consulted, so a project without a lockfile shows what it requires, not what Composer would install.",
];

/// What stages share: the revision they read, its projects and lockfiles, and the entities, relationships and metadata
/// they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// Whether the revision has a `composer.json` under `inputs.root`, by [`STAGE_PROJECTS`]: a revision without one has
    /// no packages, and its extraction is absent.
    pub present: bool,
    /// The projects, sorted by directory, by [`STAGE_PROJECTS`].
    pub projects: Vec<Manifest>,
    /// The manifests that couldn't be read, each `{path, reason}`, by [`STAGE_PROJECTS`].
    pub skipped: Vec<Value>,
    /// Each project's lockfile, by [`STAGE_LOCKFILES`].
    pub locks: Vec<Lock>,
    /// Each project's entity ID, with its index into [`Database::projects`], by [`STAGE_GRAPH`].
    pub project_ids: BTreeMap<String, usize>,
    /// Each locked package's entity ID, with its lock's index into [`Database::locks`] and its index in that lockfile's
    /// packages, by [`STAGE_GRAPH`].
    pub packages: BTreeMap<String, (usize, usize)>,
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
            projects: vec![],
            skipped: vec![],
            locks: vec![],
            project_ids: BTreeMap::new(),
            packages: BTreeMap::new(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The projects stage: every `composer.json` under `root`, except those `exclude` matches ([`Options`], normalized
    /// and compiled as their inputs are), those under vendor, node_modules and test fixture directories ([`ignored`]),
    /// and those in the root project's `config.vendor-dir`. One that can't be read is skipped, not a failure.
    pub fn read_projects(&mut self, root: &str, exclude: &[String]) -> Result<()> {
        let cx = self.cx;
        let root = options::projects_root(root)?;
        let exclude = globs(Some(&json!(exclude)), "inputs.exclude").map_err(|error| options::invalid_exclude(&error))?;
        let files = cx.files()?;
        let base = if root.is_empty() { String::new() } else { format!("{root}/") };
        let candidates: Vec<(String, String)> = files
            .iter()
            .filter(|file| basename(file) == MANIFEST)
            .filter_map(|file| Some((file.clone(), file.strip_prefix(&base)?.to_owned())))
            .filter(|(_, relative)| !ignored(relative) && !exclude.iter().any(|glob| glob.is_match(relative)))
            .collect();
        // A revision without a composer.json (before the project was added) has no packages.
        let anchor = format!("{base}**/{MANIFEST}");
        let found: Vec<String> = candidates.iter().map(|(file, _)| file.clone()).collect();
        if !cx.subject_matches(&anchor, &found)? {
            return Ok(());
        }
        self.present = true;

        let mut projects = vec![];
        for (file, relative) in &candidates {
            let directory = relative.strip_suffix(MANIFEST).unwrap_or_default().trim_end_matches('/');
            let source = read(
                cx,
                file,
                "A composer.json can't be read: save it as UTF-8, at most 32 MiB, or leave it out with inputs.exclude",
            )?;
            match Manifest::parse(file, directory, &source) {
                Ok(manifest) => projects.push(manifest),
                // One unreadable manifest (a template's, with placeholders) doesn't hide the rest.
                Err(error) => self.skipped.push(json!({"path": file, "reason": format!("{error:#}")})),
            }
        }
        let root_manifest = projects.iter().position(|project| project.directory.is_empty());
        let vendored: Vec<bool> = projects
            .iter()
            .map(|project| in_vendor_dir(root_manifest.map(|index| &projects[index]), &format!("{}/", project.directory)))
            .collect();
        let mut kept = vendored.iter();
        projects.retain(|_| !kept.next().copied().unwrap_or_default());
        projects.sort_by(|a, b| a.directory.cmp(&b.directory));
        self.projects = projects;
        Ok(())
    }

    /// The lockfiles stage: the `composer.lock` beside each project, when the revision tracks one. One Composer can't
    /// have written fails, naming it.
    pub fn read_lockfiles(&mut self) -> Result<()> {
        let files = self.cx.files()?;
        for (index, project) in self.projects.iter().enumerate() {
            let path = format!("{}{LOCKFILE}", project.path.strip_suffix(MANIFEST).unwrap_or_default());
            if files.binary_search(&path).is_ok() {
                let summary = "A composer.lock can't be read: save it as UTF-8, at most 32 MiB, or run composer update to rewrite it";
                let lockfile = Lockfile::parse(&path, &read(self.cx, &path, summary)?)?;
                self.locks.push(Lock::new(index, lockfile, &self.projects));
            }
        }
        Ok(())
    }

    /// The graph stage: [`graph`] of the projects and lockfiles (each [`Lock::reindex`]ed first), with the metadata: the lockfiles read, the
    /// requirements that resolved to nothing a lockfile locks, the [`LIMITATIONS`] and the manifests skipped.
    pub fn draw(&mut self) -> Result<()> {
        if !self.present {
            return Ok(());
        }
        // A stage before this one may have edited the lockfiles' packages or the projects.
        for lock in &mut self.locks {
            lock.reindex(&self.projects);
        }
        let graph = graph(&self.projects, &self.locks);
        let mut limitations: Vec<String> = LIMITATIONS.iter().map(|limitation| (*limitation).to_owned()).collect();
        for (name, directories) in &graph.shared_names {
            limitations.push(format!(
                "Several composer.json files name {name} ({}): it means the first.",
                directories.join(", ")
            ));
        }
        if !self.skipped.is_empty() {
            self.cx.diagnose(&format!(
                "{} composer.json files couldn't be read; they are listed in metadata.skipped",
                self.skipped.len()
            ));
        }
        self.metadata.insert(
            "lockfiles".into(),
            json!(self.locks.iter().map(|lock| &lock.lockfile.path).collect::<Vec<_>>()),
        );
        self.metadata.insert("unresolved".into(), json!(graph.unresolved));
        self.metadata.insert("limitations".into(), json!(limitations));
        if !self.skipped.is_empty() {
            self.metadata.insert("skipped".into(), json!(self.skipped));
        }
        self.entities.extend(graph.entities);
        self.relationships.extend(graph.relationships);
        self.project_ids.extend(graph.projects);
        self.packages.extend(graph.packages);
        Ok(())
    }

    /// The manifest a project's entity (`project:packages%2Fbilling`) is drawn from.
    pub fn project(&self, id: &str) -> Option<&Manifest> {
        self.projects.get(*self.project_ids.get(id)?)
    }

    /// The lock and the locked package a package's entity (`package:monolog%2Fmonolog`) is drawn from; none for a
    /// project, or a package no lockfile locks.
    pub fn locked(&self, id: &str) -> Option<(&Lock, &Locked)> {
        let (lock, index) = *self.packages.get(id)?;
        let lock = self.locks.get(lock)?;
        Some((lock, lock.lockfile.packages.get(index)?))
    }
}

/// The source at `path`, failing with `summary` when it can't be read as one.
fn read(cx: &Context, path: &str, summary: &str) -> Result<String> {
    cx.read_source(path)
        .map_err(|error| fail(summary, Some(Diagnostic::new(format!("{error:#}")).at(path, None))))
}

/// A manifest a project's root `composer.json` doesn't let Composer install into: its `config.vendor-dir`.
fn in_vendor_dir(root: Option<&Manifest>, relative: &str) -> bool {
    root.and_then(|root| root.vendor_dir.as_deref())
        .and_then(|vendor| join("", vendor))
        .is_some_and(|vendor| !vendor.is_empty() && relative.starts_with(&format!("{vendor}/")))
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into
/// [`Options`] first: the built-in's, for [`defaults`]. Its entities and relationships are sorted by ID.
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
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
