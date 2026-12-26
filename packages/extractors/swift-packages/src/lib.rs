//! The core of the `swift-package-dependencies` built-in, public so a team composes its own package conventions on top
//! of it rather than fork it: a Swift package's graph, its products and targets, what each target depends on, and the
//! packages it uses with the versions `Package.resolved` pins. It reads `Package.swift` without running it by default
//! ([`statically`]); SwiftPM's own evaluation (`swift package dump-package`, with trust) is opt-in, and dump-package
//! output generated elsewhere can be imported.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Dependencies`], each made by its factory:
//! [`packages`] ([`STAGE_PACKAGES`]) reads the root package and every local package it depends on inside the project
//! ([`read`]), [`pins`] ([`STAGE_PINS`]) reads its `Package.resolved`, [`graph`] ([`STAGE_GRAPH`]) draws each package's
//! targets and products, what each target depends on and the external packages they come from, and
//! [`limitations_stage`] ([`STAGE_LIMITATIONS`]) says which version-specific manifests a static read left out. A team's conventions are stages of its own: one before [`STAGE_GRAPH`] can change the manifests it draws
//! (leave out its test targets, say); one after it can draw what its conventions mean (which team owns a target, a
//! layer its directories encode) with IDs of its own. [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_swift_packages::{STAGE_GRAPH, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // The package's test targets aren't part of what it ships.
//!     let shipped = Stage::new("shipped", |dependencies| {
//!         for package in &mut dependencies.packages {
//!             package.manifest.targets.retain(|target| target.kind != "test");
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_swift_packages::run(|options| defaults(options).before(STAGE_GRAPH, [shipped]))
//! }
//! ```

mod constants;
mod graph;
mod options;
mod packages;
mod pipeline;

pub use constants::{
    AUTHORITATIVE, DEPENDS_ON, EXTERNAL_PACKAGE, EXTRACTOR, INCLUDES, MANIFEST, PREFIX, PRODUCT, RESOLVED, SCHEMA, STAGE_GRAPH,
    STAGE_LIMITATIONS, STAGE_PACKAGES, STAGE_PINS, TARGET, VARIANT_EXTENSION, VARIANT_PREFIX,
};
pub use graph::{product_id, target_id};
pub use options::{Options, mode, options, requires_trust};
pub use packages::{Mode, Package, Read, dumped, join, limitations, local_dir, read, statically};
pub use pipeline::{DependenciesFamily, Pipeline, Stage, defaults, graph, limitations_stage, packages, pins};
pub use projections_extractor_swift_support::Pin;
pub use projections_extractor_swift_support::manifest::{
    Condition, Dependency, DependencyKind, Manifest, Product, Requirement, Source, Target, TargetDependency,
};
pub use projections_extractor_swift_support::packages::id as external_id;

use anyhow::Result;
use projections_extractor_sdk::{Context, extraction};
use serde_json::{Value, json};
use std::process::ExitCode;

/// What stages share: the revision they read, its packages and pins, and the entities, relationships, unresolved
/// dependencies and limitations they draw.
pub struct Dependencies<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The root package's project-relative directory (`inputs.root`), by [`STAGE_PACKAGES`].
    pub root: String,
    /// How the manifests are read, by [`STAGE_PACKAGES`].
    pub mode: Mode,
    /// Whether the revision has the root package (or the dump-package output it imports), by [`STAGE_PACKAGES`]. A
    /// revision without it (before it was added) has no graph, and the stages after it draw nothing.
    pub present: bool,
    /// The root package, then each local package it depends on, by [`STAGE_PACKAGES`]. A stage before [`STAGE_GRAPH`] can
    /// change their manifests, leave packages out or add some.
    pub packages: Vec<Package>,
    /// The root package's `Package.resolved`, when the revision has one, by [`STAGE_PINS`].
    pub resolved: Option<String>,
    /// The versions it pins, by [`STAGE_PINS`].
    pub pins: Vec<Pin>,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`], each sorted by ID. A relationship drawn twice is
    /// kept once.
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// `[from ID, name]` for each target dependency, or product target, that names nothing the manifests declare, by
    /// [`STAGE_GRAPH`].
    pub unresolved: Vec<Value>,
    /// `metadata.limitations`, by [`STAGE_LIMITATIONS`].
    pub limitations: Vec<String>,
}

impl<'c> Dependencies<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Dependencies {
            cx,
            root: String::new(),
            mode: Mode::Static,
            present: false,
            packages: vec![],
            resolved: None,
            pins: vec![],
            entities: vec![],
            relationships: vec![],
            unresolved: vec![],
            limitations: vec![],
        }
    }

    /// The packages stage: the root directory `root` and how to read its manifests, `mode` ([`Options`], each checked
    /// and normalized as its input is), whether the revision has the package, and the packages [`read`] finds.
    pub fn read_packages(&mut self, root: &str, mode: &Mode) -> Result<()> {
        self.root = options::package_root(root)?;
        options::check_mode(mode)?;
        self.mode = mode.clone();
        let declared = match &self.mode {
            Mode::Imported(path) => path.clone(),
            _ => join(&self.root, MANIFEST),
        };
        self.present = self.cx.subject_exists(&declared)?;
        if self.present {
            self.packages = read(self.cx, root, &self.mode)?;
        }
        Ok(())
    }

    /// The pins stage: the versions the `Package.resolved` of the root package in `root` ([`Options::root`], checked and
    /// normalized as `inputs.root` is) pins, when the revision has one.
    pub fn read_pins(&mut self, root: &str) -> Result<()> {
        let resolved = join(&options::package_root(root)?, RESOLVED);
        if self.present && self.cx.exists(&resolved)? {
            self.pins = projections_extractor_swift_support::resolved::read_file(self.cx, &resolved)?;
            self.resolved = Some(resolved);
        }
        Ok(())
    }

    /// The graph stage: each package's targets and products, the targets each product includes, what each target
    /// depends on, and the external packages they come from, with what [`Dependencies::pins`] pins.
    pub fn draw(&mut self) {
        if !self.present {
            return;
        }
        let graph = graph::Graph::build(&self.packages, &self.pins);
        self.entities.extend(graph.entities);
        self.relationships.extend(graph.relationships);
        self.unresolved.extend(graph.unresolved);
    }

    /// The limitations stage: the version-specific manifests each statically read package also has ([`limitations`]).
    pub fn limit(&mut self) -> Result<()> {
        if self.present {
            self.limitations.extend(limitations(self.cx, &self.packages)?);
        }
        Ok(())
    }

    /// Adds an entity of `kind`, as the built-in draws them, with what the manifests declare's confidence. An
    /// extension's entities use an ID prefix of its own, never [`PREFIX`].
    pub fn add_entity(&mut self, id: &str, kind: &str, label: &str, data: Value) {
        self.entities
            .push(json!({"id": id, "kind": kind, "label": label, "data": data, "confidence": AUTHORITATIVE}));
    }

    /// Adds a relationship of `kind` from `from` to `to`, as the built-in draws them.
    pub fn link(&mut self, kind: &str, from: &str, to: &str) {
        self.relationships.push(projections_extractor_sdk::relationship(kind, from, to));
    }

    /// The entity with `id`, to change.
    pub fn entity(&mut self, id: &str) -> Option<&mut Value> {
        self.entities.iter_mut().find(|entity| entity["id"] == id)
    }

    /// The extraction: its entities, its relationships (each once), and its metadata: the packages read, the
    /// `Package.resolved` read (when the revision has the package), the dependencies that resolve to nothing and the
    /// limitations.
    pub fn into_extraction(self) -> Value {
        let mut metadata = json!({
            "packages": self.packages.iter().map(Package::describe).collect::<Vec<_>>(),
            "unresolved": self.unresolved,
        });
        if self.present {
            metadata["resolved"] = json!(self.resolved);
        }
        if !self.limitations.is_empty() {
            metadata["limitations"] = json!(self.limitations);
        }
        extraction(
            SCHEMA,
            self.entities,
            projections_extractor_sdk::unique_relationships(self.relationships),
            Some(metadata),
        )
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut dependencies = Dependencies::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut dependencies)?;
    }
    Ok(dependencies.into_extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests;
