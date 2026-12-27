//! PostgreSQL: each case run by `psql` into a new database of its own, then read back from the system catalogs.
//!
//! The server is one the test starts and owns (`initdb` and `pg_ctl` in a temporary directory, listening only on a Unix
//! socket in that directory, never TCP, and stopped and removed when the test ends, a panic included; one left by a test
//! process that ended without stopping it is stopped and removed by the next run), or a throwaway server [`URL`] names,
//! on which the test only creates and drops databases of its own; or several, one after another.

use crate::expressions::order;
use crate::run::{Ran, output, runs};
use crate::shape::{Check, Column, Enum, ForeignKey, Index, Shape, Table};
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};

/// `postgresql://` URLs of throwaway servers to run the cases in as well, separated by spaces.
pub const URL: &str = "PROJECTIONS_SQL_POSTGRES_URL";

/// The directory of the PostgreSQL programs (`initdb`, `pg_ctl`, `psql`), when they aren't on `PATH`.
pub const BIN: &str = "PROJECTIONS_SQL_POSTGRES_BIN";

/// The port the owned server's socket file is named for (`.s.PGSQL.<port>`). It listens on no TCP port, and its socket
/// is in a directory of its own, so the number can't collide with another server's.
const SOCKET_PORT: &str = "5432";

/// How long `pg_ctl` waits for the owned server to start or stop, in seconds.
const PG_CTL_WAIT_SECONDS: &str = "60";

/// The directory, in the system's temporary directory, that holds each owned server's, named `<process ID>-<random>`
/// for the test process that started it. Short: a Unix socket's path has a small limit.
const OWNED: &str = "projections-pg";

/// Stops the servers in `parent` whose test process is gone (ended before it could stop its server) and removes their
/// directories.
fn reap(parent: &Path) {
    let Ok(entries) = std::fs::read_dir(parent) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(pid) = name.split('-').next().filter(|pid| pid.parse::<u32>().is_ok()) else {
            continue;
        };
        if !gone(pid) {
            continue;
        }
        let data = entry.path().join("data");
        if data.join("postmaster.pid").exists() {
            let _ = Command::new(program("pg_ctl"))
                .arg("-D")
                .arg(&data)
                .args(["-m", "immediate", "-w", "-t", PG_CTL_WAIT_SECONDS, "stop"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = std::fs::remove_dir_all(entry.path());
    }
}

/// Whether the process `pid` is gone: signal 0 to it fails. Where the program to send it doesn't run, it isn't taken
/// to be gone.
fn gone(pid: &str) -> bool {
    const SIGNALLER: &str = "kill";
    Command::new(SIGNALLER)
        .args(["-0", pid])
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| !status.success())
}

/// The databases this process has made, to name the next: one count for every server, since tests in one process can
/// share a server a URL names.
static DATABASES: AtomicUsize = AtomicUsize::new(0);

/// The superuser `initdb` makes.
const SUPERUSER: &str = "postgres";

fn program(name: &str) -> PathBuf {
    match std::env::var_os(BIN) {
        Some(directory) => Path::new(&directory).join(name),
        None => PathBuf::from(name),
    }
}

/// Where the server is.
enum Server {
    /// Started by the test, in `directory` (its data in `data`, its socket beside), stopped and removed on drop.
    Owned { directory: tempfile::TempDir },
    /// The server a URL names.
    Url(String),
}

pub struct Postgres {
    server: Server,
    /// The database [`Postgres::run_in_public`] reuses, once it's made.
    scratch: Option<String>,
}

impl Postgres {
    /// What's missing to start a server of the test's own, if anything.
    pub fn missing() -> Option<String> {
        let missing: Vec<&str> = ["initdb", "pg_ctl", "psql"]
            .into_iter()
            .filter(|name| !runs(&program(name)))
            .collect();
        (!missing.is_empty()).then(|| format!("{} not found (on PATH, or in {BIN}); install PostgreSQL", missing.join(", ")))
    }

    /// The servers [`URL`] names, in order.
    pub fn from_urls() -> Vec<Self> {
        let urls = std::env::var(URL).unwrap_or_default();
        let servers: Vec<Self> = urls
            .split_whitespace()
            .map(|url| Postgres {
                server: Server::Url(url.to_owned()),
                scratch: None,
            })
            .collect();
        servers
    }

    /// Whether `psql`, which a server a URL names needs alone, runs.
    pub fn psql_runs() -> bool {
        runs(&program("psql"))
    }

    /// A server of the test's own, started in a temporary directory.
    pub fn start() -> Self {
        let parent = std::env::temp_dir().join(OWNED);
        std::fs::create_dir_all(&parent).expect("a temporary directory");
        reap(&parent);
        let directory = tempfile::Builder::new()
            .prefix(&format!("{}-", std::process::id()))
            .tempdir_in(&parent)
            .expect("a temporary directory");
        let data = directory.path().join("data");
        output(Command::new(program("initdb")).arg("-D").arg(&data).args([
            "-U",
            SUPERUSER,
            "--auth=trust",
            "-E",
            "UTF8",
            "--locale=C",
            "--no-sync",
            "--no-instructions",
        ]));
        let socket = directory.path().display().to_string().replace('\'', "''");
        let settings = format!(
            "\n# The test's own server: a Unix socket in its directory alone, and no durability.\nlisten_addresses = ''\nunix_socket_directories = '{socket}'\nport = {SOCKET_PORT}\nfsync = off\nsynchronous_commit = off\nfull_page_writes = off\n"
        );
        std::fs::OpenOptions::new()
            .append(true)
            .open(data.join("postgresql.conf"))
            .and_then(|mut file| file.write_all(settings.as_bytes()))
            .expect("the server's settings");
        let log = directory.path().join("server.log");
        // Owned before it starts, so a failure to start still stops it and removes what initdb wrote.
        let postgres = Postgres {
            server: Server::Owned { directory },
            scratch: None,
        };
        let started = Command::new(program("pg_ctl"))
            .arg("-D")
            .arg(&data)
            .arg("-l")
            .arg(&log)
            .args(["-w", "-t", PG_CTL_WAIT_SECONDS, "start"])
            .output()
            .expect("pg_ctl runs");
        assert!(
            started.status.success(),
            "the test's PostgreSQL server doesn't start: {}{}",
            String::from_utf8_lossy(&started.stderr),
            std::fs::read_to_string(&log).unwrap_or_default()
        );
        postgres
    }

    /// `psql` connected to `database`, quietly, without the user's `.psqlrc`, and without notices.
    fn psql(&self, database: &str) -> Command {
        let mut command = Command::new(program("psql"));
        command
            .args(["-X", "-q", "-v", "VERBOSITY=terse"])
            .env("PGOPTIONS", "-c client_min_messages=warning");
        match &self.server {
            Server::Owned { directory } => {
                command
                    .arg("-h")
                    .arg(directory.path())
                    .args(["-p", SOCKET_PORT, "-U", SUPERUSER, "-d", database]);
            }
            Server::Url(url) => {
                command.arg("-d").arg(with_database(url, database));
            }
        }
        command
    }

    /// The database to create databases from.
    fn maintenance(&self) -> &'static str {
        "postgres"
    }

    /// The server's major version.
    pub fn version(&self) -> u32 {
        let number = output(self.psql(self.maintenance()).args(["-At", "-c", "SHOW server_version_num"]));
        number.trim().parse::<u32>().map_or(0, |number| number / SERVER_VERSION_MAJOR)
    }

    /// A new database of the test's own, dropped when what this returns is ([`Created`]).
    fn create(&self) -> Created<'_> {
        let number = DATABASES.fetch_add(1, Ordering::Relaxed);
        let database = format!("projections_sql_schema_{}_{number}", std::process::id());
        let sql = format!("CREATE DATABASE {database} TEMPLATE template0");
        output(self.psql(self.maintenance()).args(["-c", &sql]));
        let created = Created {
            postgres: self,
            database: Some(database.clone()),
        };
        // Never another database: what a connection reaches is checked before any statement runs in it.
        let reached = output(self.psql(&database).args(["-At", "-c", "SELECT current_database()"]));
        assert_eq!(
            reached.trim(),
            database,
            "the connection reaches another database than the one the test created"
        );
        created
    }

    /// Runs `files` in `database` in order, each as one script that goes on past a statement PostgreSQL rejects, as the
    /// model does, and reads its schema back.
    fn apply(&self, database: &str, files: &[(String, String)]) -> Ran {
        let mut errors = Vec::new();
        for (path, sql) in files {
            let mut child = self
                .psql(database)
                .args(["-f", "-"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .expect("psql runs");
            child
                .stdin
                .take()
                .expect("its input")
                .write_all(sql.as_bytes())
                .expect("psql reads the script");
            let out = child.wait_with_output().expect("psql finishes");
            errors.extend(
                String::from_utf8_lossy(&out.stderr)
                    .lines()
                    .filter(|line| line.contains("ERROR:"))
                    .map(|line| format!("{path}: {}", line.trim_start_matches("psql:<stdin>:"))),
            );
        }
        Ran {
            shape: self.read(database),
            errors,
        }
    }

    /// Runs `files` in a new database ([`Postgres::apply`]) and drops it.
    pub fn run(&mut self, files: &[(String, String)]) -> Ran {
        let created = self.create();
        let ran = self.apply(created.name(), files);
        created.drop_database();
        ran
    }

    /// Runs `files`, which make tables, indexes and constraints in `public` and nothing else, in one database the test
    /// reuses: emptying `public` makes it as good as new for them, faster than making a new one.
    pub fn run_in_public(&mut self, files: &[(String, String)]) -> Ran {
        let database = match self.scratch.clone() {
            Some(database) => {
                output(
                    self.psql(&database)
                        .args(["-c", "DROP SCHEMA public CASCADE; CREATE SCHEMA public"]),
                );
                database
            }
            None => {
                // Kept for the next sequence; the server's drop drops it.
                let database = self.create().keep();
                self.scratch = Some(database.clone());
                database
            }
        };
        self.apply(&database, files)
    }

    /// The catalog's tables, columns, indexes, constraints and enums, each a JSON array, in one query.
    fn catalog(&self, database: &str) -> [Vec<Value>; 5] {
        let sql = format!("SELECT json_build_array(({TABLES}), ({COLUMNS}), ({INDEXES}), ({CONSTRAINTS}), ({ENUMS}))");
        let out = output(self.psql(database).args(["-At", "-c", &sql]));
        let parsed: Value = serde_json::from_str(out.trim()).unwrap_or_else(|error| panic!("{error}: {out}"));
        std::array::from_fn(|at| parsed[at].as_array().cloned().unwrap_or_default())
    }

    fn read(&self, database: &str) -> Shape {
        let [tables, columns, indexes, constraints, enums] = self.catalog(database);
        let mut shape = Shape::default();
        for table in &tables {
            let oid = table["oid"].as_i64();
            let kind = match table["kind"].as_str() {
                Some("v") => "view",
                Some("m") => "materialized view",
                _ => "table",
            };
            let table_columns = columns.iter().filter(|c| c["table"].as_i64() == oid).map(column).collect();
            shape.tables.push(Table {
                name: text(table, "name"),
                kind,
                columns: table_columns,
            });
        }
        for index in &indexes {
            let keys = index["keys"].as_array().cloned().unwrap_or_default();
            let expression = keys
                .iter()
                .any(|key| key["attnum"].as_i64() == Some(0))
                .then(|| keys.iter().map(ordered).collect::<Vec<_>>().join(", "));
            let kind = match (index["primary"].as_bool(), index["unique"].as_bool()) {
                (Some(true), _) => "primary-key",
                (_, Some(true)) => "unique",
                _ => "index",
            };
            shape.indexes.push(Index {
                table: text(index, "table"),
                kind,
                name: Some(text(index, "name")),
                columns: keys
                    .iter()
                    .map(|key| {
                        let descending = key["desc"].as_bool() == Some(true);
                        (text(key, "column"), order(descending, key["nulls_first"].as_bool()))
                    })
                    .collect(),
                expression,
                predicate: index["predicate"].as_str().map(str::to_owned),
                using: index["method"].as_str().filter(|method| *method != "btree").map(str::to_owned),
                nulls_not_distinct: index["nnd"].as_bool() == Some(true),
            });
        }
        for constraint in &constraints {
            let not_valid = constraint["validated"].as_bool() == Some(false);
            let names = |key: &str| -> Vec<String> {
                constraint[key]
                    .as_array()
                    .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
                    .unwrap_or_default()
            };
            match constraint["type"].as_str() {
                Some("c") => shape.checks.push(Check {
                    table: text(constraint, "table"),
                    name: Some(text(constraint, "name")),
                    expression: check_expression(&text(constraint, "definition")),
                    not_valid,
                }),
                Some("f") => shape.foreign_keys.push(ForeignKey {
                    table: text(constraint, "table"),
                    name: Some(text(constraint, "name")),
                    columns: names("columns"),
                    target: text(constraint, "target"),
                    references: names("references"),
                    on_delete: Some(action(constraint["ondelete"].as_str())),
                    on_update: Some(action(constraint["onupdate"].as_str())),
                    not_valid,
                }),
                _ => {}
            }
        }
        for item in &enums {
            shape.enums.push(Enum {
                name: text(item, "name"),
                values: item["values"]
                    .as_array()
                    .map(|values| values.iter().filter_map(Value::as_str).map(str::to_owned).collect())
                    .unwrap_or_default(),
            });
        }
        shape
    }
}

/// A database the test created, dropped when this is, so a panic while it's in use (on a server a URL names, which
/// outlives the test) doesn't leave it behind.
struct Created<'p> {
    postgres: &'p Postgres,
    /// The database, until it's dropped.
    database: Option<String>,
}

impl Created<'_> {
    fn name(&self) -> &str {
        self.database.as_deref().unwrap_or_default()
    }

    /// The database, kept rather than dropped.
    fn keep(mut self) -> String {
        self.database.take().unwrap_or_default()
    }

    /// Drops the database, failing the test when it can't.
    fn drop_database(mut self) {
        if let Some(database) = self.database.take() {
            let sql = format!("DROP DATABASE {database}");
            output(self.postgres.psql(self.postgres.maintenance()).args(["-c", &sql]));
        }
    }
}

impl Drop for Created<'_> {
    fn drop(&mut self) {
        if let Some(database) = self.database.take() {
            let sql = format!("DROP DATABASE IF EXISTS {database}");
            let _ = self.postgres.psql(self.postgres.maintenance()).args(["-c", &sql]).output();
        }
    }
}

/// `server_version_num` is the major version times this, plus the minor.
const SERVER_VERSION_MAJOR: u32 = 10_000;

impl Drop for Postgres {
    /// Drops the database it reuses from the server a URL names, and stops the owned server at once: its directory is
    /// removed after, so nothing it holds needs keeping.
    fn drop(&mut self) {
        match &self.server {
            Server::Url(_) => {
                if let Some(database) = self.scratch.take() {
                    let sql = format!("DROP DATABASE IF EXISTS {database}");
                    let _ = self.psql(self.maintenance()).args(["-c", &sql]).output();
                }
            }
            Server::Owned { directory } => {
                let data = directory.path().join("data");
                if data.join("postmaster.pid").exists() {
                    let _ = Command::new(program("pg_ctl"))
                        .arg("-D")
                        .arg(&data)
                        .args(["-m", "immediate", "-w", "-t", PG_CTL_WAIT_SECONDS, "stop"])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                }
            }
        }
    }
}

/// `url` with its database `database`: `postgresql://user@host:5432/postgres?x=y` with `/<database>` for its path, and
/// without a `dbname` parameter, which would override it.
fn with_database(url: &str, database: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or(("postgresql", url));
    let (authority, after) = match rest.find(['/', '?']) {
        Some(at) => (&rest[..at], &rest[at..]),
        None => (rest, ""),
    };
    let parameters: Vec<&str> = after
        .split_once('?')
        .map_or("", |(_, query)| query)
        .split('&')
        .filter(|parameter| !parameter.is_empty() && !parameter.to_ascii_lowercase().starts_with("dbname="))
        .collect();
    match parameters.is_empty() {
        true => format!("{scheme}://{authority}/{database}"),
        false => format!("{scheme}://{authority}/{database}?{}", parameters.join("&")),
    }
}

fn text(row: &Value, key: &str) -> String {
    row[key].as_str().unwrap_or_default().to_owned()
}

/// An expression index's item as SQL writes it, with its order, which `pg_get_indexdef` leaves out of one column's:
/// `lower(email) DESC NULLS LAST`.
fn ordered(key: &Value) -> String {
    let direction = if key["desc"].as_bool() == Some(true) { "DESC" } else { "ASC" };
    let nulls = if key["nulls_first"].as_bool() == Some(true) {
        "FIRST"
    } else {
        "LAST"
    };
    format!("{} {direction} NULLS {nulls}", text(key, "definition"))
}

/// A check's expression from its definition: `CHECK ((a > 0)) NOT VALID` is `(a > 0)`.
fn check_expression(definition: &str) -> String {
    let expression = definition.trim().strip_prefix("CHECK").unwrap_or(definition);
    let expression = expression.trim_end().strip_suffix("NOT VALID").unwrap_or(expression);
    let expression = expression.trim_end().strip_suffix("NO INHERIT").unwrap_or(expression);
    expression.trim().to_owned()
}

/// A referential action from its code in `pg_constraint`.
fn action(code: Option<&str>) -> String {
    match code {
        Some("r") => "restrict",
        Some("c") => "cascade",
        Some("n") => "set null",
        Some("d") => "set default",
        _ => "no action",
    }
    .to_owned()
}

fn column(row: &Value) -> Column {
    let default = row["default"].as_str().map(str::to_owned);
    let identity = !row["identity"].as_str().unwrap_or_default().is_empty();
    let generated = row["generated"].as_str().unwrap_or_default();
    // A serial: a default from the sequence the column owns.
    let serial = row["sequence"].is_string() && default.as_deref().is_some_and(|d| d.starts_with("nextval("));
    Column {
        name: text(row, "name"),
        data_type: text(row, "type"),
        nullable: row["notnull"].as_bool() != Some(true),
        default: default.clone().filter(|_| !serial && generated.is_empty()),
        auto: serial || identity,
        // attgenerated: `s` stored, `v` virtual (PostgreSQL 18 and later).
        generated: (!generated.is_empty()).then(|| (default, generated == "s")),
    }
}

/// The tables, views and indexes of the user's schemas (`n`, `c`): not the system's, and not those an extension made.
macro_rules! user_classes {
    () => {
        "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' \
        AND n.nspname NOT LIKE 'pg\\_temp%' AND NOT EXISTS (SELECT 1 FROM pg_depend e \
        WHERE e.classid = 'pg_class'::regclass AND e.objid = c.oid AND e.deptype = 'e')"
    };
}

const TABLES: &str = concat!(
    "SELECT coalesce(json_agg(json_build_object('oid', c.oid::bigint, 'name', c.oid::regclass::text, \
    'kind', c.relkind::text) ORDER BY c.oid), '[]') \
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
    WHERE c.relkind IN ('r', 'p', 'v', 'm') AND ",
    user_classes!()
);

const COLUMNS: &str = concat!(
    "SELECT coalesce(json_agg(json_build_object('table', a.attrelid::bigint, 'name', a.attname, \
    'type', format_type(a.atttypid, a.atttypmod), 'notnull', a.attnotnull, 'default', pg_get_expr(d.adbin, d.adrelid), \
    'identity', a.attidentity::text, 'generated', a.attgenerated::text, \
    'sequence', pg_get_serial_sequence(a.attrelid::regclass::text, a.attname)) ORDER BY a.attrelid, a.attnum), '[]') \
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
    WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p') AND ",
    user_classes!()
);

const INDEXES: &str = concat!(
    "SELECT coalesce(json_agg(json_build_object('table', c.oid::regclass::text, 'name', ic.relname, \
    'primary', i.indisprimary, 'unique', i.indisunique, 'nnd', i.indnullsnotdistinct, 'method', am.amname, \
    'predicate', pg_get_expr(i.indpred, i.indrelid), 'keys', (SELECT json_agg(json_build_object('attnum', i.indkey[k - 1], \
    'column', (SELECT attname FROM pg_attribute WHERE attrelid = i.indrelid AND attnum = i.indkey[k - 1]), \
    'desc', (i.indoption[k - 1] & 1) = 1, 'nulls_first', (i.indoption[k - 1] & 2) = 2, 'definition', pg_get_indexdef(i.indexrelid, k, true)) ORDER BY k) \
    FROM generate_series(1, i.indnkeyatts) k)) ORDER BY c.oid, ic.relname), '[]') \
    FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_am am ON am.oid = ic.relam \
    JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
    WHERE ",
    user_classes!()
);

const CONSTRAINTS: &str = concat!(
    "SELECT coalesce(json_agg(json_build_object('table', c.oid::regclass::text, 'name', co.conname, \
    'type', co.contype::text, 'definition', pg_get_constraintdef(co.oid, true), 'validated', co.convalidated, \
    'columns', (SELECT json_agg(a.attname ORDER BY u.o) FROM unnest(co.conkey) WITH ORDINALITY u(k, o) \
    JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = u.k), \
    'target', co.confrelid::regclass::text, \
    'references', (SELECT json_agg(a.attname ORDER BY u.o) FROM unnest(co.confkey) WITH ORDINALITY u(k, o) \
    JOIN pg_attribute a ON a.attrelid = co.confrelid AND a.attnum = u.k), \
    'ondelete', co.confdeltype::text, 'onupdate', co.confupdtype::text) ORDER BY c.oid, co.conname), '[]') \
    FROM pg_constraint co JOIN pg_class c ON c.oid = co.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
    WHERE co.contype IN ('c', 'f') AND ",
    user_classes!()
);

const ENUMS: &str = "SELECT coalesce(json_agg(json_build_object('name', t.oid::regtype::text, \
    'values', (SELECT json_agg(enumlabel ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = t.oid)) ORDER BY t.oid), '[]') \
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
    WHERE t.typtype = 'e' AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND NOT EXISTS (SELECT 1 FROM pg_depend e \
    WHERE e.classid = 'pg_type'::regclass AND e.objid = t.oid AND e.deptype = 'e')";
