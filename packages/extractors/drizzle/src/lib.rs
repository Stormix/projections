//! Read PostgreSQL, MySQL and SQLite schemas from drizzle-kit migration snapshots.
//!
//! To customize [`defaults`], add a pass after [`PASS_SCHEMA`] to change the model
//! or after [`PASS_ENTITIES`] to annotate the output.
//!
//! ```no_run
//! use projections_extractor_drizzle::{PASS_ENTITIES, Pass, defaults, table_id};
//!
//! fn main() -> std::process::ExitCode {
//!     let soft_delete = Pass::new("soft-delete", |database| {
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
//!     projections_extractor_drizzle::main(defaults().after(PASS_ENTITIES, [soft_delete]))
//! }
//! ```

mod build;
pub mod folders;
pub mod journal;
pub mod locate;
pub mod model;
mod passes;

pub use build::{EVIDENCE, column_id, enum_id, extraction, table_id, view_id};
pub use locate::{Folder, Format};
pub use model::{
    At, Check, Column, Dialect, Enum, ForeignKey, Index, IndexColumn, PrimaryKey, Row, Schema, Table, Unique, View, schema_of,
};
pub use passes::{PASS_ENTITIES, PASS_FILES, PASS_ROWS, PASS_SCHEMA, Pass, Passes, defaults};

use anyhow::{Context as _, Result, bail};
use projections_extractor_sdk::{Context, Diagnostic, KeyLines, basename, database_extraction, parse_json, without_bom};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

pub const EXTRACTOR: &str = "drizzle-schema";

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

/// Shared state for the passes in one extraction.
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
    /// Extra metadata supplied by custom passes.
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

    fn candidates(&self) -> Result<Vec<String>> {
        let (cx, files, inputs) = (self.cx, self.cx.files()?, &self.cx.definition()["inputs"]);
        if let Some(out) = inputs.get("out") {
            let Some(out) = out.as_str() else {
                bail!("inputs.out must name the migrations folder")
            };
            return Ok(vec![locate::named(out)?]);
        }
        if let Some(config) = inputs.get("config") {
            let Some(config) = config.as_str() else {
                bail!("inputs.config must name a drizzle-kit config file")
            };
            if !cx.exists(config)? {
                cx.subject_found(config, false);
                return Ok(vec![]);
            }
            return Ok(vec![locate::config_folder(config, &cx.read_source(config)?)?]);
        }
        let mut found = vec![];
        for config in files.iter().filter(|file| locate::is_config(file)) {
            found.push(locate::config_folder(config, &cx.read_source(config)?)?);
        }
        found.extend(locate::discovered(files));
        found.sort();
        found.dedup();
        Ok(found)
    }

    /// If several folders contain migrations, select one with `inputs.out` or `inputs.config`.
    pub fn read_files(&mut self) -> Result<()> {
        let (cx, files) = (self.cx, self.cx.files()?);
        let candidates = self.candidates()?;
        let folders: Vec<Folder> = candidates.iter().map(|path| locate::folder(path, files)).collect();
        let holding: Vec<&Folder> = folders.iter().filter(|folder| folder.format.is_some()).collect();
        let folder = match holding.as_slice() {
            [] => {
                if folders.is_empty() && cx.definition()["inputs"].get("config").is_none() {
                    cx.subject_found(&format!("**/{}", journal::JOURNAL), false);
                    cx.subject_found("**/snapshot.json", false);
                }
                for folder in &folders {
                    cx.subject_found(&folder.path, false);
                }
                return Ok(());
            }
            [folder] => (*folder).clone(),
            several => bail!(
                "Drizzle migrations are in several folders ({}); choose one with inputs.out or inputs.config",
                several.iter().map(|folder| folder.path.as_str()).collect::<Vec<_>>().join(", ")
            ),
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
                let journal = cx.read_json(&path)?;
                let latest = journal::latest(&journal).with_context(|| format!("Cannot read {path}"))?;
                self.read.push(path);
                if let Some(tag) = latest {
                    let snapshot = folder.join(&journal::snapshot_of(tag));
                    if !cx.exists(&snapshot)? {
                        bail!("{} lists the migration {tag}, but its snapshot {snapshot} is missing", self.read[0]);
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
                let dialect = journal::dialect(&snapshot.json, &snapshot.path)?;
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
                let (dialect, rows) = folders::read(&migrations, |message| self.cx.warn(Diagnostic::new(message)))?;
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

    /// Append to any entities and relationships that earlier passes supplied.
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

fn read_snapshot(cx: &Context, path: &str, migration: &str) -> Result<Snapshot> {
    let source = cx.read_source(path)?;
    let json = parse_json(without_bom(&source)).with_context(|| format!("Cannot read the drizzle-kit snapshot {path}"))?;
    Ok(Snapshot {
        path: path.to_owned(),
        migration: migration.to_owned(),
        lines: KeyLines::json(&source),
        json,
    })
}

/// Run the supplied passes in order. The built-in uses [`defaults`].
pub fn extract(cx: &Context, passes: Passes) -> Result<Value> {
    passes.check()?;
    let mut database = Database::new(cx);
    for pass in &passes.0 {
        pass.run(&mut database)?;
    }
    database.extraction()
}

/// Run a custom Drizzle extractor over stdin and stdout.
pub fn main(passes: Passes) -> ExitCode {
    projections_extractor_sdk::main(EXTRACTOR, |cx| extract(cx, passes))
}
