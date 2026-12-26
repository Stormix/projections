//! The core of the `terraform-infrastructure` built-in, public so a team composes its own conventions on top of it
//! rather than fork it: the infrastructure a revision's Terraform (or OpenTofu) plan leaves behind, from
//! `terraform show -json`. Every resource after apply, with the planned action that gets it there, joined by the
//! references in the configuration and grouped by module. Values Terraform marks sensitive are replaced. See
//! `docs/models/infrastructure-model.md`.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory:
//! [`plan_stage`] ([`STAGE_PLAN`]) reads the plan or state document ([`Options::plan`]: `inputs.planJsonPath`, or
//! `terraform plan` and `show` with trust), and [`graph_stage`] ([`STAGE_GRAPH`]) draws its resources, modules and
//! references. A team's conventions are stages of its own: one after [`STAGE_GRAPH`] can
//! annotate the resources from their values (an owner from their tags, say); one after [`STAGE_PLAN`] can change the
//! document. [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_terraform_plan::{STAGE_GRAPH, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // Each resource's `team` tag says who owns it.
//!     let owners = Stage::new("owners", |database| {
//!         for entity in &mut database.entities {
//!             if let Some(team) = entity["data"]["values"]["tags"]["team"].as_str().map(str::to_owned) {
//!                 entity["data"]["owner"] = team.into();
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_terraform_plan::run(|options| defaults(options).after(STAGE_GRAPH, [owners]))
//! }
//! ```

mod entity;
mod failure;
mod graph;
mod modules;
mod native;
mod options;
mod pipeline;
mod plan;
mod references;
mod sensitive;

pub use graph::infrastructure;
pub use modules::{module_of, module_parent};
pub use native::native;
pub use options::{Options, Plan, Run, options};
pub use pipeline::{Databases, Pipeline, STAGE_GRAPH, STAGE_PLAN, Stage, defaults, graph_stage, plan_stage};

use anyhow::Result;
use projections_extractor_sdk::{Context, read_json};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

#[cfg(test)]
use {
    plan::action,
    references::configuration::longest,
    sensitive::{Secrets, safe},
};

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "terraform-infrastructure";

/// The vocabulary every extraction declares, defined in `docs/models/infrastructure-model.md`.
pub const VOCABULARY: &str = "infrastructure/v0";

/// What a revision without the declared plan or configuration describes: no resources.
static ABSENT: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| json!({"format_version": "1.0"}));

/// What stages share: the revision they read, its plan or state document, and the entities, relationships and metadata
/// they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The `terraform show -json` document, by [`STAGE_PLAN`]: a plan's or a state's, or one without resources when the
    /// revision has neither the plan nor the configuration.
    pub document: Value,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// The extraction's metadata: its source, the references not resolved, the limitations and what was destroyed, by
    /// [`STAGE_GRAPH`], and any a stage adds.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            document: ABSENT.clone(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The plan stage: the document `plan` names, else the one `terraform plan` and `terraform show` write (with trust)
    /// for its saved plan or working directory ([`Options::plan`], checked as its inputs are).
    pub fn read_plan(&mut self, plan: &Plan) -> Result<()> {
        options::check(plan)?;
        let (cx, root) = (self.cx, self.cx.root());
        let document = match plan {
            Plan::Json(file) => {
                if !cx.subject_exists(file)? {
                    return Ok(());
                }
                read_json(root, file).map_err(|error| {
                    failure::failing(
                        "The plan or state JSON doesn't parse: export it again with terraform show -json",
                        Some(file),
                        error,
                    )
                })?
            }
            Plan::Terraform { terraform, run } => match native(root, terraform, run, cx)? {
                Some(document) => document,
                None => return Ok(()),
            },
        };
        self.document = document;
        Ok(())
    }

    /// The graph stage: each resource after apply, its module and the references between them.
    pub fn draw(&mut self) -> Result<()> {
        let mut drawn = infrastructure(&self.document).map_err(|error| {
            failure::failing(
                "The plan or state JSON isn't as Terraform writes it: export it again with terraform show -json",
                None,
                error,
            )
        })?;
        for (key, items) in [("entities", &mut self.entities), ("relationships", &mut self.relationships)] {
            items.extend(drawn[key].as_array_mut().map(std::mem::take).unwrap_or_default());
        }
        if let Some(metadata) = drawn["metadata"].as_object_mut() {
            self.metadata.extend(std::mem::take(metadata));
        }
        Ok(())
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    let mut extraction = projections_extractor_sdk::extraction(
        "architecture/v0",
        database.entities,
        database.relationships,
        Some(Value::Object(database.metadata)),
    );
    extraction["vocabularies"] = json!([VOCABULARY]);
    Ok(extraction)
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests;
