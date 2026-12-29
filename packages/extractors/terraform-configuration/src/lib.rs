//! The core of the `terraform-modules` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: the resources, data sources, module calls, variables, outputs and locals a repository's Terraform modules
//! declare in `.tf` files, and the references between them. Every directory with `.tf` files is a module: the root,
//! `modules/*`, examples and wrappers alike. Nothing runs: no Terraform, no providers, no network; the files are parsed
//! with `hcl-edit`. This is what the code declares, not what a plan would change (that is `terraform-infrastructure`).
//! See `docs/models/infrastructure-model.md`.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory: [`files`]
//! ([`STAGE_FILES`]) selects the `.tf` files [`Options`] include and don't exclude, [`configuration`]
//! ([`STAGE_CONFIGURATION`]) reads them into modules and declarations, with the values of names that hold a secret
//! ([`Database::secret`]) replaced, and [`graph_stage`] ([`STAGE_GRAPH`]) draws them. The definition's inputs are read
//! once, into [`Options`], and a stage gets its part when it's made. A team's conventions are stages of its own: the names
//! its secrets go by are a rule it sets before [`STAGE_CONFIGURATION`]; a change to the declarations read is a stage after
//! it, and an annotation of the entities one after [`STAGE_GRAPH`] ([`entity_id`], [`module_id`]). [`run`] runs a
//! composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_terraform_configuration::{STAGE_CONFIGURATION, Stage, defaults, sensitive_name};
//! use std::rc::Rc;
//!
//! fn main() -> std::process::ExitCode {
//!     // A database DSN holds its password, though its name doesn't say so.
//!     let dsn = Stage::new("dsn", |database| {
//!         database.secret = Rc::new(|name| sensitive_name(name) || name.ends_with("_dsn"));
//!         Ok(())
//!     });
//!     projections_extractor_terraform_configuration::run(|options| defaults(options).before(STAGE_CONFIGURATION, [dsn]))
//! }
//! ```

mod configuration;
mod expressions;
mod failure;
mod graph;
mod options;
mod pipeline;
mod references;
#[cfg(feature = "scripts")]
pub mod script;
mod urls;
mod values;

pub use configuration::{Configuration, Declaration, Kind, Module, Use, configures_root, read};
pub use graph::{entity_id, graph, module_id};
pub use options::{Options, options};
pub use pipeline::{
    Databases, Pipeline, STAGE_CONFIGURATION, STAGE_FILES, STAGE_GRAPH, Stage, configuration, defaults, files, graph_stage,
};
pub use values::{SENSITIVE, Secret, sensitive_name, values, written};

use anyhow::Result;
use projections_extractor_sdk::{Context, globs};
use serde_json::{Map, Value, json};
use std::process::ExitCode;
use std::rc::Rc;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "terraform-modules";

/// The vocabulary every extraction declares, defined in `docs/models/infrastructure-model.md`.
pub const VOCABULARY: &str = "infrastructure/v0";

/// Files never read: modules `terraform init` downloaded.
const DEFAULT_EXCLUDES: [&str; 1] = ["**/.terraform/**"];

/// What stages share: the revision they read, its `.tf` files, the rule for names that hold a secret, the modules read,
/// and the entities, relationships and metadata they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The `.tf` files to read, by [`STAGE_FILES`].
    pub files: Vec<String>,
    /// Whether a name holds a secret, whose value written out in full is never copied: [`sensitive_name`] unless a
    /// stage changes it.
    pub secret: Rc<Secret>,
    /// The modules the files declare, by [`STAGE_CONFIGURATION`].
    pub configuration: Configuration,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// The extraction's metadata: its source, the modules, the references not resolved and the limitations, by
    /// [`STAGE_GRAPH`], and any a stage adds.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            files: vec![],
            secret: Rc::new(sensitive_name),
            configuration: Configuration::default(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The files stage: the `.tf` files `include` selects (every one when it names none) but those `exclude` and
    /// `.terraform` directories hold ([`Options`]).
    pub fn select_files(&mut self, include: &[String], exclude: &[String]) -> Result<()> {
        let include = globs(Some(&json!(include)), "inputs.include").map_err(|error| options::invalid("include", &error))?;
        let mut exclude = globs(Some(&json!(exclude)), "inputs.exclude").map_err(|error| options::invalid("exclude", &error))?;
        exclude.extend(globs(Some(&json!(DEFAULT_EXCLUDES)), "default excludes")?);
        self.files = self
            .cx
            .files()?
            .iter()
            .filter(|file| file.ends_with(".tf"))
            .filter(|file| include.is_empty() || include.iter().any(|glob| glob.is_match(file)))
            .filter(|file| !exclude.iter().any(|glob| glob.is_match(file)))
            .cloned()
            .collect();
        Ok(())
    }

    /// The configuration stage: each module's declarations, their values as written but those of names that hold a
    /// secret, and their references.
    pub fn read_configuration(&mut self) -> Result<()> {
        let cx = self.cx;
        let files: Vec<&str> = self.files.iter().map(String::as_str).collect();
        self.configuration = read(&files, |file| cx.read_source(file), &*self.secret)?;
        Ok(())
    }

    /// The graph stage: each module and declaration, and the references between them.
    pub fn draw(&mut self) -> Result<()> {
        let mut drawn = graph(&self.configuration);
        for (key, items) in [("entities", &mut self.entities), ("relationships", &mut self.relationships)] {
            items.extend(drawn[key].as_array_mut().map(std::mem::take).unwrap_or_default());
        }
        if let Some(metadata) = drawn["metadata"].as_object_mut() {
            self.metadata.extend(std::mem::take(metadata));
        }
        Ok(())
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into
/// [`Options`] first: the built-in's, for [`defaults`].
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
    // The repository is what it describes, so it is always present.
    extraction["presence"] = json!("present");
    Ok(extraction)
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests;
