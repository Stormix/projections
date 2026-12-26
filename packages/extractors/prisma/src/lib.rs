//! The core of the `prisma-schema` built-in, public so a team composes its own schema conventions on top of it rather
//! than fork it: the tables, columns, keys, indexes, relations and enums a Prisma schema declares, read by this crate's
//! own Prisma Schema Language parser. Prisma publishes no stable programmatic API for its schema (its schema engine's
//! WebAssembly interface changes without notice), and the schema language itself is a stable, documented format.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory: [`files`]
//! ([`STAGE_FILES`]) finds and reads the schema files ([`Options::schemas`]), [`parse_stage`] ([`STAGE_PARSE`]) parses
//! them into blocks, [`resolve_stage`] ([`STAGE_RESOLVE`]) resolves the blocks into one data model, [`entities`]
//! ([`STAGE_ENTITIES`]) draws it and [`conventions()`] ([`STAGE_CONVENTIONS`]) draws the definition's
//! [`conventions`](mod@conventions) on it ([`Options::conventions`]). Each block, field
//! and enum value keeps its documentation comments (`/// text`), where teams write their conventions, since Prisma
//! accepts no attributes of their own. A team's conventions are data in the definition (tier 1), CEL hooks (tier 2) or
//! stages of its own (tier 3): one after [`STAGE_ENTITIES`] can read the model's docs and annotate the entities they
//! are drawn as ([`table_id`], [`column_id`], [`enum_id`]). [`main`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_prisma::{STAGE_ENTITIES, Stage, column_id, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // `/// @pii` above a field marks its column as personal data.
//!     let pii = Stage::new("pii", |database| {
//!         let mut marked = Vec::new();
//!         for model in &database.schema.models {
//!             for field in model.fields.iter().filter(|field| field.is_column()) {
//!                 if field.docs.iter().any(|line| line.trim() == "@pii") {
//!                     marked.push(column_id(model, &field.name));
//!                 }
//!             }
//!         }
//!         for entity in database.entities.iter_mut().filter(|entity| marked.iter().any(|id| entity["id"] == *id)) {
//!             entity["data"]["pii"] = true.into();
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_prisma::main(|options| defaults(options).after(STAGE_ENTITIES, [pii]))
//! }
//! ```

mod contract;
pub mod conventions;
mod extract;
mod failure;
mod model;
mod options;
mod parse;
mod pipeline;

pub use extract::{column_id, database_type, enum_id, extraction, table_id};
pub use model::{Enum, File, Index, IndexField, IndexKind, Kind, Model, ModelField, Relation, Schema, resolve};
pub use options::{Options, options};
pub use parse::{Arg, Arity, Attribute, Block, BlockKind, EnumValue, Expr, Field, Span, TypeName, parse};
pub use pipeline::{
    Databases, Pipeline, STAGE_CONVENTIONS, STAGE_ENTITIES, STAGE_FILES, STAGE_PARSE, STAGE_RESOLVE, Stage, conventions, defaults,
    entities, files, parse_stage, resolve_stage,
};

use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic, database_extraction, fail, pre_exported_snapshot};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`main`] reports its failures under.
pub const EXTRACTOR: &str = "prisma-schema";

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 5] = [
    "Desired Prisma model, not a live database or migration history; no database connection, generation or Prisma installation is involved.",
    "Ignored (@ignore, @@ignore) and Unsupported fields are not columns; composite types are not relational columns.",
    "Implicit many-to-many relations are relationships, not invented physical join tables.",
    "Unnamed constraint identities use ordered database columns, not connector-generated SQL names; relationMode, mapped foreign-key names and implicit referential-action defaults are not inferred.",
    "Connector-specific capability checks (supported native types, index types and arguments per database) are left to Prisma.",
];

/// What the reader of a Prisma 8 contract always leaves out, listed in `metadata.limitations` instead.
const CONTRACT_LIMITATIONS: [&str; 5] = [
    "Prisma 8's committed contract (contract.json), not a live database, migration history or the schema source: nothing is emitted, run or connected to, so a contract out of date with its schema gives an extraction out of date too.",
    "The contract records no source locations or documentation comments: evidence names the contract without a line, and conventions read no documentation tags.",
    "Native types are inferred from the database types the contract records: one that restates its Prisma scalar's default (a String's text on PostgreSQL) reads as none.",
    "Implicit many-to-many relations are relationships, not their join tables.",
    "Keys with Prisma 7's conventional names are identified by their columns, as unnamed ones; an index Prisma 8 named itself by its content: its columns and their orders (or an expression index's SQL), type, options and predicate.",
];

/// The schema files discovered without `inputs.schema` or `inputs.schemas`.
const DISCOVERED: &str = "**/*.prisma";

/// Whether Prisma treats this source as a Prisma 8 contract, including its legacy directive.
pub fn is_prisma_8(source: &str) -> bool {
    // JavaScript's \s includes the BOM, but not the next-line character.
    let js_whitespace = |c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}';
    let source = source.trim_start_matches(js_whitespace);
    let Some(source) = source.strip_prefix("//") else {
        return false;
    };
    let source = source.trim_start_matches(' ');
    let Some(source) = source.strip_prefix("use ") else {
        return false;
    };
    let source = source.trim_start_matches(' ');
    let Some(suffix) = source.strip_prefix("prisma-8").or_else(|| source.strip_prefix("prisma-next")) else {
        return false;
    };
    suffix.chars().next().is_none_or(js_whitespace)
}

/// Repository-relative schema files: each path `selected` names ([`Options::schemas`], checked as `inputs.schemas` is)
/// is a file or a schema folder, whose `.prisma` files (including nested folders) form one schema; without a
/// selection, every `.prisma` file.
pub fn schema_files(cx: &Context, files: &[String], selected: Option<&[String]>) -> Result<Vec<String>> {
    let selected = match selected {
        Some(selected) => {
            options::check_schemas(selected)?;
            selected.to_vec()
        }
        None => {
            // A revision without any (before Prisma was adopted) has no schema.
            if !cx.subject_matches(DISCOVERED, files)? {
                return Ok(vec![]);
            }
            let mut discovered: Vec<String> = files.iter().filter(|s| s.ends_with(".prisma")).cloned().collect();
            discovered.sort();
            return Ok(discovered);
        }
    };
    let mut result = Vec::new();
    for selection in selected {
        let trimmed = selection.trim_end_matches('/');
        let unreadable = |error| {
            failure::failing(
                "A schema inputs.schemas names can't be read: name a schema file or folder within the project",
                None,
                error,
            )
        };
        // A revision without the file or folder (one before it was added) has no schema there.
        if !cx.subject_exists(trimmed).map_err(unreadable)? {
            continue;
        }
        if cx.is_dir(trimmed).map_err(unreadable)? {
            let prefix = format!("{trimmed}/");
            let mut folder: Vec<String> = files
                .iter()
                .filter(|f| f.starts_with(&prefix) && f.ends_with(".prisma"))
                .cloned()
                .collect();
            folder.sort();
            if folder.is_empty() {
                return Err(fail(
                    "A schema folder inputs.schemas names holds no .prisma files: name the folder that holds the schema",
                    Some(Diagnostic::new("The folder contains no .prisma files").at(trimmed, None)),
                ));
            }
            result.extend(folder);
        } else {
            result.push(selection);
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    result.retain(|file| seen.insert(file.clone()));
    Ok(result)
}

/// What stages share: the revision they read, its schema files, their blocks, the data model resolved from them, and
/// the entities, relationships and metadata they draw. More fields may come: start one with [`Database::new`].
#[non_exhaustive]
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The schema files, each its path and contents, by [`STAGE_FILES`].
    pub sources: Vec<(String, String)>,
    /// Each schema file's blocks, by [`STAGE_PARSE`].
    pub files: Vec<File>,
    /// The data model the files declare together, by [`STAGE_RESOLVE`].
    pub schema: Schema,
    /// The extraction's entities and relationships, by [`STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its framework, authority, sources and limitations.
    pub metadata: Map<String, Value>,
    /// The cost budget the extraction's convention hooks share, whether the definition's or stages of the library's.
    pub budget: std::sync::Arc<conventions::Meter>,
    /// The entities as the stages before the conventions drew them, which every hook sees as `entity`, so one
    /// convention's data never changes another's: kept by the first convention that runs.
    pub drawn: Option<Vec<Value>>,
    /// Whether [`Database::sources`] is a Prisma 8 project's contract, found by the files stage for its schema.
    prisma_8: bool,
    /// The Prisma 8 contract, parsed by the parse stage.
    contract: Option<Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            sources: vec![],
            files: vec![],
            schema: Schema::default(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
            budget: conventions::Meter::new(conventions::DEFAULT_BUDGET),
            drawn: None,
            prisma_8: false,
            contract: None,
        }
    }

    /// The files stage: the schema files `schemas` names ([`Options::schemas`], checked as `inputs.schemas` is: a
    /// folder's `.prisma` files, nested ones included), or every `.prisma` file, read. Prisma 8 schema files (marked
    /// `// use prisma-8`) are read as the contract Prisma emits from them, which the project commits: the
    /// `contract.json` beside them, else the revision's only one.
    pub fn read_files(&mut self, schemas: Option<&[String]>) -> Result<()> {
        if let Some(schemas) = schemas {
            options::check_schemas(schemas)?;
        }
        let (cx, files) = (self.cx, self.cx.files()?);
        self.sources = schema_files(cx, files, schemas)?
            .into_iter()
            .map(|file| {
                let source = cx.read_source(&file).map_err(|error| {
                    failure::failing("A Prisma schema file can't be read as text: save it as UTF-8", Some(&file), error)
                })?;
                Ok((file, source))
            })
            .collect::<Result<Vec<_>>>()?;
        let marked: Vec<String> = self
            .sources
            .iter()
            .filter(|(_, source)| is_prisma_8(source))
            .map(|(path, _)| path.clone())
            .collect();
        if marked.is_empty() {
            return Ok(());
        }
        if let Some((path, _)) = self.sources.iter().find(|(_, source)| !is_prisma_8(source)) {
            return Err(fail(
                "Prisma 8 and earlier Prisma schema files are read as one: name the schema to read with inputs.schema",
                Some(Diagnostic::new(format!("This file isn't Prisma 8, and {} is", marked[0])).at(path, None)),
            ));
        }
        let path = contract::locate(files, &marked)?;
        let text = contract::read(cx, &path)?;
        self.sources = vec![(path, text)];
        self.prisma_8 = true;
        Ok(())
    }

    /// The parse stage: each schema file's blocks, with their documentation comments.
    pub fn parse(&mut self) -> Result<()> {
        if self.prisma_8 {
            let (path, text) = &self.sources[0];
            self.contract = Some(contract::parse(path, text)?);
            self.files = vec![];
            return Ok(());
        }
        self.files = parsed(&self.sources)?;
        Ok(())
    }

    /// The resolve stage: the files' blocks as one validated data model.
    pub fn resolve(&mut self) -> Result<()> {
        if let Some(contract) = &self.contract {
            let path = &self.sources[0].0;
            self.schema = model::resolve_contract(contract).map_err(|reason| {
                fail(
                    "A Prisma 8 contract.json can't be read: emit it again with `prisma contract emit` and commit it",
                    Some(Diagnostic::new(reason).at(path, None)),
                )
            })?;
            return Ok(());
        }
        self.schema = resolve(&self.files)?;
        Ok(())
    }

    /// The entities stage: each table and view, its columns, keys and indexes, the relations between them, and the
    /// enums.
    pub fn draw(&mut self) -> Result<()> {
        let paths: Vec<String> = self.sources.iter().map(|(path, _)| path.clone()).collect();
        let (entities, relationships) = if self.contract.is_some() {
            extract::contract_extraction(&self.schema, &paths)?
        } else {
            extraction(&self.schema, &paths)?
        };
        self.entities.extend(entities);
        self.relationships.extend(relationships);
        Ok(())
    }
}

/// Parses schema files, given as repository-relative paths and contents.
fn parsed(sources: &[(String, String)]) -> Result<Vec<File>> {
    if let Some((path, _)) = sources.iter().find(|(_, source)| is_prisma_8(source)) {
        return Err(fail(
            "A Prisma 8 schema is read from the contract Prisma emits from it, not parsed: read it from the revision, with the contract.json it commits",
            Some(Diagnostic::new("This file opts into Prisma 8").at(path, None)),
        ));
    }
    let mut files = Vec::new();
    for (index, (path, source)) in sources.iter().enumerate() {
        files.push(File {
            path: path.clone(),
            blocks: parse(source, path, index)?,
        });
    }
    Ok(files)
}

/// The extraction of `sources`' entities and relationships, before the SDK normalizes it.
/// `contract` is the Prisma 8 contract they were read from, if they were.
fn assemble(
    sources: &[(String, String)],
    contract: Option<&Value>,
    entities: Vec<Value>,
    relationships: Vec<Value>,
    mut metadata: Map<String, Value>,
) -> Value {
    let paths: Vec<String> = sources.iter().map(|(path, _)| path.clone()).collect();
    metadata.insert("framework".into(), json!("prisma"));
    match contract {
        Some(contract) => {
            let version = &contract["formatVersion"];
            metadata.insert(
                "authority".into(),
                json!(format!("Prisma 8 contract (formatVersion {version}), as Prisma emitted it")),
            );
        }
        None => {
            metadata.insert("authority".into(), json!("Prisma schema language, parsed by Projections"));
        }
    }
    metadata.insert("sources".into(), json!(paths));
    let limitations: &[&str] = if contract.is_some() { &CONTRACT_LIMITATIONS } else { &LIMITATIONS };
    metadata.insert("limitations".into(), json!(limitations));
    json!({
        "protocolVersion": 0,
        "schema": "database/v0",
        "entities": entities,
        "relationships": relationships,
        "metadata": metadata,
    })
}

/// Parses schema files, given as repository-relative paths and contents: the default stages' extraction, without a
/// revision to read.
pub fn extract_sources(sources: &[(String, String)]) -> Result<Value> {
    let schema = resolve(&parsed(sources)?)?;
    let paths: Vec<String> = sources.iter().map(|(path, _)| path.clone()).collect();
    let (entities, relationships) = extraction(&schema, &paths)?;
    Ok(assemble(sources, None, entities, relationships, Map::new()))
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`]. With a snapshot ([`Options::snapshot`]), it is the pre-exported schema, read
/// without parsing.
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let options = options(cx.definition())?;
    let pipeline = compose(&options);
    pipeline.check()?;
    if let Some(snapshot) = &options.snapshot {
        return pre_exported_snapshot(cx, snapshot).map_err(|error| {
            failure::failing(
                "The snapshot inputs.snapshot names isn't a database extraction: export it again",
                Some(snapshot),
                error,
            )
        });
    }
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    database_extraction(assemble(
        &database.sources,
        database.contract.as_ref(),
        database.entities,
        database.relationships,
        database.metadata,
    ))
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::main`]). The built-in is `main(defaults)`.
pub fn main(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::main(EXTRACTOR, |cx| extract(cx, compose))
}
