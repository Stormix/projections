//! The core of the `workspace-dependencies` built-in, public so a team composes its own conventions on top of it
//! rather than fork it: a Node workspace's package graph with declared ranges and lockfile resolutions, read the way
//! npm, pnpm, Yarn and Bun read them.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Dependencies`], each made by its factory:
//! [`workspace`] ([`STAGE_WORKSPACE`]) reads the root manifest in [`Options::root`], finds the package manager (or takes
//! [`Options::package_manager`]) and the workspace's packages, [`lockfile`] ([`STAGE_LOCKFILE`]) parses the lockfile,
//! and [`graph`] ([`STAGE_GRAPH`]) draws the packages, what each declares and what the lockfile installs. The
//! definition's inputs are read once, into [`Options`], and a stage gets its part when it's made. A team's conventions
//! are
//! stages of its own after it: [`Dependencies::package`] is the workspace package an entity is drawn from, its
//! manifest included. [`main`] runs a composition as an extractor.

mod declarations;
mod failure;
mod installed;
mod lockfile;
mod manager;
mod options;
mod patterns;
mod pipeline;
mod registries;
mod source;
mod workspace;

pub use manager::Manager;
pub use options::{Options, options};
pub use pipeline::{
    DependenciesFamily, Pipeline, STAGE_GRAPH, STAGE_LOCKFILE, STAGE_WORKSPACE, Stage, defaults, graph, lockfile, workspace,
};
pub use workspace::{Package, Workspace};

use anyhow::{Context as _, Result};
use lockfile::Lockfile;
use projections_extractor_sdk::{Context, extraction, repository_path, without_bom};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::process::ExitCode;

/// The built-in's name, which [`main`] reports its failures under.
pub const EXTRACTOR: &str = "workspace-dependencies";

/// The extraction schema.
const SCHEMA: &str = "graph/v0";

/// External packages, relationships and unresolved dependencies, as the graph
/// is assembled.
#[derive(Default)]
struct Graph {
    external: BTreeMap<String, Value>,
    relationships: Vec<Value>,
    unresolved: Vec<Value>,
}

/// What the stages read and build: the workspace, its lockfile, then the graph.
pub struct Dependencies<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The workspace root's directory with a trailing `/`, or empty for the repository root ([`Options::root`]), by
    /// [`STAGE_WORKSPACE`].
    pub base: String,
    /// Whether the revision lacks the workspace's `package.json` (before it was added): later stages do nothing, and
    /// the extraction is absent.
    pub absent: bool,
    /// The package manager, by [`STAGE_WORKSPACE`].
    pub manager: Option<Manager>,
    /// The workspace's packages, the root first, by [`STAGE_WORKSPACE`].
    pub workspace: Option<Workspace>,
    /// The lockfiles present and the one the package manager reads, its packages and the workspace patterns it
    /// selects, by [`STAGE_WORKSPACE`] and [`STAGE_LOCKFILE`].
    pub(crate) lockfiles: Vec<&'static str>,
    pub(crate) lockfile_name: Option<&'static str>,
    pub(crate) selection: Option<patterns::Selection>,
    pub(crate) lockfile: Option<Lockfile>,
    /// The packages, external ones included, and the dependencies between them, by [`STAGE_GRAPH`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// The extraction's metadata (the package manager, lockfile, unresolved dependencies and limitations), by
    /// [`STAGE_GRAPH`].
    pub metadata: Map<String, Value>,
}

impl<'c> Dependencies<'c> {
    /// Nothing read yet, for `cx`.
    pub fn new(cx: &'c Context) -> Self {
        Dependencies {
            cx,
            base: String::new(),
            absent: false,
            manager: None,
            workspace: None,
            lockfiles: Vec::new(),
            lockfile_name: None,
            selection: None,
            lockfile: None,
            entities: Vec::new(),
            relationships: Vec::new(),
            metadata: Map::new(),
        }
    }

    /// A file of the workspace root, by name, as its package manager reads it (a byte order mark ignored); `None` when
    /// the revision doesn't have it.
    fn read_text(&self, name: &str) -> Result<Option<String>> {
        let file = format!("{}{name}", self.base);
        if self.cx.files()?.contains(&file) {
            let text = self.cx.read_source(&file).map_err(|error| {
                failure::failing(
                    "A package manager's file can't be read: save it as UTF-8, at most 32 MiB, or install again to rewrite a lockfile",
                    Some(&file),
                    error,
                )
            })?;
            Ok(Some(without_bom(&text).to_owned()))
        } else {
            Ok(None)
        }
    }

    /// [`STAGE_WORKSPACE`]: reads the root `package.json` in `root` (checked and normalized as `inputs.root` is),
    /// finds the package manager `package_manager` names, else the one it declares or its lockfile shows ([`Manager`]),
    /// and the lockfile it reads, and reads the workspace's packages as it selects them.
    pub fn read_workspace(&mut self, root: &str, package_manager: Option<&str>) -> Result<()> {
        let cx = self.cx;
        let prefix = options::workspace_root(root)?;
        let package_manager = package_manager.map(options::package_manager).transpose()?;
        let files = cx.files()?;
        self.base = if prefix.is_empty() { String::new() } else { format!("{prefix}/") };
        let present: BTreeSet<&str> = files.iter().map(String::as_str).collect();
        let root_file = format!("{}package.json", self.base);
        // A revision without the workspace (before it was added) has no packages.
        if !cx.subject_exists(&root_file)? {
            self.absent = true;
            return Ok(());
        }
        let root = Package::read(cx, String::new(), root_file)?;
        let lockfiles: Vec<&'static str> = manager::LOCKFILES
            .into_iter()
            .filter(|name| present.contains(format!("{}{name}", self.base).as_str()))
            .collect();
        let read_text = |name: &str| self.read_text(name);
        let manager = manager::detect(package_manager, &root.manifest, &lockfiles, &read_text)?;
        let lockfile_name = manager.lockfile(&lockfiles);
        let selection = workspace::selection(manager, &root.manifest, &read_text).map_err(|error| {
            failure::failing(
                "The workspace's package patterns can't be read: fix the pattern the first error names",
                None,
                error,
            )
        })?;
        let workspace = Workspace::read(cx, files, &self.base, manager, &selection, root)?;
        self.lockfiles = lockfiles;
        self.lockfile_name = lockfile_name;
        self.workspace = Some(workspace);
        self.manager = Some(manager);
        self.selection = Some(selection);
        Ok(())
    }

    /// [`STAGE_LOCKFILE`]: parses the lockfile the package manager reads, with the registries its configuration names.
    pub fn read_lockfile(&mut self) -> Result<()> {
        let (Some(manager), Some(name)) = (self.manager, self.lockfile_name) else {
            return Ok(());
        };
        let read_text = |name: &str| self.read_text(name);
        let registries = registries::Registries::read(manager, &read_text).map_err(|error| {
            failure::failing(
                "The package manager's configuration doesn't parse: fix the file the first error names",
                None,
                error,
            )
        })?;
        let text = read_text(name)?.context("lockfile disappeared")?;
        let path = format!("{}{name}", self.base);
        if let Some(problem) = Lockfile::unsupported_version(manager, without_bom(&text)) {
            return Err(projections_extractor_sdk::fail(
                format!(
                    "This extractor doesn't read this version of {}'s lockfile: the first error says which it reads",
                    manager.program()
                ),
                Some(projections_extractor_sdk::Diagnostic::new(problem).at(path, None)),
            ));
        }
        let lockfile = Lockfile::parse(manager, name, &text, &registries).map_err(|error| {
            failure::failing(
                &format!(
                    "The lockfile doesn't parse as {0}'s: fix it, or install again with {0} to rewrite it",
                    manager.program()
                ),
                Some(&path),
                error,
            )
        })?;
        self.lockfile = Some(lockfile);
        Ok(())
    }

    /// [`STAGE_GRAPH`]: draws each workspace package, what each declares as the lockfile resolves it, and what the
    /// lockfile installs for them in turn, transitively.
    pub fn draw(&mut self) -> Result<()> {
        let (Some(manager), Some(workspace)) = (self.manager, self.workspace.as_ref()) else {
            return Ok(());
        };
        let lockfile = self.lockfile.as_ref();
        let lockfile_path = self.lockfile_name.map(|n| format!("{}{n}", self.base));
        let mut entities = workspace.entities();
        let mut graph = Graph::default();
        let declarations = declarations::declare(workspace, manager, lockfile, &mut graph.unresolved).map_err(|error| {
            failure::failing(
                "A package.json declares a dependency this extractor can't read: fix the entry the first error names",
                None,
                error,
            )
        })?;
        let installed: &[lockfile::Installed] = lockfile.map_or(&[], |l| &l.packages);
        let reached = installed::reached(installed, &declarations);
        let hoisted = lockfile.map(lockfile::Lockfile::hoisted).unwrap_or_default();
        let installed_ids = installed::identities(installed, &reached, &declarations::installed_targets(&declarations), &hoisted);
        declarations::relate(declarations, workspace, &installed_ids, &mut graph);
        installed::Transitive {
            installed,
            reached: &reached,
            ids: &installed_ids,
            workspace,
            lockfile_path: lockfile_path.as_deref(),
        }
        .relate(&mut graph)?;

        entities.extend(graph.external.into_values());
        let mut relationships = graph.relationships;
        relationships.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        let mut metadata = json!({
            "packageManager":manager.name(),
            "lockfile":lockfile_path,
            "unresolved":graph.unresolved,
        });
        if let Some(lockfile) = lockfile {
            metadata["lockfileVersion"] = json!(lockfile.version);
        }
        let mut limitations: Vec<String> = Vec::new();
        if let Some(selection) = &self.selection
            && !selection.ignored.is_empty()
        {
            metadata["ignoredPatterns"] = json!(selection.ignored);
            limitations.push("Yarn classic ignores negated workspace patterns, so the packages they name remain workspaces.".to_owned());
        }
        if manager == Manager::Bun && lockfile.is_none() && self.lockfiles.contains(&manager::BUN_BINARY) {
            limitations.push(
                "bun.lockb is Bun's binary lockfile, which isn't read, so dependencies show their declared ranges without resolved versions. Bun 1.2 and newer write the text lockfile bun.lock: run `bun install --save-text-lockfile` once to switch.".to_owned(),
            );
        }
        limitations.extend(workspace.duplicate_names());
        if !limitations.is_empty() {
            metadata["limitations"] = json!(limitations);
        }
        self.entities = entities;
        self.relationships = relationships;
        self.metadata = metadata.as_object().cloned().unwrap_or_default();
        Ok(())
    }

    /// The workspace package entity `id` is drawn from, with its manifest (`Package::manifest`), by [`STAGE_GRAPH`];
    /// `None` for an installed package.
    pub fn package(&self, id: &str) -> Option<&Package> {
        let workspace = self.workspace.as_ref()?;
        workspace.packages.get(*workspace.by_id.get(id)?)
    }

    /// The extraction: absent for a revision without the workspace, else the graph.
    pub fn extraction(self) -> Value {
        if self.absent {
            return extraction(SCHEMA, vec![], vec![], None);
        }
        extraction(SCHEMA, self.entities, self.relationships, Some(Value::Object(self.metadata)))
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into
/// [`Options`] first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut dependencies = Dependencies::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut dependencies)?;
    }
    Ok(dependencies.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::main`]). The built-in is `main(defaults)`.
pub fn main(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::main(EXTRACTOR, |cx| extract(cx, compose))
}

/// The workspace lockfiles that need `inputs.packageManager` to select one, as extraction selects them.
/// `files` are the revision's project-relative files; `read` reads the root manifest from that revision.
pub fn unchosen_package_manager(definition: &Value, files: &[String], read: &dyn Fn(&str) -> Option<String>) -> Option<Vec<String>> {
    let options = options(definition).ok()?;
    let prefix = options::workspace_root(&options.root).ok()?;
    let base = if prefix.is_empty() { String::new() } else { format!("{prefix}/") };
    let manifest = projections_extractor_sdk::parse_json(without_bom(&read(&format!("{base}package.json"))?)).ok()?;
    manifest.as_object()?;
    let lockfiles: Vec<&str> = manager::LOCKFILES
        .into_iter()
        .filter(|name| files.iter().any(|file| file == &format!("{base}{name}")))
        .collect();
    manager::ambiguous(options.package_manager.as_deref(), &manifest, &lockfiles)
        .then(|| lockfiles.iter().map(|name| format!("{base}{name}")).collect())
}

/// Why the lockfile `definition` reads can't be read because of its version
/// (a newer `bun.lock` than this extractor reads, say), as extracting would fail
/// with it, for `projections doctor` and `projections explore` to say before it
/// runs. `read` reads a file relative to the project, `None` when it is absent.
/// `None` when the lockfile is read, or the workspace fails for another reason
/// (extracting says why).
pub fn unsupported_lockfile(definition: &Value, read: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let (requested, package_manager) = options::before_extracting(definition);
    let prefix = repository_path(requested).ok()?;
    let base = if prefix.is_empty() { String::new() } else { format!("{prefix}/") };
    let manifest = projections_extractor_sdk::parse_json(without_bom(&read(&format!("{base}package.json"))?)).ok()?;
    let texts: BTreeMap<&str, String> = manager::LOCKFILES
        .into_iter()
        .filter_map(|name| Some((name, read(&format!("{base}{name}"))?)))
        .collect();
    let lockfiles: Vec<&str> = texts.keys().copied().collect();
    let read_text = |name: &str| -> Result<Option<String>> {
        Ok(match texts.get(name) {
            Some(text) => Some(text.clone()),
            None => read(&format!("{base}{name}")),
        })
    };
    let manager = manager::detect(package_manager.ok()?, &manifest, &lockfiles, &read_text).ok()?;
    let name = manager.lockfile(&lockfiles)?;
    let problem = Lockfile::unsupported_version(manager, without_bom(&texts[name]))?;
    Some(format!("Cannot read {base}{name}: {problem}"))
}
