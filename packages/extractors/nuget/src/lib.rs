//! The core of the `nuget-dependencies` built-in, public so a team composes its own dependency conventions on top of it
//! rather than fork it: the resolved NuGet package graph of a revision's .NET projects, direct and transitive, from the
//! `project.assets.json` each restore writes. It imports the assets files the definition names, or restores each
//! project with the repository's own `dotnet` (with trust) into a private folder.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Dependencies`], each made by its factory, the
//! definition's inputs read once into [`Options`] ([`options`]): [`STAGE_ASSETS`] ([`assets`]) reads each project's
//! assets ([`import`] or [`restore`]), [`STAGE_GRAPH`] ([`graph`]) draws the projects, their target frameworks and what
//! each resolves, from the assets' typed facts ([`Project::name`], [`Project::targets`]), and [`STAGE_LIMITATIONS`]
//! ([`limitations`]) says how they were read and which projects were skipped. A team's conventions are stages of its own: one before
//! [`STAGE_GRAPH`] can leave projects out (its test or sample projects, say); one after it can draw what its
//! conventions mean (which team owns a package, a feed of its own) with IDs of its own. [`main`] runs a composition as
//! an extractor.
//!
//! ```no_run
//! use projections_extractor_nuget::{STAGE_GRAPH, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // The repository's test projects aren't part of what it ships.
//!     let shipped = Stage::new("shipped", |dependencies| {
//!         dependencies
//!             .projects
//!             .retain(|project| !project.name().is_ok_and(|name| name.ends_with(".Tests")));
//!         Ok(())
//!     });
//!     projections_extractor_nuget::main(|options| defaults(options).before(STAGE_GRAPH, [shipped]))
//! }
//! ```

mod assets;
mod constants;
mod failure;
mod graph;
mod json;
mod options;
mod paths;
mod pipeline;
mod restore;

pub use assets::{Library, Project, Target};
pub use constants::{
    AUTHORITATIVE, DEPENDS_ON, DIRECT_DEPENDENCY, EXTRACTOR, IMPORTED, LIBRARY_PREFIX, PACKAGE, PROJECT, PROJECT_PREFIX, PROJECT_REFERENCE,
    REFERENCES_PROJECT, RESOLVED, RESTORED, SCHEMA, SOURCE, STAGE_ASSETS, STAGE_GRAPH, STAGE_LIMITATIONS, TARGET_FRAMEWORK, TARGET_PREFIX,
    TARGETS,
};
pub use graph::{library_id, project_id, target_id};
pub use json::parse_assets;
pub use options::{Assets, DEFAULT_DOTNET, Options, options, requires_trust};
pub use pipeline::{DependenciesFamily, Pipeline, Stage, assets, defaults, graph, limitations};
pub use restore::{Restored, import, restore};

use anyhow::Result;
use projections_extractor_sdk::{Context, extraction, unique_relationships};
use serde_json::{Value, json};
use std::process::ExitCode;

/// What stages share: the revision they read, each project's assets, and the entities, relationships and limitations
/// they draw.
pub struct Dependencies<'c> {
    /// The extractor's context: the revision's files.
    pub cx: &'c Context,
    /// Whether the assets were restored for the revision rather than imported, by [`STAGE_ASSETS`].
    pub restored: bool,
    /// Each project's assets, by [`STAGE_ASSETS`]. A stage before [`STAGE_GRAPH`] can leave projects out, or add some.
    pub projects: Vec<Project>,
    /// The limitations naming the projects a restore skipped, with why, by [`STAGE_ASSETS`].
    pub skipped: Vec<String>,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`]. A relationship drawn twice is kept once.
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// `metadata.limitations`, by [`STAGE_LIMITATIONS`].
    pub limitations: Vec<String>,
}

impl<'c> Dependencies<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Dependencies {
            cx,
            restored: false,
            projects: vec![],
            skipped: vec![],
            entities: vec![],
            relationships: vec![],
            limitations: vec![],
        }
    }

    /// The assets stage: the assets files `assets` names ([`import`]), or each project restored ([`restore`], with
    /// trust), and the projects the restore skipped ([`Options::assets`]).
    pub fn read_assets(&mut self, assets: &Assets) -> Result<()> {
        self.restored = matches!(assets, Assets::Restore { .. });
        match assets {
            Assets::Restore { projects, dotnet } => {
                let Restored { projects, skipped } =
                    restore(self.cx, projects.as_deref(), dotnet).map_err(projections_extractor_dotnet_support::reported)?;
                (self.projects, self.skipped) = (projects, skipped);
            }
            Assets::Import(paths) => self.projects = import(self.cx, paths)?,
        }
        Ok(())
    }

    /// The limitations stage: how the assets were read ([`RESTORED`] or [`IMPORTED`]), then each project the restore
    /// skipped, with why.
    pub fn limit(&mut self) {
        self.limitations.push(if self.restored { RESTORED } else { IMPORTED }.to_owned());
        self.limitations.extend(self.skipped.iter().cloned());
    }

    /// Adds an entity of `kind` as the built-in draws them, with what the restore resolved's confidence. An
    /// extension's entities use an ID prefix of its own, never the built-in's.
    pub fn add_entity(&mut self, id: &str, kind: &str, label: &str, data: Value) {
        self.entities.push(graph::entity(id, kind, label, data));
    }

    /// Adds a relationship of `kind` from `from` to `to`, as the built-in draws them.
    pub fn link(&mut self, kind: &str, from: &str, to: &str) {
        self.relationships.push(projections_extractor_sdk::relationship(kind, from, to));
    }

    /// The entity with `id`, to change.
    pub fn entity(&mut self, id: &str) -> Option<&mut Value> {
        self.entities.iter_mut().find(|entity| entity["id"] == id)
    }

    /// The extraction: its entities, its relationships (each once), and its metadata.
    pub fn into_extraction(self) -> Value {
        extraction(
            SCHEMA,
            self.entities,
            unique_relationships(self.relationships),
            Some(json!({"source": SOURCE, "effective": true, "limitations": self.limitations})),
        )
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first, after the trust a restore requires: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    options::require_trust(cx)?;
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut dependencies = Dependencies::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut dependencies)?;
    }
    Ok(dependencies.into_extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::main`]). The built-in is `main(defaults)`.
pub fn main(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::main(EXTRACTOR, |cx| extract(cx, compose))
}
