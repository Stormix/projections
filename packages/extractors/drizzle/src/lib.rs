//! Read PostgreSQL, MySQL and SQLite schemas from drizzle-kit migration snapshots.
//!
//! This crate is provisional. The TypeScript package `@githubnext/projections-drizzle` will replace it when it ships.
//!
//! The built-in is [`defaults`], its stages each made by its factory: [`files`] ([`STAGE_FILES`]) finds the
//! migrations folder ([`Options::out`], [`Options::config`], or discovered) and reads its snapshots, [`rows`]
//! ([`STAGE_ROWS`]) rebuilds the latest DDL rows, [`schema`] ([`STAGE_SCHEMA`]) builds the model and [`entities`]
//! ([`STAGE_ENTITIES`]) draws it. The definition's inputs are read once, into [`Options`], and a stage gets its part
//! when it's made. To customize it, add a stage after [`STAGE_SCHEMA`] to change the model or after
//! [`STAGE_ENTITIES`] to annotate the output.
//!
//! ```no_run
//! use projections_extractor_drizzle::{STAGE_ENTITIES, Stage, defaults, table_id};
//!
//! fn main() -> std::process::ExitCode {
//!     let soft_delete = Stage::new("soft-delete", |database| {
//!         let marked: Vec<String> = database
//!             .schema
//!             .tables
//!             .iter()
//!             .filter(|table| table.column("deleted_at").is_some())
//!             .map(table_id)
//!             .collect();
//!         for entity in database.entities.iter_mut().filter(|entity| marked.iter().any(|id| entity["id"] == *id)) {
//!             entity["data"]["softDelete"] = true.into();
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_drizzle::run(|options| defaults(options).after(STAGE_ENTITIES, [soft_delete]))
//! }
//! ```

mod build;
mod failure;
pub mod folders;
pub mod journal;
pub mod locate;
pub mod model;
mod options;
mod pipeline;

pub use build::{EVIDENCE, column_id, enum_id, extraction, table_id, view_id};
pub use locate::{Folder, Format};
pub use model::{
    At, Check, Column, Dialect, Enum, ForeignKey, Index, IndexColumn, PrimaryKey, Row, Schema, Table, Unique, View, schema_of,
};
pub use options::{Options, options};
pub use pipeline::{Pipeline, STAGE_ENTITIES, STAGE_FILES, STAGE_ROWS, STAGE_SCHEMA, Stage, defaults, entities, files, rows, schema};

use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic, KeyLines, basename, database_extraction, fail, parse_json, without_bom};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

pub const EXTRACTOR: &str = "drizzle-schema";

/// The summary of a snapshot for a dialect this extractor doesn't read.
const UNSUPPORTED_DIALECT: &str =
    "A drizzle-kit snapshot is for a database this extractor doesn't read: it reads PostgreSQL, MySQL and SQLite";

/// Included in `metadata.limitations` for every extraction.
pub const LIMITATIONS: [&str; 5] = [
    "The schema of the latest migration drizzle-kit generated, read from its snapshot: not the TypeScript schema (a change not yet generated isn't seen), and not a live database.",
    "PostgreSQL, MySQL and SQLite (with Turso) snapshots are read; SingleStore, MSSQL, CockroachDB and Gel aren't. drizzle-kit 0.x snapshots must be of the versions 0.31 writes (`drizzle-kit up` upgrades older ones).",
    "Sequences, roles, row-level security policies, privileges and views' columns aren't drawn, and neither are views drizzle-kit doesn't manage (`.existing()`).",
    "A constraint name drizzle-kit made itself (`<table>_<columns>_fk`, `_fkey`, `_unique`, `_key`) isn't shown, and a primary key's never is, so the same schema reads the same from drizzle-kit 0.x and 1.0.",
    "An index's operator classes, storage parameters and nulls ordering aren't drawn; checks and partial indexes are their SQL, without their table's own qualifier.",
];

pub struct Snapshot {
    pub path: String,
    /// The 0.x journal tag or the 1.0 migration folder name.
    pub migration: String,
    pub json: Value,
    pub lines: KeyLines,
}

/// Shared state for the stages in one extraction.
pub struct Database<'c> {
    pub cx: &'c Context,
    /// `None` if no migration folder was found.
    pub folder: Option<Folder>,
    /// Additional sources such as the 0.x journal.
    pub read: Vec<String>,
    /// The latest 0.x snapshot or all 1.0 snapshots in folder order.
    pub snapshots: Vec<Snapshot>,
    pub dialect: Option<Dialect>,
    pub rows: Vec<Row>,
    pub schema: Schema,
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// Extra metadata supplied by custom stages.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            folder: None,
            read: vec![],
            snapshots: vec![],
            dialect: None,
            rows: vec![],
            schema: Schema::default(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    fn candidates(&self, out: Option<&str>, config: Option<&str>) -> Result<Vec<String>> {
        let (cx, files) = (self.cx, self.cx.files()?);
        if let Some(out) = out {
            return Ok(vec![locate::named(out)?]);
        }
        if let Some(config) = config {
            if !cx.exists(config)? {
                cx.subject_found(config, false);
                return Ok(vec![]);
            }
            return Ok(vec![locate::config_folder(config, &read_config(cx, config)?)?]);
        }
        let mut found = vec![];
        for config in files.iter().filter(|file| locate::is_config(file)) {
            found.push(locate::config_folder(config, &read_config(cx, config)?)?);
        }
        found.extend(locate::discovered(files));
        found.sort();
        found.dedup();
        Ok(found)
    }

    /// The migrations folder `out` names, else the one the config file `config` names, else the one discovered
    /// ([`Options`]), and its snapshots. If several folders contain migrations, select one with `inputs.out` or
    /// `inputs.config`.
    pub fn read_files(&mut self, out: Option<&str>, config: Option<&str>) -> Result<()> {
        let (cx, files) = (self.cx, self.cx.files()?);
        let candidates = self.candidates(out, config)?;
        let folders: Vec<Folder> = candidates.iter().map(|path| locate::folder(path, files)).collect();
        let holding: Vec<&Folder> = folders.iter().filter(|folder| folder.format.is_some()).collect();
        let folder = match holding.as_slice() {
            [] => {
                if folders.is_empty() && config.is_none() {
                    cx.subject_found(&format!("**/{}", journal::JOURNAL), false);
                    cx.subject_found("**/snapshot.json", false);
                }
                for folder in &folders {
                    cx.subject_found(&folder.path, false);
                }
                return Ok(());
            }
            [folder] => (*folder).clone(),
            several => {
                return Err(fail(
                    "Drizzle migrations are in several folders: choose one with inputs.out or inputs.config",
                    Some(Diagnostic::new(format!(
                        "The folders holding migrations are {}",
                        several.iter().map(|folder| folder.path.as_str()).collect::<Vec<_>>().join(", ")
                    ))),
                ));
            }
        };
        if folder.stale_journal {
            cx.warn(Diagnostic::new(format!(
                "Using drizzle-kit 1.0 migration folders in {} and ignoring the 0.x {}",
                folder.path,
                journal::JOURNAL
            )));
        }
        match folder.format {
            Some(Format::Journal) => {
                let path = folder.join(journal::JOURNAL);
                cx.subject_found(&path, true);
                let unreadable = |error| {
                    failure::failing(
                        "The drizzle-kit journal can't be read: restore it, or generate the migrations again with drizzle-kit",
                        Some(&path),
                        error,
                    )
                };
                let journal = cx.read_json(&path).map_err(unreadable)?;
                let latest = journal::latest(&journal).map_err(unreadable)?;
                self.read.push(path);
                if let Some(tag) = latest {
                    let snapshot = folder.join(&journal::snapshot_of(tag));
                    if !cx.exists(&snapshot)? {
                        return Err(fail(
                            "The drizzle-kit journal lists a migration whose snapshot is missing: restore the snapshot, or generate the migrations again",
                            Some(
                                Diagnostic::new(format!("It lists the migration {tag}, but its snapshot {snapshot} is missing"))
                                    .at(&self.read[0], None),
                            ),
                        ));
                    }
                    self.snapshots.push(read_snapshot(cx, &snapshot, tag)?);
                }
            }
            Some(Format::Folders) => {
                for path in &folder.snapshots {
                    cx.subject_found(path, true);
                    let migration = basename(locate::directory(path));
                    self.snapshots.push(read_snapshot(cx, path, migration)?);
                }
            }
            None => unreachable!("folders holding migrations have a format"),
        }
        self.folder = Some(folder);
        Ok(())
    }

    /// Rebuild the latest DDL rows, replaying PostgreSQL changes when needed.
    pub fn read_rows(&mut self) -> Result<()> {
        let Some(folder) = &self.folder else { return Ok(()) };
        match folder.format {
            Some(Format::Journal) => {
                let Some(snapshot) = self.snapshots.last() else { return Ok(()) };
                let dialect = journal::dialect(&snapshot.json, &snapshot.path).map_err(|error| {
                    failure::failing(
                        "A drizzle-kit snapshot isn't one drizzle-kit wrote: restore it, or generate the migrations again",
                        None,
                        error,
                    )
                })?;
                self.rows = journal::rows(&snapshot.json, self.snapshots.len() - 1, &snapshot.lines, dialect);
                self.dialect = Some(dialect);
            }
            Some(Format::Folders) => {
                let migrations: Vec<folders::Migration> = self
                    .snapshots
                    .iter()
                    .enumerate()
                    .map(|(index, snapshot)| folders::Migration {
                        index,
                        folder: &snapshot.migration,
                        path: &snapshot.path,
                        snapshot: &snapshot.json,
                        lines: &snapshot.lines,
                    })
                    .collect();
                let (dialect, rows) = folders::read(&migrations, |message| self.cx.warn(Diagnostic::new(message))).map_err(|error| {
                    failure::failing(
                        "The drizzle-kit migration history can't be rebuilt: fix the snapshot the first error names, or generate the migrations again",
                        None,
                        error,
                    )
                })?;
                self.rows = rows;
                self.dialect = Some(dialect);
            }
            None => {}
        }
        Ok(())
    }

    pub fn read_schema(&mut self) -> Result<()> {
        if let Some(dialect) = self.dialect {
            self.schema = schema_of(dialect, &self.rows);
        }
        Ok(())
    }

    /// Append to any entities and relationships that earlier stages supplied.
    pub fn draw(&mut self) -> Result<()> {
        let sources: Vec<String> = self.snapshots.iter().map(|snapshot| snapshot.path.clone()).collect();
        let (entities, relationships) = extraction(&self.schema, &sources);
        self.entities.extend(entities);
        self.relationships.extend(relationships);
        Ok(())
    }

    fn extraction(self) -> Result<Value> {
        let mut metadata = self.metadata;
        metadata.insert("framework".into(), json!("drizzle"));
        metadata.insert("authority".into(), json!("drizzle-kit migration snapshots, read by Projections"));
        let mut sources = self.read;
        sources.extend(self.snapshots.iter().map(|snapshot| snapshot.path.clone()));
        metadata.insert("sources".into(), json!(sources));
        if let Some(folder) = &self.folder {
            metadata.insert("migrations".into(), json!(folder.path));
            metadata.insert("format".into(), json!(folder.format.map(Format::name)));
            if let Some(latest) = self.snapshots.last() {
                metadata.insert("latest".into(), json!(latest.migration));
            }
        }
        if let Some(dialect) = self.dialect {
            metadata.insert("dialect".into(), json!(dialect.name()));
        }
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

/// The drizzle-kit config file `config`'s text.
fn read_config(cx: &Context, config: &str) -> Result<String> {
    cx.read_source(config).map_err(|error| {
        failure::failing(
            "The drizzle-kit config file can't be read as text: save it as UTF-8, or set inputs.out to the migrations folder",
            Some(config),
            error,
        )
    })
}

fn read_snapshot(cx: &Context, path: &str, migration: &str) -> Result<Snapshot> {
    let read = |error| {
        failure::failing(
            "A drizzle-kit snapshot isn't JSON: restore it, or generate the migrations again with drizzle-kit",
            Some(path),
            error,
        )
    };
    let source = cx.read_source(path).map_err(|error| {
        failure::failing(
            "A drizzle-kit snapshot can't be read: save it as UTF-8, at most 32 MiB, or generate the migrations again with drizzle-kit",
            Some(path),
            error,
        )
    })?;
    let json = parse_json(without_bom(&source)).map_err(read)?;
    Ok(Snapshot {
        path: path.to_owned(),
        migration: migration.to_owned(),
        lines: KeyLines::json(&source),
        json,
    })
}

/// Run the stages `compose(options)` gives, in order, the definition's inputs read into [`Options`] first. The built-in
/// uses [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    database.extraction()
}

/// Run a custom Drizzle extractor, `compose(options)`, over stdin and stdout. The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
