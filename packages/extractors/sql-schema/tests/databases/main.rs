//! sql-schema against real databases: each test migration replayed through PostgreSQL and SQLite and compared with
//! the model sql-schema makes of the same SQL, so a place where it re-implements a database differently fails here
//! rather than in review.
//!
//! A case is a fixture of `tests/fixtures` whose dialect is PostgreSQL or SQLite, or a script in `cases/` whose first
//! line names its dialect (`-- dialect: sqlite`). Each runs through sql-schema's own pipeline, which records the SQL it
//! applied, file by file; the same SQL then runs in a new database, statement by statement, going on past one the
//! database rejects as the model does. Both schemas are brought to the same [`facts::Facts`] and compared; a difference
//! fails unless `known-divergences.txt` lists it with a reason, and a listed one that no longer differs fails too.
//!
//! SQLite needs the `sqlite3` shell. PostgreSQL needs `initdb`, `pg_ctl` and `psql` (on `PATH`, or in
//! `PROJECTIONS_SQL_POSTGRES_BIN`): the test starts a server of its own in a temporary directory, listening only on a
//! Unix socket there, and stops and removes it when it ends. `PROJECTIONS_SQL_POSTGRES_URL` names throwaway servers,
//! separated by spaces, to run the cases in as well (other versions, say), or alone where the programs to start one are
//! missing; they need only `psql`. A missing program skips the test with a message, but with
//! `PROJECTIONS_SQL_DATABASES=1` fails it: CI's Linux Rust suites set it, with the runner's SQLite and PostgreSQL and
//! PostgreSQL 16 and 19 in containers, and its other jobs, which have no databases, leave the test to that one.

mod expressions;
mod facts;
mod generate;
mod known;
mod model;
mod postgres;
mod run;
mod shape;
mod sqlite;

use facts::Divergence;
use postgres::Postgres;
use projections_extractor_sql_ddl::Dialect;
use serde_json::{Value, json};
use shape::Engine;
use sqlite::Sqlite;
use std::fmt::Write;
use std::path::{Path, PathBuf};

/// Set to `1` where the databases must run: a missing program fails rather than skips.
const REQUIRED: &str = "PROJECTIONS_SQL_DATABASES";

/// A case: a repository and the definition's inputs.
struct Case {
    name: String,
    root: PathBuf,
    inputs: Value,
    /// A script's repository, removed with the case.
    _directory: Option<tempfile::TempDir>,
}

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Each fixture project, as `output.rs` extracts it (one in another dialect is left out when it's replayed), then the
/// scripts in `cases/`. Each must replay: one that fails fails the test rather than go unchecked.
fn corpus() -> Vec<Case> {
    const FIXTURES: [(&str, &str); 21] = [
        ("billing-v1", "billing/v1"),
        ("billing-v2", "billing/v2"),
        ("catalog", "catalog"),
        ("circulation-v1", "circulation/v1"),
        ("circulation-v2", "circulation/v2"),
        ("crm-v1", "crm/v1"),
        ("crm-v2", "crm/v2"),
        ("inventory", "inventory"),
        ("journal-v1", "journal/v1"),
        ("journal-v2", "journal/v2"),
        ("journal-duplicate-entry", "journal/duplicate-entry"),
        ("journal-sqlc", "journal/sqlc"),
        ("journal-sqlc-two-locks", "journal/sqlc-two-locks"),
        ("journal-stray-lock", "journal/stray-lock"),
        ("library-v1", "library/v1"),
        ("library-v2", "library/v2"),
        ("notes", "notes"),
        ("orders", "orders"),
        ("renames", "renames"),
        ("sqlc", "sqlc"),
        ("warehouse", "warehouse"),
    ];
    let mut cases: Vec<Case> = FIXTURES
        .iter()
        .map(|(name, directory)| Case {
            name: (*name).to_owned(),
            root: fixtures().join(directory),
            inputs: json!({}),
            _directory: None,
        })
        .collect();
    cases.push(Case {
        name: "journal-v2-migrations".into(),
        root: fixtures().join("journal/v2"),
        inputs: json!({"migrations": "reylo/migrations"}),
        _directory: None,
    });
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/databases/cases");
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&scripts)
        .map(|entries| entries.filter_map(|entry| Some(entry.ok()?.path())).collect())
        .unwrap_or_default();
    paths.sort();
    for path in paths.into_iter().filter(|path| path.extension().is_some_and(|e| e == "sql")) {
        let sql = std::fs::read_to_string(&path).unwrap();
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let dialect = sql
            .lines()
            .next()
            .and_then(|line| line.strip_prefix("-- dialect:"))
            .map(str::trim)
            .filter(|dialect| ["postgresql", "sqlite"].contains(dialect))
            .unwrap_or_else(|| {
                panic!(
                    "{}: its first line is `-- dialect: postgresql` or `-- dialect: sqlite`",
                    path.display()
                )
            });
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("schema.sql"), &sql).unwrap();
        cases.push(Case {
            name: format!("cases/{name}"),
            root: directory.path().to_owned(),
            inputs: json!({"schema": "schema.sql", "dialect": dialect}),
            _directory: Some(directory),
        });
    }
    cases
}

/// One engine to run cases in.
enum Runner {
    Postgres(Postgres),
    Sqlite(Sqlite),
}

impl Runner {
    fn run(&mut self, files: &[(String, String)]) -> run::Ran {
        match self {
            Runner::Postgres(postgres) => postgres.run(files),
            Runner::Sqlite(sqlite) => sqlite.run(files),
        }
    }

    /// [`Runner::run`] for files that make tables, indexes and constraints in the default schema and nothing else.
    fn run_in_public(&mut self, files: &[(String, String)]) -> run::Ran {
        match self {
            Runner::Postgres(postgres) => postgres.run_in_public(files),
            Runner::Sqlite(sqlite) => sqlite.run(files),
        }
    }
}

/// What a case found: its divergences, and the statements the database rejected, which may explain them.
struct Found {
    case: String,
    divergences: Vec<Divergence>,
    errors: Vec<String>,
}

fn required() -> bool {
    std::env::var(REQUIRED).as_deref() == Ok("1")
}

/// Whether CI leaves the test to the job that sets [`REQUIRED`]: CI's other jobs have no databases.
fn left_to_another_job(engine: Engine) -> bool {
    let left = !required() && std::env::var_os("CI").is_some();
    if left {
        eprintln!("{}: skipped; CI runs it where {REQUIRED}=1", engine.name());
    }
    left
}

/// The dialect sql-schema reads `engine`'s SQL in.
fn dialect(engine: Engine) -> Dialect {
    match engine {
        Engine::Postgres => Dialect::Postgres,
        Engine::Sqlite => Dialect::Sqlite,
    }
}

/// A database to run cases in, with its engine's major version and how the report names it.
struct Database {
    runner: Runner,
    version: u32,
    shown: String,
}

/// The databases to run `engine`'s cases in: none when the test skips. PostgreSQL's are a server of the test's own and
/// those `PROJECTIONS_SQL_POSTGRES_URL` names, each in turn.
fn databases(engine: Engine) -> Vec<Database> {
    if left_to_another_job(engine) {
        return vec![];
    }
    match engine {
        Engine::Sqlite => {
            if !Sqlite::available() {
                let missing = format!("{} not found on PATH; install SQLite", sqlite::PROGRAM);
                assert!(!required(), "sqlite: {missing}, and {REQUIRED}=1 requires it");
                eprintln!("sqlite: skipped: {missing}");
                return vec![];
            }
            vec![Database {
                runner: Runner::Sqlite(Sqlite::new()),
                version: 0,
                shown: format!("SQLite {}", Sqlite::version()),
            }]
        }
        Engine::Postgres => {
            // As `Postgres::from_urls` reads it: a variable of spaces alone names no server.
            let url = std::env::var(postgres::URL).is_ok_and(|urls| urls.split_whitespace().next().is_some());
            let psql = Postgres::psql_runs();
            let own = match Postgres::missing() {
                None => true,
                Some(missing) if url && psql => {
                    eprintln!("postgresql: no server of its own ({missing}); only those {} names", postgres::URL);
                    false
                }
                Some(missing) if required() => panic!(
                    "postgresql: {missing}, or set {} to a throwaway server (which needs psql); {REQUIRED}=1 requires one",
                    postgres::URL
                ),
                Some(missing) => {
                    eprintln!("postgresql: skipped: {missing}, or set {} to a throwaway server", postgres::URL);
                    return vec![];
                }
            };
            own.then(Postgres::start)
                .into_iter()
                .chain(Postgres::from_urls())
                .map(|server| {
                    let version = server.version();
                    Database {
                        runner: Runner::Postgres(server),
                        version,
                        shown: format!("PostgreSQL {version}"),
                    }
                })
                .collect()
        }
    }
}

/// Runs every case of `engine`'s dialect in `database` and compares each with the model: what's wrong, or nothing.
fn compare(engine: Engine, database: &mut Database) -> String {
    let mut found = Vec::new();
    let mut ran = Vec::new();
    for case in corpus() {
        let replayed = model::replay(&case.root, case.inputs.clone())
            .unwrap_or_else(|error| panic!("{}: sql-schema doesn't replay it: {error}", case.name));
        if replayed.dialect != dialect(engine) {
            continue;
        }
        let ran_in = database.runner.run(&replayed.files);
        let divergences = shape::compare(&model::shape(&replayed.extraction), &ran_in.shape, engine);
        ran.push(case.name.clone());
        found.push(Found {
            case: case.name,
            divergences,
            errors: ran_in.errors,
        });
    }
    report(engine, database.version, &database.shown, &ran, &found)
}

/// Runs `check` in each database of `engine`, and fails with what each found.
fn each_database(engine: Engine, check: impl Fn(Engine, &mut Database) -> String) {
    let failures: String = databases(engine).iter_mut().map(|database| check(engine, database)).collect();
    assert!(failures.is_empty(), "{failures}");
}

#[test]
fn sqlite_agrees_with_the_model() {
    each_database(Engine::Sqlite, compare);
}

#[test]
fn postgresql_agrees_with_the_model() {
    each_database(Engine::Postgres, compare);
}

#[test]
fn sqlite_agrees_with_the_model_on_generated_ddl() {
    each_database(Engine::Sqlite, generate::explore);
}

#[test]
fn postgresql_agrees_with_the_model_on_generated_ddl() {
    each_database(Engine::Postgres, generate::explore);
}

/// What's new and what's fixed against the known divergences, or nothing, saying how many it knows of.
fn report(engine: Engine, version: u32, shown: &str, ran: &[String], found: &[Found]) -> String {
    let known: Vec<known::Known> = known::load().into_iter().filter(|k| k.of(engine.name(), version)).collect();
    // By the whole divergence, what each side has included: a listed path whose sides change is new.
    let is_known = |case: &str, divergence: &Divergence| known.iter().any(|k| k.case == case && k.divergence == divergence.to_string());
    let mut message = String::new();
    for item in found {
        let new: Vec<&Divergence> = item.divergences.iter().filter(|d| !is_known(&item.case, d)).collect();
        if new.is_empty() {
            continue;
        }
        let _ = writeln!(message, "\n{} in {shown}:", item.case);
        for divergence in &new {
            let _ = writeln!(message, "  {divergence}");
        }
        for error in &item.errors {
            let _ = writeln!(message, "  (the database rejected {error})");
        }
        for divergence in &new {
            let _ = writeln!(
                message,
                "  known-divergences.txt, only if main's model already has this gap: {}{SEPARATOR}{}{SEPARATOR}{}{SEPARATOR}<why>",
                item.case,
                engine.name(),
                divergence,
                SEPARATOR = known::SEPARATOR
            );
        }
    }
    let fixed: Vec<&known::Known> = known
        .iter()
        .filter(|k| {
            let case = found.iter().find(|item| item.case == k.case);
            !ran.contains(&k.case) || !case.is_some_and(|item| item.divergences.iter().any(|d| d.to_string() == k.divergence))
        })
        .collect();
    for known in &fixed {
        let _ = writeln!(
            message,
            "\n{} no longer diverges in {shown} as listed ({}): it's fixed or changed, so delete line {} of \
             packages/extractors/sql-schema/tests/databases/known-divergences.txt:\n\n    {}\n",
            known.case, known.divergence, known.line, known.text
        );
    }
    let listed = known.len() - fixed.len();
    if !message.is_empty() {
        return format!("sql-schema's model and {shown} disagree (tests/databases/main.rs explains the harness):{message}\n");
    }
    eprintln!(
        "{shown}: {} cases, no new divergences from the model; {listed} known (known-divergences.txt)",
        ran.len()
    );
    String::new()
}
