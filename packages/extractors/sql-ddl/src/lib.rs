//! The core of the `sql-schema` built-in, public so a team composes its own schema conventions on top of it rather than
//! fork it, and the SQL reader `rails-schema` reads `db/structure.sql` with: the tables, views, columns, keys, indexes,
//! checks, foreign keys and enum types a schema written in SQL declares, read statically without a database.
//!
//! Its parts are public and typed, each usable on its own:
//!
//! - **parse** ([`Script`]): a file's SQL, in a [`Dialect`] (PostgreSQL, MySQL, SQLite, SQL Server or Oracle), as its statements, each with
//!   its tokens, its comments and sqlparser's tree; a statement the parser doesn't know has no tree, and the next one
//!   still parses.
//! - **order** ([`Layout`]): the migrations a tool runs from a directory, in its order: Flyway, golang-migrate, dbmate,
//!   goose, Liquibase formatted SQL, Atlas, DbUp, Reylo Migrate (by its `reylo.lock`) and plain numbered files.
//! - **apply** ([`apply()`]): one statement's change to the [`Schema`] so far, by [`Rules`]; `CREATE`, `ALTER` and
//!   `DROP` of tables, views, indexes and enum types, renames, `COMMENT ON` and extensions.
//! - **types** ([`types`]): the columns whose type the dialect doesn't have and no statement declares, a typo that
//!   still parses.
//! - **model** ([`model`]): the schema as `database/v0` entities and relationships, the `database` renderer's.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory from its
//! part of the [`Options`]: [`files`] ([`STAGE_FILES`]) finds the schema files and migrations and orders them,
//! [`dialect_stage`] ([`STAGE_DIALECT`]) chooses the dialect, [`apply_stage`] ([`STAGE_APPLY`]) applies each statement,
//! [`types_stage`] ([`STAGE_TYPES`]) reports columns of types nothing declares and [`tables`] ([`STAGE_TABLES`]) draws
//! the tables. A team's conventions are stages of its own: a statement only it writes is a
//! [`Handler`] it gives the apply stage ([`Apply`]); what its comments or names mean is a stage after it that reads
//! [`Database::schema`]. [`run`] runs a composition as an extractor. Nothing here executes SQL or connects to a
//! database.
//!
//! ```no_run
//! use projections_extractor_sql_ddl::{STAGE_APPLY, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // `-- @owner payments` above a `CREATE TABLE` names the team that owns the table.
//!     let owners = Stage::new("owners", |database| {
//!         for table in &mut database.schema.tables {
//!             let owner = table.comments.iter().find_map(|c| c.strip_prefix("@owner ")).map(str::to_owned);
//!             if let Some(owner) = owner {
//!                 table.data.insert("owner".into(), owner.into());
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_sql_ddl::run(|options| defaults(options).after(STAGE_APPLY, [owners]))
//! }
//! ```

pub mod apply;
mod batches;
pub mod constants;
pub mod dialect;
mod expressions;
mod files;
pub mod layout;
pub mod model;
pub mod names;
pub mod normalize;
mod options;
mod pipeline;
pub mod schema;
pub mod script;
#[cfg(feature = "scripts")]
pub mod scripting;
pub mod text;
pub mod types;
mod unchosen;
pub mod values;

pub use apply::{Rules, apply, ignorable, is_data};
pub use dialect::{Detection, Dialect};
pub use files::{BOOKKEEPING, Kind, SqlFile, bookkeeping, sqlc_config};
pub use layout::{Layout, Migration, Ordered};
pub use options::{Options, options};
pub use pipeline::{
    Databases, Pipeline, STAGE_APPLY, STAGE_DIALECT, STAGE_FILES, STAGE_TABLES, STAGE_TYPES, Stage, apply_stage, defaults, dialect_stage,
    files, tables, types_stage,
};
pub use schema::{
    Column, Constraint, Default, ForeignKey, Generated, Identity, Named, Origin, Schema, Skipped, TABLE_KINDS, Table, defines_table,
};
pub use script::{Comment, Script, Statement, SyntaxError};
pub use sqlparser;
pub use unchosen::{discovered_schema, unchosen_migrations, unchosen_schemas};

use anyhow::Result;
use constants::{MAX_DIAGNOSTICS, MAX_LISTED_UNKNOWN_TYPES};
use projections_extractor_sdk::database::Emitter;
use projections_extractor_sdk::{Context, database_extraction};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which its evidence and failures are reported under.
pub const EXTRACTOR: &str = "sql-schema";

/// What the extraction always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 4] = [
    "The schema the SQL files declare, applied in order without a database: not a live database's, and nothing is executed.",
    "Functions, procedures, packages, triggers, policies, grants and statements that change rows are listed in metadata.skipped, not interpreted; so are statements the dialect's parser doesn't read. Sequences are listed in metadata.sequences.",
    "Column types and defaults are shown as the SQL writes them, types lower-cased; a type a domain or another statement defines isn't resolved.",
    "A migration tool's own bookkeeping tables (flyway_schema_history, schema_migrations, goose_db_version and the like) are left out.",
];

/// A statement of a team's own that the default applier doesn't know: given the schema so far, the statement and the
/// file it's in, it applies it and says whether it read it. Handlers are tried in order before [`apply()`].
pub type Handler = Box<dyn Fn(&mut Schema, &Statement, &str) -> bool>;

/// What the apply stage applies statements with ([`apply_stage`]): the [`Rules`] that say which statements and tables
/// it applies, and a team's [`Handler`]s, tried in order before the default applier. The default applies every
/// statement it knows, without [`BOOKKEEPING`] tables, and has no handlers; a team's are the apply stage made with its
/// own (`defaults(options).replace(STAGE_APPLY, apply_stage(options.exclude.clone(), apply))`).
pub struct Apply {
    pub rules: Rules,
    pub handlers: Vec<Handler>,
}

impl std::default::Default for Apply {
    fn default() -> Self {
        Apply {
            rules: Rules::default().excluding(bookkeeping),
            handlers: vec![],
        }
    }
}

/// What stages share: the revision they read, its SQL files in order, the dialect, the schema applied, and the items
/// drawn.
pub struct Database<'c> {
    /// The extractor's context: the revision's files.
    pub cx: &'c Context,
    /// The files to apply, in order, by [`STAGE_FILES`]: schema files, then migrations as their layout orders them.
    pub files: Vec<SqlFile>,
    /// The migrations' layout, when there are migrations.
    pub layout: Option<Layout>,
    /// Files in a migration directory that don't run, each with why.
    pub ignored: Vec<(String, String)>,
    /// The dialect, by [`STAGE_DIALECT`] unless an earlier stage or the files stage (from sqlc's `engine`) set it.
    pub dialect: Option<Dialect>,
    /// How [`STAGE_DIALECT`] chose it, when it detected it.
    pub detection: Option<Detection>,
    /// The schema after every file, by [`STAGE_APPLY`].
    pub schema: Schema,
    /// The extraction's items, drawn by [`STAGE_TABLES`].
    pub emitter: Emitter,
    /// More metadata of the extraction.
    pub metadata: Map<String, Value>,
    /// More of what the extraction leaves in doubt, listed in `metadata.limitations` after [`LIMITATIONS`]: by
    /// [`STAGE_TYPES`], how many columns have a type nothing declares.
    pub limitations: Vec<String>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            files: vec![],
            layout: None,
            ignored: vec![],
            dialect: None,
            detection: None,
            schema: Schema::default(),
            emitter: Emitter::new(),
            metadata: Map::new(),
            limitations: vec![],
        }
    }

    /// The dialect stage: `dialect` ([`Options::dialect`]), else one already chosen, else the one the files' syntax
    /// shows.
    pub fn choose_dialect(&mut self, dialect: Option<Dialect>) -> Result<()> {
        if let Some(dialect) = dialect {
            self.dialect = Some(dialect);
        }
        if self.dialect.is_none() {
            let mut detection = Dialect::detect(self.files.iter().map(|file| file.sql.as_str()));
            if self.files.is_empty() {
                detection.assumed = None;
            }
            if let Some(assumed) = &detection.assumed {
                self.cx.diagnose(&format!("Dialect: {assumed}; set inputs.dialect to choose one"));
            }
            self.dialect = Some(detection.dialect);
            self.detection = Some(detection);
        }
        Ok(())
    }

    /// The apply stage: each file's statements in order, each by the first of `handlers` that reads it, else (unless
    /// [`ignorable`]) [`apply()`] by `rules` ([`Apply`], with the apply stage's exclusions). A statement neither reads is
    /// listed; a file whose text can't be tokenized (an unclosed string or comment) is a note, and the files after it
    /// are still applied.
    pub fn apply(&mut self, rules: &Rules, handlers: &[Handler]) -> Result<()> {
        let dialect = self.dialect.unwrap_or(Dialect::Postgres);
        // A declarative project's objects first, then every file in order, each statement once.
        let declarative = self.files.iter().any(|file| file.kind == Kind::Declarative);
        let phases: &[Phase] = if declarative {
            &[Phase::Objects, Phase::Rest]
        } else {
            &[Phase::All]
        };
        let files = std::mem::take(&mut self.files);
        for phase in phases {
            for file in &files {
                self.apply_file(file, dialect, *phase, rules, handlers);
            }
        }
        self.files = files;
        // A table renamed to an excluded name is left out too.
        let excluded = &rules.excluded;
        self.schema.tables.retain(|table| !excluded(&table.name));
        self.schema.foreign_keys.retain(|key| !excluded(&key.from) && !excluded(&key.to));
        self.schema.finish();
        Ok(())
    }

    /// Applies the statements of `file` that `phase` applies.
    fn apply_file(&mut self, file: &SqlFile, dialect: Dialect, phase: Phase, rules: &Rules, handlers: &[Handler]) {
        let script = match Script::parse(&file.sql, &file.path, dialect) {
            Ok(script) => script,
            Err(error) => {
                if phase != Phase::Rest {
                    self.schema.notes.push(format!("{error}; the file isn't read"));
                }
                return;
            }
        };
        let declarative = file.kind == Kind::Declarative;
        for statement in script.statements() {
            let object = declarative && statement.ast.as_ref().is_some_and(creates_object);
            let applies = match phase {
                Phase::All => true,
                Phase::Objects => object,
                Phase::Rest => !object,
            };
            if !applies {
                continue;
            }
            // A handler sees every statement, those the default passes over included.
            if handlers.iter().any(|handler| handler(&mut self.schema, &statement, &file.path)) || ignorable(&statement.words()) {
                continue;
            }
            if !apply(&mut self.schema, &statement, &file.path, dialect, rules) {
                self.schema.skip(&statement, &file.path);
            }
        }
    }

    /// The types stage: one diagnostic for each type a column has that the dialect doesn't, nothing in the files
    /// declares and `types` doesn't name ([`types::unknown`]), and every such column in
    /// `metadata.unknownTypes`. Only when the dialect was chosen, or shown by syntax only it writes ([`types::SHARED_SIGNALS`]).
    pub fn check_types(&mut self, types: &[String]) -> Result<()> {
        options::check_types(types)?;
        // Chosen, or shown by syntax only that dialect writes: `DOUBLE PRECISION` alone could be SQL Server's.
        let confident = self.detection.as_ref().is_none_or(|detection| {
            detection.assumed.is_none() && detection.signals.iter().any(|signal| !types::SHARED_SIGNALS.contains(signal))
        });
        let dialect = self.dialect.unwrap_or(Dialect::Postgres);
        if !confident || types::builtins(dialect).is_none() {
            return Ok(());
        }
        let mut declared = types::declarations(self.files.iter().map(|file| file.sql.as_str()));
        declared.types.extend(
            types
                .iter()
                .map(|name| name.rsplit('.').next().unwrap_or(name).to_ascii_lowercase()),
        );
        let unknown = types::unknown(&self.schema, dialect, &declared);
        if unknown.is_empty() {
            return Ok(());
        }
        // Each type once, in the order its first column comes, with its columns.
        let mut at: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
        let mut by_type: Vec<(&str, Vec<&types::Unknown>)> = Vec::new();
        for column in &unknown {
            let slot = *at.entry(&column.type_name).or_insert_with(|| {
                by_type.push((&column.type_name, Vec::new()));
                by_type.len() - 1
            });
            by_type[slot].1.push(column);
        }
        for (name, columns) in by_type.iter().take(MAX_DIAGNOSTICS) {
            let first = columns[0];
            let which = match columns.len() {
                1 => format!("column {}.{} has", first.table, first.column),
                count => format!("columns {}.{} and {} more have", first.table, first.column, count - 1),
            };
            self.cx.diagnose(&format!(
                "{}:{}: {which} type {name}, which {} doesn't have and the files don't declare: a typo, or a type the database has from elsewhere (name it in inputs.types)",
                first.source,
                first.line,
                dialect.title()
            ));
        }
        if by_type.len() > MAX_DIAGNOSTICS {
            self.cx.diagnose(&format!(
                "{} more types aren't known; metadata.unknownTypes lists their columns",
                by_type.len() - MAX_DIAGNOSTICS
            ));
        }
        let listed: Vec<Value> = unknown
            .iter()
            .take(MAX_LISTED_UNKNOWN_TYPES)
            .map(|u| json!({"table": u.table, "column": u.column, "type": u.type_name, "source": u.source, "line": u.line}))
            .collect();
        let columns = match unknown.len() {
            1 => "1 column has a type".to_owned(),
            count => format!("{count} columns have types"),
        };
        self.limitations.push(format!(
            "{columns} {} doesn't have and the files don't declare: a typo, or a type the database has from elsewhere (inputs.types names those); metadata.unknownTypes lists each.",
            dialect.title()
        ));
        self.metadata.insert("unknownTypes".into(), json!(listed));
        self.metadata.insert("unknownTypeCount".into(), json!(unknown.len()));
        Ok(())
    }

    /// The tables stage: each enum, table and view, its columns, keys, indexes and checks, and the foreign keys.
    pub fn draw(&mut self) -> Result<()> {
        model::draw(&self.schema, EXTRACTOR, &mut self.emitter);
        Ok(())
    }

    /// The extraction, with bounded diagnostics for what wasn't read.
    fn extraction(self) -> Result<Value> {
        let cx = self.cx;
        let skipped = &self.schema.skipped;
        // Those that define a table first, so a missing table is reported however many procedures aren't read.
        let (tables, others): (Vec<&Skipped>, Vec<&Skipped>) = skipped.iter().partition(|item| defines_table(&item.kind));
        for item in tables.into_iter().chain(others).take(MAX_DIAGNOSTICS) {
            cx.diagnose(&format!(
                "{}:{}: not a schema statement Projections reads ({}): {}",
                item.origin.source, item.origin.line, item.kind, item.text
            ));
        }
        let count = self.schema.skipped_count;
        if count > MAX_DIAGNOSTICS {
            cx.diagnose(&format!(
                "{} more statements aren't read; metadata.skipped lists them",
                count - MAX_DIAGNOSTICS
            ));
        }
        for note in self.schema.notes.iter().take(MAX_DIAGNOSTICS) {
            cx.diagnose(note);
        }
        let mut metadata = self.metadata;
        let mut limitations: Vec<String> = LIMITATIONS.iter().map(|l| (*l).to_owned()).collect();
        limitations.extend(self.schema.unread());
        limitations.extend(self.limitations);
        let dialect = self.dialect.unwrap_or(Dialect::Postgres);
        let mut chosen = json!({"name": dialect.name(), "detected": self.detection.is_some()});
        if let Some(detection) = &self.detection {
            chosen["signals"] = json!(detection.signals.iter().map(|s| s.trim()).collect::<Vec<_>>());
            if let Some(assumed) = &detection.assumed {
                chosen["assumed"] = json!(assumed);
            }
        }
        let listed: Vec<Value> = skipped
            .iter()
            .map(|s| json!({"source": s.origin.source, "line": s.origin.line, "kind": s.kind, "text": s.text}))
            .collect();
        let migrations: Vec<Value> = self
            .files
            .iter()
            .filter(|file| file.kind == Kind::Migration)
            .map(|file| json!({"source": file.path, "version": file.version}))
            .collect();
        let schemas: Vec<&String> = self.files.iter().filter(|f| f.kind != Kind::Migration).map(|f| &f.path).collect();
        let ignored: Vec<Value> = self
            .ignored
            .iter()
            .map(|(source, reason)| json!({"source": source, "reason": reason}))
            .collect();
        let extensions: Vec<Value> = self
            .schema
            .extensions
            .iter()
            .map(|e| json!({"source": e.origin.source, "name": e.name}))
            .collect();
        metadata.insert("authority".into(), json!("SQL DDL, read by Projections with sqlparser"));
        metadata.insert("dialect".into(), chosen);
        metadata.insert("layout".into(), json!(self.layout.map(Layout::name)));
        metadata.insert("sources".into(), json!(schemas));
        metadata.insert("migrations".into(), json!(migrations));
        metadata.insert("ignored".into(), json!(ignored));
        metadata.insert("extensions".into(), json!(extensions));
        let sequences: Vec<Value> = self
            .schema
            .sequences
            .iter()
            .map(|s| json!({"source": s.origin.source, "line": s.origin.line, "name": s.name}))
            .collect();
        metadata.insert("sequences".into(), json!(sequences));
        metadata.insert("skipped".into(), json!(listed));
        metadata.insert("skippedCount".into(), json!(count));
        metadata.insert("notes".into(), json!(self.schema.notes));
        metadata.insert("limitations".into(), json!(limitations));
        let (entities, relationships) = self.emitter.finish();
        database_extraction(json!({
            "protocolVersion": 0,
            "schema": "database/v0",
            "entities": entities,
            "relationships": relationships,
            "metadata": metadata,
        }))
    }
}

/// Which statements to apply: all of them, or a declarative project's objects and then
/// the rest.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    All,
    Objects,
    Rest,
}

/// Whether a statement creates a table, view or type, which a declarative project's other files refer to.
fn creates_object(statement: &sqlparser::ast::Statement) -> bool {
    use sqlparser::ast::Statement as Sql;
    matches!(
        statement,
        Sql::CreateTable(_) | Sql::CreateView(_) | Sql::CreateType { .. } | Sql::CreateSequence { .. }
    )
}

/// The schema `files` (each a path and its SQL, in the order they run) declare in `dialect`, by `rules`: the apply
/// stage without a revision to read.
pub fn read(files: &[(String, String)], dialect: Dialect, rules: &Rules) -> Schema {
    let mut schema = Schema {
        case_insensitive: dialect.case_insensitive_tables(),
        ..Schema::default()
    };
    for (path, sql) in files {
        let Ok(script) = Script::parse(sql, path, dialect) else {
            schema.notes.push(format!("{path} can't be tokenized; it isn't read"));
            continue;
        };
        for statement in script.statements() {
            if !ignorable(&statement.words()) && !apply(&mut schema, &statement, path, dialect, rules) {
                schema.skip(&statement, path);
            }
        }
    }
    schema.finish();
    schema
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
