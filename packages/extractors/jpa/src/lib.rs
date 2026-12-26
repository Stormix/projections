//! The core of the `jpa-schema` built-in, public so a team composes its own schema conventions on top of it rather than
//! fork it: the database schema that JPA (`javax.persistence` or `jakarta.persistence`) and Hibernate annotations on
//! Java and Kotlin entity classes describe, read statically. The sources are parsed by this crate's own skimming
//! parser, so extraction needs no JDK, no build and no trust. The mapping follows the JPA specification's defaults as
//! Hibernate applies them; what a running persistence unit adds beyond the annotations (XML mappings, dialect types) is
//! outside it, and the metadata says so.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory from the
//! definition's inputs, read once into [`Options`] ([`options`]): [`STAGE_FILES`] ([`files`]) reads and parses the
//! selected sources, [`STAGE_SCHEMA`] ([`schema_stage`]) maps their annotations to tables with the [`Naming`] strategy,
//! and [`STAGE_ENTITIES`] ([`entities_stage`]) draws them. A team's conventions are stages of its own: its own physical
//! naming strategy, as a `PhysicalNamingStrategy` of its own applies it, is the schema stage made with a [`Naming`] of
//! its own; a change to the tables mapped is a stage after it. [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_jpa::{STAGE_SCHEMA, defaults, schema_stage};
//!
//! fn main() -> std::process::ExitCode {
//!     projections_extractor_jpa::run(|options| {
//!         // A `PhysicalNamingStrategy` that prefixes every table, on top of the naming `inputs.naming` selects.
//!         let naming = options.naming.clone();
//!         let prefixed = naming.clone().tables(move |logical| format!("shop_{}", naming.table(logical)));
//!         defaults(options).replace(STAGE_SCHEMA, schema_stage(prefixed))
//!     })
//! }
//! ```

mod emit;
mod failure;
mod index;
mod jpa;
mod lex;
mod map;
mod model;
mod naming;
mod options;
mod parse;
mod pipeline;
mod sources;
mod syntax;

pub use index::Source;
pub use model::{Column, Enumeration, Foreign, Key, KeyKind, Origin, Schema, Span, Table, TableKey};
pub use naming::{NAMING_JPA, NAMING_SPRING_BOOT, Naming, snake_case};
pub use options::{Options, options};
pub use pipeline::{Databases, Pipeline, STAGE_ENTITIES, STAGE_FILES, STAGE_SCHEMA, Stage, defaults, entities_stage, files, schema_stage};
pub use sources::select;
pub use syntax::{Annotation, Arg, Expr, Field, Import, Kind as TypeKind, TypeDecl, TypeRef, Unit};

use anyhow::Result;
use index::Index;
use projections_extractor_sdk::{Context, database_extraction, pre_exported_snapshot, strings};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "jpa-schema";

/// The largest source file read, in bytes.
const MAX_SOURCE: usize = 32 * 1024 * 1024;

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 7] = [
    "Read statically from the annotations in the scanned sources, not from a running persistence unit or a live database: orm.xml and other XML mappings, programmatic configuration and schema migrations are not read.",
    "Physical names follow JPA's defaults or Spring Boot's snake_case naming (inputs.naming); a custom PhysicalNamingStrategy or ImplicitNamingStrategy is not applied.",
    "Column types are the declared Java or Kotlin types; dialect-specific SQL types are not inferred, and databaseType is only a declared columnDefinition.",
    "Field access only: mapping annotations on getters (property access) are not read, and a Kotlin @get: target is ignored.",
    "Not modeled: @SecondaryTable, @OrderColumn and map key columns, @MapsId, @Any, Hibernate @NaturalId and @Check, Bean Validation beyond @NotNull, collections inside an embeddable collection element, and generated constraint names.",
    "Types, superclasses and constants are resolved only among the scanned sources; what they don't declare is listed in metadata.unresolved.",
    "Annotation arguments are evaluated from literals and declared constants, with + on strings and integers and Kotlin templates of constant names; an argument evaluated any other way is listed in metadata.unresolved and JPA's default applies.",
];

/// Whether `source` may hold a JPA mapping: it names the persistence package.
fn mentions_persistence(source: &str) -> bool {
    source.contains("javax.persistence") || source.contains("jakarta.persistence")
}

/// Whether the extractor scans `path` when its inputs don't select sources: a
/// `.java` or `.kt` file outside test source sets.
pub fn discovers(path: &str) -> bool {
    sources::discovered(path)
}

/// Whether a Java or Kotlin source (by its `path`'s extension) declares a JPA
/// `@Entity` class: what `projections explore` proposes this extractor for.
pub fn declares_entity(path: &str, source: &str) -> bool {
    if !source.contains("Entity") || !mentions_persistence(source) {
        return false;
    }
    let Ok(unit) = parse::parse(source, path, path.ends_with(".kt")) else {
        return false;
    };
    // Each declaration with the types enclosing it, whose names its annotations see.
    let mut pending: Vec<(&syntax::TypeDecl, Vec<&syntax::TypeDecl>)> = unit.types.iter().map(|decl| (decl, Vec::new())).collect();
    while let Some((decl, outer)) = pending.pop() {
        let local = |name: &str| jpa::in_scope(&unit, &outer, name);
        let names = jpa::Names {
            unit: &unit,
            local: &local,
        };
        if jpa::find(names, &decl.annotations, jpa::Family::Persistence, "Entity", false).is_some() {
            return true;
        }
        let mut scope = outer.clone();
        scope.push(decl);
        pending.extend(decl.nested.iter().map(|nested| (nested, scope.clone())));
    }
    false
}

/// Parses the sources, given as repository-relative paths and contents. A file
/// that doesn't parse fails the extraction when it names the persistence
/// package, and is otherwise skipped: it can only hold enums and constants.
pub fn parse(sources: &[(String, String)]) -> Result<Vec<Source>> {
    let mut parsed = Vec::new();
    for (path, text) in sources {
        match parse::parse(text, path, path.ends_with(".kt")) {
            Ok(unit) => parsed.push(Source { path: path.clone(), unit }),
            Err(error) if mentions_persistence(text) => return Err(failure::unparsed(error)),
            Err(_) => {}
        }
    }
    Ok(parsed)
}

/// The physical schema the parsed `sources`' JPA mappings describe, with physical names by `naming`.
pub fn schema(sources: &[Source], naming: &Naming) -> Schema {
    map::Mapper::map(&Index::new(sources), naming.clone())
}

/// The `database/v0` entities and relationships of a mapped `schema`, whose spans are in `sources`.
pub fn entities(schema: &Schema, sources: &[Source]) -> (Vec<Value>, Vec<Value>) {
    emit::emit(schema, sources)
}

/// What stages share: the revision they read, the parsed sources, the naming strategy the schema was mapped with, the
/// schema, and the entities, relationships and metadata they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files.
    pub cx: &'c Context,
    /// The physical naming strategy the schema was mapped with, by [`STAGE_SCHEMA`], which the extraction's
    /// `metadata.naming` names.
    pub naming: Naming,
    /// The parsed sources, by [`STAGE_FILES`].
    pub sources: Vec<Source>,
    /// Whether [`STAGE_FILES`] found the sources by discovery, given no selection: the subject is then the sources that
    /// declare an entity, and a revision without one is absent. A selection decides presence as it's read.
    pub discovered: bool,
    /// The tables, columns, keys and enums the sources map, by [`STAGE_SCHEMA`].
    pub schema: Schema,
    /// The extraction's entities and relationships, by [`STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its framework, naming, sources, unresolved references and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            naming: Naming::jpa(),
            sources: vec![],
            discovered: false,
            schema: Schema::default(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The files stage: the Java and Kotlin sources the selections `sources` name (every one outside test sources
    /// without them) but those the globs `exclude` match, checked as `inputs.sources` and `inputs.exclude` are ([`select`]),
    /// read and parsed.
    pub fn read_files(&mut self, sources: Option<&[String]>, exclude: &[String]) -> Result<()> {
        let cx = self.cx;
        let files = cx.files()?;
        let selected = sources::select(cx, files, sources, exclude)?;
        self.discovered = sources.is_none();
        let sources = selected
            .into_iter()
            .map(|file| {
                // A source in a legacy encoding still parses: its identifiers and annotations are ASCII.
                let bytes = cx.read_bytes(&file, MAX_SOURCE).map_err(|error| {
                    failure::failing(
                        "A Java or Kotlin source can't be read: fix it, or leave it out with inputs.exclude",
                        Some(&file),
                        error,
                    )
                })?;
                Ok((file, String::from_utf8_lossy(&bytes).into_owned()))
            })
            .collect::<Result<Vec<_>>>()?;
        self.sources = parse(&sources)?;
        Ok(())
    }

    /// The schema stage: the sources' JPA mappings as tables, with physical names by `naming`, which
    /// [`Database::naming`] then records.
    pub fn map(&mut self, naming: &Naming) -> Result<()> {
        self.naming = naming.clone();
        self.schema = schema(&self.sources, naming);
        Ok(())
    }

    /// The entities stage: each table, its columns, keys and indexes, the foreign keys between them, and the enums
    /// columns store.
    pub fn draw(&mut self) -> Result<()> {
        let (entities, relationships) = entities(&self.schema, &self.sources);
        self.entities.extend(entities);
        self.relationships.extend(relationships);
        Ok(())
    }

    /// The extraction, before the SDK normalizes it.
    fn extraction(self) -> Value {
        extraction(
            &self.naming,
            &self.sources,
            &self.schema,
            self.entities,
            self.relationships,
            self.metadata,
        )
    }
}

/// The extraction of what `schema`, mapped from `sources` with `naming`, draws, before the SDK normalizes it.
fn extraction(
    naming: &Naming,
    sources: &[Source],
    schema: &Schema,
    entities: Vec<Value>,
    relationships: Vec<Value>,
    mut metadata: Map<String, Value>,
) -> Value {
    let mut files = BTreeSet::new();
    for table in &schema.tables {
        files.insert(table.span.file);
        files.extend(table.columns.iter().map(|column| column.span.file));
    }
    files.extend(schema.enums.values().map(|enumeration| enumeration.span.file));
    let paths: Vec<&str> = files.into_iter().map(|file| sources[file].path.as_str()).collect();
    metadata.insert("framework".into(), json!("jpa"));
    metadata.insert(
        "authority".into(),
        json!("JPA annotations in Java and Kotlin sources, parsed by Projections"),
    );
    metadata.insert("naming".into(), json!(naming.name()));
    metadata.insert("sources".into(), json!(paths));
    metadata.insert("limitations".into(), json!(LIMITATIONS));
    if !schema.unresolved.is_empty() {
        metadata.insert("unresolved".into(), json!(schema.unresolved));
    }
    json!({
        "protocolVersion": 0,
        "schema": "database/v0",
        "entities": entities,
        "relationships": relationships,
        "metadata": metadata,
    })
}

/// The `database/v0` extraction of `sources` (repository-relative paths and contents) by the default stages' mapping,
/// with physical names by `naming`, without a revision to read: what a test or a tool checks a mapping with. Its
/// `presence` is the extractor's to report, from the subject it checked ([`extract`]).
pub fn extract_sources(sources: &[(String, String)], naming: &Naming) -> Result<Value> {
    let parsed = parse(sources)?;
    let schema = schema(&parsed, naming);
    let (entities, relationships) = entities(&schema, &parsed);
    Ok(extraction(naming, &parsed, &schema, entities, relationships, Map::new()))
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
                "The schema snapshot can't be read: fix the file inputs.snapshot names, or export it again",
                Some(snapshot),
                error,
            )
        });
    }
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    let discovered = database.discovered;
    let extraction = database.extraction();
    if discovered {
        // Discovered, the subject is the sources that declare an entity: a revision without one (before the
        // application had any) is absent, and the globs it looked for are its missing inputs.
        let declaring: Vec<String> = match extraction["entities"].as_array().is_some_and(|items| !items.is_empty()) {
            true => strings(&extraction["metadata"]["sources"], "metadata.sources")?,
            false => Vec::new(),
        };
        cx.subject_matches_any(&sources::DISCOVERED, &declaring)?;
    }
    database_extraction(extraction)
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout (see
/// [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests;
