//! Files: the SQL a revision's schema is in, found and put in the order it runs. Schema files (`schema.sql`, or those
//! `inputs.schema` names) come first, then each migration directory's migrations as its [`Layout`] runs them.

use crate::layout::{ATLAS_SUM, REYLO_LOCK, reylo_by_lock, reylo_group, reylo_project};
use crate::{Database, Dialect, Layout, options};
use anyhow::{Result, ensure};
use projections_extractor_sdk::{Context, Diagnostic, fail, glob, parse_json, parse_yaml, strings};
use serde_json::Value;

/// Tables migration tools keep their own history in, left out of the schema by default.
pub const BOOKKEEPING: [&str; 14] = [
    "flyway_schema_history",
    "schema_version",
    "schema_migrations",
    "goose_db_version",
    "atlas_schema_revisions",
    "databasechangelog",
    "databasechangeloglock",
    "__diesel_schema_migrations",
    "_sqlx_migrations",
    "knex_migrations",
    "knex_migrations_lock",
    "ar_internal_metadata",
    "__reylo_migrations",
    "__reylo_migrations_lock",
];

/// Whether `table` is a migration tool's bookkeeping ([`BOOKKEEPING`], in any schema and case) or SQLite's own.
pub fn bookkeeping(table: &str) -> bool {
    let name = table.rsplit('.').next().unwrap_or(table).to_ascii_lowercase();
    BOOKKEEPING.contains(&name.as_str()) || name.starts_with("sqlite_")
}

/// Whether a file declares the schema, changes it, or declares part of it in a project whose files have no order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Schema,
    Migration,
    /// A file of a declarative project (SSDT's): its tables, views and types are created before any file's other
    /// statements are applied, so a key, an index or a description in a file of its own finds its table.
    Declarative,
}

/// One file to apply: its path, the SQL of it that runs (a migration's up section, the file's other lines blank), its
/// version and its kind.
#[derive(Clone, Debug)]
pub struct SqlFile {
    pub path: String,
    pub sql: String,
    pub version: Option<String>,
    pub kind: Kind,
}

/// Directories whose files describe something other than the project's schema: tests, fixtures, vendored code.
const IGNORED: [&str; 10] = [
    "test",
    "tests",
    "spec",
    "fixtures",
    "examples",
    "testdata",
    "vendor",
    "third_party",
    "node_modules",
    "tmp",
];

/// The names of migration directories discovered without inputs: golang-migrate's, dbmate's, goose's and Atlas's
/// `migrations`, and Flyway's `db/migration`.
const MIGRATION_DIRECTORIES: [&str; 2] = ["migrations", "migration"];

/// The schema files discovered without inputs.
const SCHEMA_FILE: &str = "schema.sql";

/// The files a tool keeps among its migrations or beside them, which name its layout: Atlas's sum and Reylo's lock.
/// Detection finds them by name; only the lock is read, and only to order a Reylo directory.
const RECORDS: [&str; 2] = [ATLAS_SUM, REYLO_LOCK];

/// An SSDT database project's file: its directory holds one `.sql` file per table, view and other object.
const SQLPROJ: &str = ".sqlproj";

/// The directories of an SSDT project's build output, and the deployment scripts whose statements change rows.
const SSDT_SKIPPED: [&str; 4] = ["bin", "obj", ".PreDeployment.", ".PostDeployment."];

/// The schema files of the SSDT project in `directory` (`""` at the root): every `.sql` file under it, by path, but its
/// build output and its pre- and post-deployment scripts.
fn ssdt(files: &[String], directory: &str) -> Vec<String> {
    let prefix = if directory.is_empty() {
        String::new()
    } else {
        format!("{directory}/")
    };
    let mut found: Vec<String> = files
        .iter()
        .filter(|f| f.ends_with(".sql") && f.starts_with(&prefix) && !ignored(f))
        .filter(|f| {
            let rest = &f[prefix.len()..];
            !SSDT_SKIPPED.iter().any(|skip| match skip.starts_with('.') {
                true => name(rest).contains(skip),
                false => rest.split('/').next() == Some(*skip),
            })
        })
        .cloned()
        .collect();
    found.sort();
    found
}

/// sqlc's configuration files, whose `schema` and `engine` say where the schema is and its dialect.
const SQLC: [&str; 3] = ["sqlc.yaml", "sqlc.yml", "sqlc.json"];

/// What the files stage looks for without inputs, anchoring the subject.
pub const DISCOVERED: [&str; 7] = [
    "**/*.sqlproj",
    "**/schema.sql",
    "**/migrations/*.sql",
    "**/migration/*.sql",
    "**/sqlc.yaml",
    "**/sqlc.yml",
    "**/sqlc.json",
];

/// The one sqlc configuration among `files` whose `schema` and `engine` the files stage reads without inputs: the only
/// `sqlc.yaml`, `sqlc.yml` or `sqlc.json` outside test, fixture and vendored directories. With none or several, it reads
/// none of them.
pub fn sqlc_config(files: &[String]) -> Option<&String> {
    let mut configs = files.iter().filter(|f| SQLC.contains(&name(f)) && !ignored(f));
    let config = configs.next()?;
    configs.next().is_none().then_some(config)
}

/// The `schema.sql` files among `files` that the files stage can't choose between without inputs, so that it fails
/// asking for `inputs.schema`: two or more outside test, fixture and vendored directories, where no sqlc configuration,
/// SSDT project or migration directory is read instead. Empty when it can choose.
pub fn unchosen_schemas(files: &[String]) -> Vec<&String> {
    if sqlc_config(files).is_some() || ssdt_project(files).is_some() || !migration_directories(files).is_empty() {
        return Vec::new();
    }
    let schemas = schema_files(files, &[]);
    match schemas.len() {
        0 | 1 => Vec::new(),
        _ => schemas,
    }
}

/// The one SSDT project among `files` outside ignored directories, whose files the files stage reads without inputs.
fn ssdt_project(files: &[String]) -> Option<&String> {
    let mut projects = files.iter().filter(|f| f.ends_with(SQLPROJ) && !ignored(f));
    let project = projects.next()?;
    projects.next().is_none().then_some(project)
}

/// The `schema.sql` files among `files` outside ignored directories and the migration directories `found`.
fn schema_files<'f>(files: &'f [String], found: &[String]) -> Vec<&'f String> {
    files
        .iter()
        .filter(|f| name(f) == SCHEMA_FILE && !ignored(f) && !found.iter().any(|d| d == parent(f)))
        .collect()
}

fn ignored(path: &str) -> bool {
    path.split('/').rev().skip(1).any(|segment| IGNORED.contains(&segment))
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

fn name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// `relative` joined to the directory `base` (`""` at the root), without `./`.
/// `relative` joined to the directory `base` (`""` at the root), its `.` and `..` resolved; a path that leaves the
/// project fails.
pub(crate) fn join(base: &str, relative: &str) -> Result<String> {
    let mut parts: Vec<&str> = base.split('/').filter(|part| !part.is_empty()).collect();
    for part in relative.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                ensure!(
                    parts.pop().is_some(),
                    "{relative} (from {}) is outside the project",
                    if base.is_empty() { "." } else { base }
                );
            }
            _ => parts.push(part),
        }
    }
    Ok(parts.join("/"))
}

/// The files directly in `directory`.
fn in_directory<'f>(files: &'f [String], directory: &str) -> Vec<&'f String> {
    files.iter().filter(|file| parent(file) == directory).collect()
}

/// The file named `name` beside `directory` (in the directory that holds it), when there is one.
fn beside(files: &[String], directory: &str, name: &str) -> Option<String> {
    let path = join(parent(directory), name).ok()?;
    files.contains(&path).then_some(path)
}

/// A migration directory's files, with the Reylo lock beside it that orders them, when there is one.
fn migration_group(files: &[String], directory: &str) -> Vec<String> {
    let found: Vec<String> = in_directory(files, directory).into_iter().cloned().collect();
    reylo_group(found, beside(files, directory, REYLO_LOCK))
}

/// The migration directories among `files`: each named as [`MIGRATION_DIRECTORIES`] are, with SQL files directly in it,
/// outside ignored directories.
fn migration_directories(files: &[String]) -> Vec<String> {
    let mut found: Vec<String> = files
        .iter()
        .filter(|file| file.ends_with(".sql") && !ignored(file) && MIGRATION_DIRECTORIES.contains(&name(parent(file))))
        .map(|file| parent(file).to_owned())
        .collect();
    found.sort();
    found.dedup();
    found
}

/// The source at `path`, failing with `summary` when it can't be read as one.
fn read(cx: &Context, path: &str, summary: &str) -> Result<String> {
    cx.read_source(path)
        .map_err(|error| fail(summary, Some(Diagnostic::new(format!("{error:#}")).at(path, None))))
}

/// Where sqlc reads the schema from, and its engine: the first `sql` (version 2) or `packages` (version 1) entry of a
/// configuration, its `schema` paths relative to the configuration's directory.
fn sqlc(cx: &Context, path: &str) -> Result<(Vec<String>, Option<Dialect>)> {
    let summary = "sqlc's configuration can't be read: save it as UTF-8, at most 32 MiB, or set inputs.schema or inputs.migrations";
    let source = read(cx, path, summary)?;
    // YAML's errors name the file; JSON's don't.
    let config = match path.ends_with(".json") {
        true => parse_json(&source).map_err(|error| Diagnostic::new(format!("{error:#}")).at(path, None)),
        false => parse_yaml(&source, path).map_err(|error| Diagnostic::new(format!("{error:#}"))),
    }
    .map_err(|first| {
        fail(
            "sqlc's configuration doesn't parse: fix it, or set inputs.schema or inputs.migrations",
            Some(first),
        )
    })?;
    let entries = config["sql"].as_array().or_else(|| config["packages"].as_array());
    let entry = match entries.map(Vec::as_slice) {
        Some([entry]) => entry,
        Some([]) | None => {
            return Err(fail(
                "sqlc's configuration names no schema: set inputs.schema or inputs.migrations",
                Some(Diagnostic::new("it has no sql entry").at(path, None)),
            ));
        }
        Some(several) => {
            return Err(fail(
                "sqlc's configuration names several schemas: select one with inputs.schema or inputs.migrations, and inputs.dialect",
                Some(Diagnostic::new(format!("it has {} sql entries, each its own schema", several.len())).at(path, None)),
            ));
        }
    };
    let unreadable = |error: anyhow::Error| {
        fail(
            "sqlc's configuration names a schema this extractor can't read: fix it, or set inputs.schema or inputs.migrations",
            Some(Diagnostic::new(format!("{error:#}")).at(path, None)),
        )
    };
    let schema = match &entry["schema"] {
        Value::String(one) => vec![one.clone()],
        other => strings(other, "its sql entry's schema").map_err(unreadable)?,
    };
    let base = parent(path);
    let dialect = entry["engine"].as_str().and_then(Dialect::named);
    let paths = schema
        .iter()
        .map(|s| join(base, s).map_err(|error| unreadable(error.context("its sql entry's schema"))))
        .collect::<Result<Vec<_>>>()?;
    Ok((paths, dialect))
}

impl Database<'_> {
    /// The files stage: `schema` (files or globs) and `migrations` (directories); else what sqlc's configuration
    /// names; else an SSDT project's files; else the one migration directory, or the one `schema.sql`, outside test and
    /// vendored directories. Each group of migrations is ordered by `layout`, or the layout its files show
    /// ([`crate::Options`], each checked and normalized as its input is).
    pub fn read_files(&mut self, schema: Option<&[String]>, migrations: Option<&[String]>, layout: Option<Layout>) -> Result<()> {
        let schema = schema.map(|paths| options::check_paths(paths, "inputs.schema")).transpose()?;
        let migrations = migrations
            .map(|paths| options::check_paths(paths, "inputs.migrations"))
            .transpose()?;
        let cx = self.cx;
        let files = cx.files()?;
        // Schema files, and groups of migrations, each a directory's files or the files sqlc names, ordered by layout.
        let (mut schemas, mut groups): (Vec<String>, Vec<Vec<String>>) = (Vec::new(), Vec::new());
        let mut kind = crate::Kind::Schema;
        match (schema, migrations) {
            (None, None) => {
                if self.discover(files, layout, &mut schemas, &mut groups)? {
                    kind = crate::Kind::Declarative;
                }
            }
            (schema, migrations) => {
                for path in schema.unwrap_or_default() {
                    match path.contains(['*', '?']) {
                        true => {
                            let pattern = glob(&path).map_err(|error| options::invalid("inputs.schema", &error))?;
                            if cx.subject_matches(&path, files)? {
                                schemas.extend(files.iter().filter(|f| pattern.is_match(f)).cloned());
                            }
                        }
                        // A revision before the schema existed has no tables.
                        false => {
                            if cx.subject_exists(&path)? {
                                schemas.push(path);
                            }
                        }
                    }
                }
                for directory in migrations.unwrap_or_default() {
                    if cx.subject_matches(&format!("{directory}/*"), files)? {
                        groups.push(migration_group(files, &directory));
                    }
                }
            }
        }
        for path in schemas {
            let sql = read(
                cx,
                &path,
                "A schema file can't be read: save it as UTF-8, at most 32 MiB, or leave it out with inputs.schema",
            )?;
            self.files.push(crate::SqlFile {
                path,
                sql,
                version: None,
                kind,
            });
        }
        for group in groups {
            let mut found = group
                .iter()
                .filter(|file| file.ends_with(".sql") || file.ends_with(".go") || RECORDS.contains(&name(file)))
                // Only SQL is read: a Go migration and a tool's record are listed.
                .map(|file| match file.ends_with(".sql") {
                    true => Ok((
                        file.clone(),
                        read(cx, file, "A migration can't be read: save it as UTF-8, at most 32 MiB")?,
                    )),
                    false => Ok((file.clone(), String::new())),
                })
                .collect::<Result<Vec<_>>>()?;
            let detected = Layout::detect(&found);
            warn_unnumbered(cx, layout, detected, &found);
            let layout = layout.unwrap_or(detected);
            self.layout = Some(layout);
            let lock = found.iter_mut().find(|(path, _)| name(path) == REYLO_LOCK);
            if let Some((path, text)) = lock.filter(|_| layout == Layout::Reylo) {
                let summary = "Reylo Migrate's lock can't be read: save it as UTF-8, at most 32 MiB, or set inputs.schema to read the schema file instead";
                *text = read(cx, path, summary)?;
            }
            let ordered = layout.order(&found)?;
            self.ignored.extend(ordered.ignored);
            self.files.extend(ordered.migrations.into_iter().map(|migration| crate::SqlFile {
                path: migration.path,
                sql: migration.sql,
                version: migration.version,
                kind: crate::Kind::Migration,
            }));
        }
        Ok(())
    }

    /// The schema files and groups of migrations found without inputs but `inputs.layout`; whether the schema files are
    /// a declarative project's.
    fn discover(
        &mut self,
        files: &[String],
        layout: Option<Layout>,
        schemas: &mut Vec<String>,
        groups: &mut Vec<Vec<String>>,
    ) -> Result<bool> {
        let cx = self.cx;
        if let Some(config) = sqlc_config(files) {
            cx.subject_found(config, true);
            let (paths, dialect) = sqlc(cx, config)?;
            self.dialect = self.dialect.or(dialect);
            // sqlc reads what it names as one schema: its files, and its directories' files, which are migrations
            // whose up sections it reads, as their layout orders them. A Reylo directory is ordered by the lock beside
            // it, apart from directories another lock orders.
            let mut named = Vec::new();
            for path in paths {
                match files.contains(&path) {
                    true => named.push(vec![path]),
                    false if files.iter().any(|f| parent(f) == path) => named.push(migration_group(files, &path)),
                    // A path sqlc names that the revision doesn't have yet.
                    false => cx.subject_found(&path, false),
                }
            }
            groups.extend(reylo_by_lock(named, layout));
            return Ok(false);
        }
        if let Some(project) = ssdt_project(files) {
            cx.subject_found(project, true);
            schemas.extend(ssdt(files, parent(project)));
            return Ok(true);
        }
        let found = migration_directories(files);
        let schema_files = schema_files(files, &found);
        let listed: Vec<String> = files
            .iter()
            .filter(|f| schema_files.contains(f) || f.ends_with(".sql") && found.iter().any(|d| d == parent(f)))
            .cloned()
            .collect();
        cx.subject_matches_any(&DISCOVERED, &listed)?;
        match (found.as_slice(), schema_files.as_slice()) {
            // A Reylo Migrate project's schema.sql, beside its lock, is its declared schema, unless another layout is
            // chosen to replay its migrations; without one (its migrations are its schema, or `migrate.schema` makes it
            // from a command), its migrations in the lock's order.
            ([directory], _) => {
                let group = migration_group(files, directory);
                let reylo = layout.is_none_or(|layout| layout == Layout::Reylo) && reylo_project(group.iter().map(String::as_str));
                match (reylo, beside(files, directory, SCHEMA_FILE)) {
                    (true, Some(schema)) => schemas.push(schema),
                    _ => groups.push(group),
                }
            }
            ([], [file]) => schemas.push((*file).clone()),
            ([], []) => {}
            ([], several) => {
                let names: Vec<&str> = several.iter().map(|f| f.as_str()).collect();
                return Err(fail(
                    "The repository has more than one schema.sql: select one with inputs.schema",
                    Some(Diagnostic::new(format!("The schema.sql files are {}", names.join(", ")))),
                ));
            }
            (several, _) => {
                return Err(fail(
                    "The repository has more than one migration directory: select one with inputs.migrations",
                    Some(Diagnostic::new(format!("The migration directories are {}", several.join(", ")))),
                ));
            }
        }
        Ok(false)
    }
}

/// Warns that a directory's unnumbered `.sql` files run after its numbered ones when [`Layout::Numbered`] was detected
/// rather than `chosen`, and the directory has both: a migration tool Projections doesn't know may run them (an
/// `init.sql`, say) first.
fn warn_unnumbered(cx: &Context, chosen: Option<Layout>, detected: Layout, found: &[(String, String)]) {
    let sql = || found.iter().map(|(path, _)| path.as_str()).filter(|path| path.ends_with(".sql"));
    let numbered = |path: &str| name(path).starts_with(|c: char| c.is_ascii_digit());
    let unnumbered: Vec<&str> = sql().filter(|path| !numbered(path)).collect();
    let mixed = sql().any(numbered);
    let (None, Layout::Numbered, Some(first), true) = (chosen, detected, unnumbered.first(), mixed) else {
        return;
    };
    let which = match unnumbered.len() {
        1 => format!("{} has no leading number, so it runs", name(first)),
        count => format!("{} and {} more files have no leading number, so they run", name(first), count - 1),
    };
    cx.warn(
        Diagnostic::new(format!(
            "{which} after the numbered migrations, by name; if the migration tool runs them in another order, set inputs.layout to its layout, or read a schema file with inputs.schema"
        ))
        .at(*first, None),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bookkeeping_tables_are_known_in_any_schema_and_case() {
        assert!(bookkeeping("flyway_schema_history"));
        assert!(bookkeeping("public.GOOSE_DB_VERSION"));
        assert!(bookkeeping("sqlite_sequence"));
        assert!(!bookkeeping("users"));
    }

    #[test]
    fn several_schema_files_are_unchosen_only_when_nothing_else_is_read() {
        let files = |paths: &[&str]| paths.iter().map(|path| (*path).to_owned()).collect::<Vec<_>>();
        let dialects = ["db/h2/schema.sql", "db/mysql/schema.sql", "db/postgres/schema.sql"];
        assert_eq!(unchosen_schemas(&files(&dialects)), dialects);
        assert!(unchosen_schemas(&files(&["db/schema.sql"])).is_empty());
        assert!(unchosen_schemas(&files(&["db/schema.sql", "tests/fixtures/schema.sql"])).is_empty());
        for first in ["sqlc.yaml", "db/Db.sqlproj", "db/migrations/001_users.sql"] {
            let mut listed = files(&dialects);
            listed.push(first.to_owned());
            assert!(unchosen_schemas(&listed).is_empty(), "{first}");
        }
    }

    #[test]
    fn migration_directories_are_found_outside_tests() {
        let files: Vec<String> = [
            "db/migrations/001_users.sql",
            "db/migrations/002_posts.sql",
            "src/main/resources/db/migration/V1__init.sql",
            "tests/fixtures/migrations/001.sql",
            "app/migrations/0001_initial.py",
        ]
        .map(str::to_owned)
        .to_vec();
        assert_eq!(migration_directories(&files), ["db/migrations", "src/main/resources/db/migration"]);
        assert_eq!(join("api", "./db/schema.sql").unwrap(), "api/db/schema.sql");
        assert_eq!(join("services/api", "../../db/migrations").unwrap(), "db/migrations");
        assert!(
            join("services/api", "../../../shared")
                .unwrap_err()
                .to_string()
                .contains("outside the project")
        );
    }
}
