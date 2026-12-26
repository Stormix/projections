//! The core of the `go-orm-schema` built-in, public so a team composes its own schema conventions on top of it rather
//! than fork it: the tables, columns, keys and indexes the models a Go application registers with xorm or GORM declare
//! in their struct tags, read from its source with no Go toolchain, no build and no database, as `database/v0`.
//!
//! Models are found where the code registers them (xorm's `RegisterModel`, `Sync` and `Sync2`, GORM's `AutoMigrate`;
//! only `RegisterModel` of xorm's when the code keeps that list), resolved through each file's imports. A call counts
//! only when it's provably made on the ORM ([`prove`]): on a value of its package's types, or one obtained from one,
//! and `RegisterModel` only as a function of a package that imports xorm; a function of another package that happens
//! to be named `Sync` registers nothing. Tables are
//! named by a `TableName()` method returning a literal, else by the ORM's naming (xorm's configured mapper, GORM's
//! pluralized snake case). Foreign keys are the ones GORM associations declare, and `<table>_id` columns linked to the
//! table they name, marked inferred.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory: [`files`]
//! ([`STAGE_FILES`]) reads the Go sources and modules, [`models_stage`] ([`STAGE_MODELS`]) resolves the registered
//! models into tables, [`conventions()`] ([`STAGE_CONVENTIONS`]) applies the definition's
//! [`conventions`](mod@conventions) (a table naming rule, as data) and [`entities`] ([`STAGE_ENTITIES`])
//! draws them ([`Options`]). Beyond
//! what a convention says, a team's conventions are stages of its own: a naming strategy of its own renames the tables
//! the ORM named ([`Model::named`] says which a `TableName()` named) after [`STAGE_MODELS`], with the ORMs' own naming
//! ([`gorm_name`], [`plural`], [`Mapper`]) at hand. [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_go_orm::{STAGE_MODELS, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // GORM's `NamingStrategy{TablePrefix: "shop_"}`: every table the ORM names is prefixed.
//!     let prefix = Stage::new("table-prefix", |database| {
//!         for model in database.models.iter_mut().filter(|model| !model.named) {
//!             model.table = format!("shop_{}", model.table);
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_go_orm::run(|options| defaults(options).after(STAGE_MODELS, [prefix]))
//! }
//! ```

mod build;
pub mod conventions;
mod failure;
mod lex;
mod model;
mod naming;
mod options;
mod pipeline;
mod proof;
mod read;
mod tags;

pub use build::extraction;
pub use model::{Association, Column, Index, Key, Model, Models, Module, Shape, models};
pub use naming::{Mapper, gorm as gorm_name, plural};
pub use options::{Options, options};
pub use pipeline::{
    Databases, Pipeline, STAGE_CONVENTIONS, STAGE_ENTITIES, STAGE_FILES, STAGE_MODELS, Stage, conventions, defaults, entities, files,
    models_stage,
};
pub use proof::prove;
pub use read::{Binding, Bound, Call, Field, File, MapperTarget, Orm, Registration, Scope, Step, Struct, Type, declares, read};
pub use tags::{Spec, orm_of, spec as tag_spec, value as tag_value};

use anyhow::Result;
use projections_extractor_sdk::{Context, database_extraction};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "go-orm-schema";

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 5] = [
    "The data model the registered structs declare, not a live database: columns come from exported fields and their xorm or gorm tags, and a database type is known only where a tag names it.",
    "Models are those passed to RegisterModel, Sync, Sync2 or AutoMigrate as new(T), &T{} or T{}, with only RegisterModel's for xorm when some file calls it (a direct Sync or Sync2 is then a schema change, such as a migration's); models registered from a slice, a variable or another module aren't found, and are listed in metadata.unresolved when the call names them. \
     A call counts only when it is provably made on the ORM: Sync, Sync2 and AutoMigrate on a value declared with, or obtained from, the xorm or GORM package's types, \
     and RegisterModel as a function of a package that imports xorm; a call on a value whose type isn't declared in the source read (a field of a struct from another module, or the result of a function that isn't Go source in the repository) is missed.",
    "Tables are named by a TableName() method that returns a string literal, else by the ORM's naming: xorm's mapper as SetMapper configures it (SnakeMapper by default), GORM's pluralized snake case (singular with SingularTable). Table prefixes and custom naming strategies aren't applied.",
    "xorm declares no foreign keys, so a <table>_id column is linked to the table it names (or GORM's plural of it), marked inferred (data.inferred, confidence derived); one named otherwise (owner_id for a user) isn't linked. GORM associations' foreign keys are declared.",
    "Embedded structs (xorm extends, GORM's embedded fields and gorm.Model) are read as the table's own columns, and one from another module is listed in metadata.unresolved; any other struct field (an xorm embedded struct without extends, such as a JSON column, or a GORM field tagged with a type or serializer) is one column.",
];

/// Directories whose Go files aren't the application's: dependencies and test data.
const IGNORED: [&str; 3] = ["vendor", "testdata", "node_modules"];

/// The suffix of a Go test file.
const TEST_SUFFIX: &str = "_test.go";

/// The sources discovered without `inputs.paths`.
const DISCOVERED: &str = "**/*.go";

/// A Go module's file, whose `module` directive gives the import path of the packages under its directory.
const GO_MOD: &str = "go.mod";

/// The module path a `go.mod` declares (`module example.com/forge`, quoted or not).
fn module_path(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("module")?;
        let path = rest.split("//").next()?.trim().trim_matches(|c| c == '"' || c == '`');
        (!path.is_empty() && rest.starts_with(char::is_whitespace)).then(|| path.to_owned())
    })
}

/// Whether `path` is a Go source of the application: not a test, nor under a dependency or test data directory.
fn application_source(path: &str) -> bool {
    path.ends_with(".go") && !path.ends_with(TEST_SUFFIX) && !path.split('/').any(|segment| IGNORED.contains(&segment))
}

/// The module a `go.mod` file at `path` declares.
fn module(path: &str, text: &str) -> Option<Module> {
    let directory = path.strip_suffix(GO_MOD)?.trim_end_matches('/').to_owned();
    Some(Module {
        directory,
        path: module_path(text)?,
    })
}

fn is_go_mod(path: &str) -> bool {
    path == GO_MOD || path.ends_with(&format!("/{GO_MOD}"))
}

/// The paths of `sources` that register models, as [`declares`] reads them, or keep the list of xorm models.
fn registering(sources: &[File]) -> Vec<String> {
    let declares = read::declares(sources);
    sources
        .iter()
        .filter(|file| !file.unnamed_registries.is_empty() || file.registrations.iter().any(&declares))
        .map(|file| file.path.clone())
        .collect()
}

fn under(path: &str, directory: &str) -> bool {
    let directory = directory.trim_start_matches("./").trim_end_matches('/');
    directory.is_empty() || directory == "." || path == directory || path.starts_with(&format!("{directory}/"))
}

/// What stages share: the revision they read, its Go sources and modules, the models they register, and the entities,
/// relationships and metadata they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The Go sources read, and the paths of those that register models, by [`STAGE_FILES`].
    pub sources: Vec<File>,
    pub registering: Vec<String>,
    /// The Go modules the revision's `go.mod` files declare, by [`STAGE_FILES`].
    pub modules: Vec<Module>,
    /// Whether `<table>_id` columns are linked to the table they name ([`Options::infer_foreign_keys`]), by
    /// [`STAGE_ENTITIES`].
    pub infer: bool,
    /// The registered models, as tables, by [`STAGE_MODELS`].
    pub models: Vec<Model>,
    /// The model references not resolved, each `(file, line, why)`, by [`STAGE_MODELS`].
    pub unresolved: Vec<(String, usize, String)>,
    /// The extraction's entities and relationships, by [`STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its framework, sources, unresolved references and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            sources: vec![],
            registering: vec![],
            modules: vec![],
            infer: true,
            models: vec![],
            unresolved: vec![],
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The files stage: the Go sources `paths` selects (every application source by default) but those `exclude`
    /// names ([`Options`], each checked as its input is), the modules `go.mod` files declare, and which of the
    /// sources' calls are made on an ORM ([`prove`]). A revision that registers no models has no schema.
    pub fn read_files(&mut self, paths: Option<&[String]>, exclude: &[String]) -> Result<()> {
        if let Some(paths) = paths {
            options::check_paths(paths)?;
        }
        options::check_exclude(exclude)?;
        let (cx, files) = (self.cx, self.cx.files()?);
        let selected = paths;
        let excluded = exclude;
        let chosen = |file: &str| {
            application_source(file)
                && selected.as_ref().is_none_or(|paths| paths.iter().any(|path| under(file, path)))
                && !excluded.iter().any(|path| under(file, path))
        };
        let unreadable =
            |path: &str, error| failure::failing("A Go source file can't be read as text: save it as UTF-8", Some(path), error);
        for path in files.iter().filter(|file| chosen(file)) {
            let source = cx.read_source(path).map_err(|error| unreadable(path, error))?;
            self.sources.push(read::read(path, &source));
        }
        for path in files.iter().filter(|file| is_go_mod(file)) {
            let text = cx.read_source(path).map_err(|error| unreadable(path, error))?;
            self.modules.extend(module(path, &text));
        }
        proof::prove(&mut self.sources, &self.modules);
        self.registering = registering(&self.sources);
        // A revision that registers no models (before the application had any) has no schema.
        match &selected {
            None => {
                cx.subject_matches(DISCOVERED, &self.registering)?;
            }
            Some(paths) => {
                for path in *paths {
                    let exists = cx.subject_exists(path).map_err(|error| {
                        failure::failing(
                            "A path inputs.paths names can't be read: name a directory or file within the project",
                            None,
                            error,
                        )
                    })?;
                    // A declared one the revision lacks is a missing input even when another is there.
                    if !exists {
                        cx.missing_input(path);
                    }
                }
            }
        }
        Ok(())
    }

    /// The models stage: each registered model, resolved through its file's imports, as a table named by its
    /// `TableName()` or its ORM's naming.
    pub fn resolve_models(&mut self) -> Result<()> {
        let found = model::models(&self.sources, &self.modules);
        self.models.extend(found.models);
        self.unresolved.extend(found.unresolved);
        Ok(())
    }

    /// The entities stage: each table, its columns, keys and indexes, and the foreign keys between them, with
    /// `<table>_id` columns linked to the table they name when `infer` ([`Options::infer_foreign_keys`]).
    pub fn draw(&mut self, infer: bool) -> Result<()> {
        self.infer = infer;
        let (entities, relationships) = build::extraction(&self.models, infer);
        self.entities.extend(entities);
        self.relationships.extend(relationships);
        Ok(())
    }

    /// The extraction, with a diagnostic when model references weren't resolved.
    fn extraction(self) -> Result<Value> {
        if !self.unresolved.is_empty() {
            self.cx.diagnose(&format!(
                "{} model references weren't resolved; they are listed in metadata.unresolved",
                self.unresolved.len()
            ));
        }
        let mut orms: Vec<&str> = self.models.iter().map(|model| model.orm.name()).collect();
        orms.sort_unstable();
        orms.dedup();
        let mut metadata = self.metadata.clone();
        metadata.insert("framework".into(), json!(orms.join(", ")));
        metadata.insert(
            "authority".into(),
            json!("Go struct tags of the registered xorm and GORM models, read statically by Projections"),
        );
        metadata.insert("sources".into(), json!(self.registering));
        metadata.insert(
            "unresolved".into(),
            json!(
                self.unresolved
                    .iter()
                    .map(|(source, line, reason)| json!({"source": source, "line": line, "reason": reason}))
                    .collect::<Vec<_>>()
            ),
        );
        metadata.insert("limitations".into(), json!(LIMITATIONS));
        database_extraction(json!({
            "protocolVersion": 0,
            "schema": "database/v0",
            "entities": self.entities,
            "relationships": self.relationships,
            "metadata": metadata,
        }))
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
    database.extraction()
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

/// The Go sources of `files` (each a repository-relative path and its text; the `go.mod` files among them name the
/// modules) that register models with xorm or GORM, as this extractor reads registrations, across files: explore
/// proposes it only where some file does. Tests and sources under vendor or testdata directories never do.
pub fn registering_sources(files: impl IntoIterator<Item = (String, String)>) -> Vec<String> {
    let (mut sources, mut modules) = (Vec::new(), Vec::new());
    for (path, text) in files {
        if is_go_mod(&path) {
            modules.extend(module(&path, &text));
        } else if application_source(&path) {
            sources.push(read::read(&path, &text));
        }
    }
    proof::prove(&mut sources, &modules);
    registering(&sources)
}

#[cfg(test)]
mod tests {
    use super::application_source;

    #[test]
    fn application_sources_leave_out_tests_and_dependencies() {
        assert!(application_source("models/actions/runner_group.go"));
        assert!(!application_source("models/actions/runner_group_test.go"));
        assert!(!application_source("vendor/xorm.io/xorm/engine.go"));
        assert!(!application_source("models/testdata/fixture.go"));
        assert!(!application_source("README.md"));
    }
}
