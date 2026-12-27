//! The core of the `github-agentic-workflows` built-in, public so a team composes its own conventions on top of it
//! rather than fork it: GitHub Agentic Workflows (gh-aw), each markdown workflow under `.github/workflows` read from its
//! front matter as gh-aw reads it (what starts it, the engine, tools and their scope, network allowlist, permissions,
//! safe outputs and their limits, secrets, imports and skills, budgets) and whether its compiled `.lock.yml` is
//! current, as `architecture/v0` in the `agentic-workflows/v0` vocabulary (`docs/models/agentic-workflow-model.md`).
//! The checked-in markdown is the workflow, so reading it runs nothing and needs no trust.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Workflows`], each made by its factory from its
//! part of the [`Options`]: [`files`] ([`STAGE_FILES`]) finds the workflow files the inputs select, [`workflows`]
//! ([`STAGE_WORKFLOWS`]) reads each one's front matter and what it imports ([`Workflow`], [`Import`]), [`locks`]
//! ([`STAGE_LOCKS`]) checks its compiled lock file ([`Lock`]), [`capabilities_stage`] ([`STAGE_CAPABILITIES`]) derives
//! what it may do and how it runs ([`Capabilities`], [`Trigger`], [`SafeOutputs`], [`Engine`], [`Budget`]),
//! [`groups_stage`] ([`STAGE_GROUPS`]) puts it in its group, and [`graph`] ([`STAGE_GRAPH`]) draws the workflows, their
//! groups and the workflows each one dispatches. A team's
//! conventions are stages of its own: one after [`STAGE_CAPABILITIES`] can add to what each workflow shows
//! ([`Workflow::data`]) or what is said about it ([`Workflow::findings`]). [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_agentic_workflows::{STAGE_CAPABILITIES, Stage, defaults, finding};
//!
//! fn main() -> std::process::ExitCode {
//!     // The team's agents never reach the open internet: a workflow allowing any domain is flagged.
//!     let open_network = Stage::new("open-network", |workflows| {
//!         for workflow in &mut workflows.workflows {
//!             if workflow.capabilities.allowed.contains("*") {
//!                 workflow.findings.push(finding("open-network", "It allows any domain.".to_owned()));
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_agentic_workflows::run(|options| defaults(options).after(STAGE_CAPABILITIES, [open_network]))
//! }
//! ```

mod capabilities;
mod diagnostics;
mod document;
mod entity;
mod failure;
mod fields;
mod groups;
mod hash;
mod imports;
mod lock;
mod options;
mod outputs;
mod paths;
mod pipeline;
mod settings;
mod triggers;
mod workflow;

pub use capabilities::{Capabilities, permissions};
pub use diagnostics::{Diagnostics, diagnostics};
pub use document::{Document, normalize, split};
pub use entity::group_entity;
pub use fields::unrecognized as unrecognized_fields;
pub use fields::{connected as connector_outputs, default_max, known, migrate, release, source as gh_aw_source};
pub use groups::{Groups, groups as read_groups};
pub use hash::{Hashes, Read, hashes, imports_of};
pub use imports::{Classes, Import, Skill, imports as read_imports, skills as read_skills};
pub use lock::{Lock, LockStatus, finding, finding_with, lock as check_lock, lock_path};
pub use options::{Options, options};
pub use outputs::{Handler, SafeOutputs, outputs as safe_outputs};
pub use paths::{clean, dir, github_folder, join, resolve_import, runtime_candidates, within};
pub use pipeline::{
    Pipeline, STAGE_CAPABILITIES, STAGE_FILES, STAGE_GRAPH, STAGE_GROUPS, STAGE_LOCKS, STAGE_WORKFLOWS, Stage, WorkflowsFamily,
    capabilities_stage, defaults, files, graph, groups_stage, locks, workflows,
};
pub use settings::{Budget, Engine, concurrency, custom, engine, limits, limits_data, secrets};
pub use triggers::{Activation, DEFAULT_ROLES, Trigger, activation, triggers};
pub use workflow::{Kind, Workflow, classify, is_workflow, selectable, stem};

use anyhow::Result;
use projections_extractor_sdk::{Context, extraction, globs, relationship, unique_relationships};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::process::ExitCode;

/// The built-in's extractor ID.
pub const EXTRACTOR: &str = "github-agentic-workflows";
/// The schema every extraction declares.
pub const SCHEMA: &str = "architecture/v0";
/// The vocabulary every extraction declares, defined in `docs/models/agentic-workflow-model.md`.
pub const VOCABULARY: &str = "agentic-workflows/v0";
/// The workflow files read without `inputs.paths`.
pub const DEFAULT_PATHS: &[&str] = &[".github/workflows/*.md"];
/// What every extraction says it doesn't read.
const LIMITATIONS: &[&str] = &[
    "The front matter as declared, merged with local imports: gh-aw's compiler isn't run, so natural-language triggers stay as written and defaults gh-aw fills in are shown only where noted.",
    "Imports from other repositories are listed but not read; gh-aw fetches them when it compiles.",
];

/// What stages share: the revision they read, the workflow files and the classes their imports and skills fall in,
/// each workflow, and the entities, relationships, limitations and metadata they draw.
pub struct Workflows<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The workflow files `inputs.paths` and `inputs.exclude` select, in path order, by [`STAGE_FILES`]; README.md
    /// files are left out.
    pub files: Vec<String>,
    /// The classes the workflows were read with ([`Options::classes`]), by [`STAGE_WORKFLOWS`].
    pub classes: Classes,
    /// Each workflow, in path order, by [`STAGE_WORKFLOWS`] (files without `on`, shared components, aren't).
    pub workflows: Vec<Workflow>,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// What the extraction doesn't read.
    pub limitations: Vec<String>,
    /// More metadata of the extraction, beside its engine, gh-aw release, workflow count, compilers and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Workflows<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Workflows {
            cx,
            files: vec![],
            classes: Classes::default(),
            workflows: vec![],
            entities: vec![],
            relationships: vec![],
            limitations: LIMITATIONS.iter().map(|limitation| (*limitation).to_owned()).collect(),
            metadata: Map::new(),
        }
    }

    /// [`STAGE_FILES`]: finds the workflow files `paths` (default [`DEFAULT_PATHS`]) and `exclude` select
    /// ([`workflow_files`], [`Options`]).
    pub fn find_files(&mut self, paths: Option<&[String]>, exclude: &[String]) -> Result<()> {
        self.files = workflow_files(self.cx, paths, exclude)?;
        Ok(())
    }

    /// [`STAGE_WORKFLOWS`]: reads each workflow file ([`Workflow::read`]) with the classes `classes` declares
    /// ([`Options::classes`]); a file without `on` isn't a workflow.
    pub fn read_workflows(&mut self, classes: &Classes) -> Result<()> {
        let cx = self.cx;
        let read = reader(cx);
        self.classes = classes.clone();
        self.workflows.clear();
        for path in &self.files {
            let content = cx
                .read_source(path)
                .map_err(|error| failure::failing("A workflow file can't be read: check that it's a text file", Some(path), error))?;
            self.workflows.extend(Workflow::read(path, &content, classes, &read));
        }
        Ok(())
    }

    /// [`STAGE_LOCKS`]: checks each workflow's compiled lock file ([`Workflow::check_lock`]).
    pub fn check_locks(&mut self) -> Result<()> {
        let read = reader(self.cx);
        for workflow in &mut self.workflows {
            workflow.check_lock(&read);
        }
        Ok(())
    }

    /// [`STAGE_CAPABILITIES`]: derives what each workflow may do and how it runs ([`Workflow::describe`]), with the
    /// classes `classes` declares ([`Options::classes`]).
    pub fn derive_capabilities(&mut self, classes: &Classes) -> Result<()> {
        for workflow in &mut self.workflows {
            workflow.describe(classes);
        }
        Ok(())
    }

    /// [`STAGE_GROUPS`]: puts each workflow in the group `groups` gives it ([`Groups::assign`], [`Options::groups`]).
    pub fn group(&mut self, groups: &Groups) -> Result<()> {
        let named: Vec<(String, String)> = self
            .workflows
            .iter()
            .map(|workflow| (workflow.path.clone(), workflow.label().to_owned()))
            .collect();
        let grouped = groups.assign(&named);
        for workflow in &mut self.workflows {
            workflow.group = grouped.get(&workflow.path).cloned();
        }
        Ok(())
    }

    /// [`STAGE_GRAPH`]: each workflow's entity, a `group` entity per group containing its workflows, and `dispatches`
    /// from a workflow to the workflows in its directory its safe outputs start.
    pub fn draw(&mut self) -> Result<()> {
        let mut relationships = Vec::new();
        for workflow in &self.workflows {
            let from = format!("workflow:{}", workflow.path);
            let directory = dir(&workflow.path);
            for name in workflow.dispatched() {
                let target = self
                    .workflows
                    .iter()
                    .find(|other| other.label() == name && dir(&other.path) == directory);
                if let Some(target) = target {
                    relationships.push(relationship("dispatches", &from, &format!("workflow:{}", target.path)));
                }
            }
        }
        let mut members: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for workflow in &self.workflows {
            if let Some(group) = &workflow.group {
                relationships.push(relationship(
                    "contains",
                    &format!("group:{group}"),
                    &format!("workflow:{}", workflow.path),
                ));
                members.entry(group).or_default().push(workflow.label());
            }
        }
        self.entities = self.workflows.iter().map(Workflow::entity).collect();
        for (group, names) in members {
            self.entities.push(group_entity(group, names));
        }
        self.relationships = unique_relationships(relationships);
        Ok(())
    }

    /// The extraction: the entities and relationships, and metadata naming gh-aw's release, the workflow count, the
    /// compilers of their locks and the limitations.
    fn extraction(self) -> Value {
        let compilers: BTreeSet<&str> = self
            .workflows
            .iter()
            .filter_map(|workflow| workflow.lock.as_ref()?.compiler.as_deref())
            .collect();
        let mut metadata = self.metadata;
        metadata.insert("engine".into(), json!("gh-aw"));
        metadata.insert("ghAw".into(), fields::source());
        metadata.insert("workflows".into(), json!(self.workflows.len()));
        metadata.insert("compilers".into(), json!(compilers));
        metadata.insert("limitations".into(), json!(self.limitations));
        let mut extraction = extraction(SCHEMA, self.entities, self.relationships, Some(Value::Object(metadata)));
        extraction["vocabularies"] = json!([VOCABULARY]);
        extraction
    }
}

/// Reads a project-relative file of `cx`'s revision, or `None` when it doesn't have it, it is a directory or the path
/// climbs out of the project: how workflows, imports and lock files are read.
pub fn reader(cx: &Context) -> impl Fn(&str) -> Option<String> + '_ {
    move |path: &str| {
        if path.starts_with("..") || !cx.exists(path).ok()? || cx.is_dir(path).ok()? {
            return None;
        }
        cx.read_source(path).ok()
    }
}

/// The workflow files `paths` (default [`DEFAULT_PATHS`]) select without those `exclude` matches ([`Options::paths`],
/// [`Options::exclude`], each checked as its input is), in path order, README.md files left out. Its globs are the
/// anchors of the extraction's subject: one that selects no workflow ([`is_workflow`]) is missing, and with every one
/// missing (before the first workflow was added, or beside documentation and shared components alone) the workflows
/// are absent.
pub fn workflow_files(cx: &Context, paths: Option<&[String]>, exclude: &[String]) -> Result<Vec<String>> {
    let patterns = match paths {
        Some(paths) => {
            options::check_paths(paths)?;
            paths.to_vec()
        }
        None => DEFAULT_PATHS.iter().map(|pattern| (*pattern).to_owned()).collect(),
    };
    let exclude = globs(Some(&json!(exclude)), "inputs.exclude").map_err(|error| options::invalid_exclude(&error))?;
    let candidates: Vec<String> = cx
        .files()?
        .iter()
        .filter(|file| selectable(file))
        .filter(|file| !exclude.iter().any(|glob| glob.is_match(file)))
        .cloned()
        .collect();
    let paths = globs(Some(&json!(patterns)), "inputs.paths").map_err(|error| options::invalid_paths(&error))?;
    let selected: Vec<String> = candidates
        .into_iter()
        .filter(|file| paths.iter().any(|glob| glob.is_match(file)))
        .collect();
    // The subject is the workflows: markdown that is none (documentation, shared components) leaves them absent. A
    // file that can't be read counts, so reading it fails as it would without this check.
    let workflows: Vec<String> = selected
        .iter()
        .filter(|file| cx.read_source(file).map_or(true, |content| is_workflow(file, &content)))
        .cloned()
        .collect();
    for pattern in &patterns {
        // A declared one the revision lacks is a missing input even when another is there.
        if !cx.subject_matches(pattern, &workflows)? {
            cx.missing_input(pattern);
        }
    }
    Ok(selected)
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut workflows = Workflows::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut workflows)?;
    }
    Ok(workflows.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
