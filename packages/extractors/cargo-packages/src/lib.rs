//! The core of the `cargo-dependencies` built-in, public so a team composes its own dependency conventions on top of it
//! rather than fork it: a Cargo workspace's resolved package graph, direct and transitive, from `cargo metadata`. It
//! imports the metadata the definition names, or runs the repository's own Cargo (with trust) against the lockfile the
//! revision holds ([`resolve`]).
//!
//! The built-in is [`defaults`], a composition of named stages over [`Dependencies`], each made by its factory:
//! [`metadata`] ([`STAGE_METADATA`]) imports or resolves the metadata ([`Options::metadata`]), [`packages`]
//! ([`STAGE_PACKAGES`]) reads its packages with their stable IDs, what each depends on and the workspace's members
//! ([`model`]), and [`graph`] ([`STAGE_GRAPH`]) draws them. A team's conventions are stages of its own: one
//! before [`STAGE_GRAPH`] can leave packages out (its internal tooling crates, say), with every dependency on them; one
//! after it can draw what its conventions mean (which team owns a crate, a registry of its own) with IDs of its own.
//! [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_cargo_packages::{STAGE_GRAPH, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // The workspace's `xtask` crate builds it; it isn't part of what it ships.
//!     let shipped = Stage::new("shipped", |dependencies| {
//!         dependencies.packages.retain(|package| package.name != "xtask");
//!         Ok(())
//!     });
//!     projections_extractor_cargo_packages::run(|options| defaults(options).before(STAGE_GRAPH, [shipped]))
//! }
//! ```

mod constants;
mod failure;
mod model;
mod options;
mod pipeline;
mod resolve;

pub use constants::{
    APPROXIMATE, AUTHORITATIVE, DEPENDS_ON, EXTRACTOR, LOCAL, LOCKFILE, LOCKFILE_PATH_SINCE, MANIFEST, METADATA_VERSION, NORMAL, PACKAGE,
    PREFIX, RESOLVE, SCHEMA, SOURCE, STAGE_GRAPH, STAGE_METADATA, STAGE_PACKAGES, UNLOCKED,
};
pub use model::{Dependency, Kind, Model, Package, compatible_line, model, package_ids, source_identity, workspace_relative};
pub use options::{Metadata, Options, options, requires_trust};
pub use pipeline::{DependenciesFamily, Pipeline, Stage, defaults, graph, metadata, packages};
pub use resolve::{resolve, revision_lockfile};

use anyhow::Result;
use projections_extractor_sdk::{Context, extraction, key, path, read_json, relationship, unique_relationships};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::process::ExitCode;

/// What stages share: the revision they read, its cargo metadata, the packages and dependencies it describes, and the
/// entities, relationships and limitations they draw.
pub struct Dependencies<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// Whether the revision has the metadata or manifest the definition names, by [`STAGE_METADATA`]. A revision without
    /// it (before it was added) has no packages, and the stages after it draw nothing.
    pub present: bool,
    /// The `cargo metadata --format-version 1` document, imported or resolved, by [`STAGE_METADATA`].
    pub metadata: Value,
    /// Each resolved package, by [`STAGE_PACKAGES`]. A stage before [`STAGE_GRAPH`] can leave packages out, which leaves
    /// out every dependency from or to them, or change them.
    pub packages: Vec<Package>,
    /// Each package's dependencies, by [`STAGE_PACKAGES`].
    pub dependencies: Vec<Dependency>,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`]. A relationship drawn twice is kept once.
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// `metadata.limitations`, by [`STAGE_METADATA`]: what every resolve graph is, and whether the registry chose
    /// versions at extraction time.
    pub limitations: Vec<String>,
}

impl<'c> Dependencies<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Dependencies {
            cx,
            present: false,
            metadata: Value::Null,
            packages: vec![],
            dependencies: vec![],
            entities: vec![],
            relationships: vec![],
            limitations: vec![],
        }
    }

    /// The metadata stage: the metadata `metadata` imports, or Cargo's for its manifest, run with its Cargo and trust
    /// ([`resolve`]), with its limitations ([`Options::metadata`], checked as its inputs are).
    pub fn read_metadata(&mut self, metadata: &Metadata) -> Result<()> {
        options::check(metadata)?;
        let cx = self.cx;
        let declared = match metadata {
            Metadata::Imported(path) => path,
            Metadata::Resolved { manifest, .. } => manifest,
        };
        self.present = cx.subject_exists(declared)?;
        if !self.present {
            return Ok(());
        }
        self.limitations.push(RESOLVE.to_owned());
        match metadata {
            Metadata::Imported(path) => {
                self.metadata = read_json(cx.root(), path).map_err(|error| {
                    failure::failing(
                        "The cargo metadata file doesn't read as JSON: export it again with cargo metadata --format-version 1",
                        Some(path),
                        error,
                    )
                })?;
            }
            Metadata::Resolved { manifest, cargo } => {
                let manifest = path(cx.root(), manifest, false, false).map_err(|error| options::invalid("manifestPath", &error))?;
                let (metadata, limitation) = resolve(cx, &manifest, cargo)?;
                self.metadata = metadata;
                self.limitations.extend(limitation);
            }
        }
        Ok(())
    }

    /// The packages stage: the metadata's packages and dependencies ([`model`]).
    pub fn read_packages(&mut self) -> Result<()> {
        if self.present {
            let Model { packages, dependencies } = model(&self.metadata).map_err(|error| {
                failure::failing(
                    "The cargo metadata isn't cargo metadata's output as this extractor reads it: export it again with cargo metadata --format-version 1",
                    None,
                    error,
                )
            })?;
            (self.packages, self.dependencies) = (packages, dependencies);
        }
        Ok(())
    }

    /// The graph stage: each package, with its name, version, source and whether the workspace has it, and each
    /// dependency between two of them, with its name and kinds.
    pub fn draw(&mut self) {
        for package in &self.packages {
            let data =
                json!({"name": package.name, "version": package.version, "source": package.source, "workspaceMember": package.member});
            self.entities.push(entity(&package.id, PACKAGE, &package.name, data));
        }
        let drawn: BTreeSet<&str> = self.packages.iter().map(|package| package.id.as_str()).collect();
        for dependency in &self.dependencies {
            if !drawn.contains(dependency.from.as_str()) || !drawn.contains(dependency.to.as_str()) {
                continue;
            }
            let mut edge = relationship(DEPENDS_ON, &dependency.from, &dependency.to);
            edge["id"] = json!(key(&[DEPENDS_ON, &dependency.from, &dependency.to, &dependency.name]));
            edge["data"] = json!({"name": dependency.name, "kinds": dependency.kinds.iter().map(Kind::to_json).collect::<Vec<_>>()});
            self.relationships.push(edge);
        }
    }

    /// Adds an entity of `kind`, as the built-in draws them, with what Cargo resolved's confidence. An extension's
    /// entities use an ID prefix of its own, never [`PREFIX`].
    pub fn add_entity(&mut self, id: &str, kind: &str, label: &str, data: Value) {
        self.entities.push(entity(id, kind, label, data));
    }

    /// Adds a relationship of `kind` from `from` to `to`, as the built-in draws them.
    pub fn link(&mut self, kind: &str, from: &str, to: &str) {
        self.relationships.push(relationship(kind, from, to));
    }

    /// The entity with `id`, to change.
    pub fn entity(&mut self, id: &str) -> Option<&mut Value> {
        self.entities.iter_mut().find(|entity| entity["id"] == id)
    }

    /// The extraction: its entities, its relationships (each once), and its metadata, with its limitations when the
    /// revision has packages.
    pub fn into_extraction(self) -> Value {
        let mut metadata = json!({"source": SOURCE, "effective": true});
        if self.present {
            metadata["limitations"] = json!(self.limitations);
        }
        extraction(SCHEMA, self.entities, unique_relationships(self.relationships), Some(metadata))
    }
}

fn entity(id: &str, kind: &str, label: &str, data: Value) -> Value {
    json!({"id": id, "kind": kind, "label": label, "data": data, "confidence": AUTHORITATIVE})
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
