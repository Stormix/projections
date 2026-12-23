//! A `schema.sql` the extractor reads alone may be an old baseline: a project that compacted its migrations into it and
//! has since changed its schema through JavaScript or TypeScript migrations (Sequelize, Knex, TypeORM, MikroORM),
//! which the extractor doesn't read. Its projection would then show a schema that stopped changing, so the proposal
//! carries a blocking `configuration` need saying so. Its last commit's tree tells which migrations came later; without
//! that history (an uncommitted schema, a shallow clone), those in a migration directory beside it do.

use super::{blocking, ignored, names_schema};
use crate::explore::Listing;
use crate::runtime::Runner;
use projections_extractor_catalog::candidacy::discovered_schema;
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

/// The directories JavaScript and TypeScript migration tools keep their migrations in by default.
const DIRECTORIES: [&str; 2] = ["migrations", "migration"];

/// The extensions of JavaScript and TypeScript migration files.
const EXTENSIONS: [&str; 6] = [".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"];

/// The suffix of a type declaration's stem (`types.d.ts`), which isn't a migration.
const DECLARATION: &str = ".d";

/// What MikroORM names its migrations with before their timestamp (`Migration20240101000000.ts`).
const MIKRO_ORM_PREFIX: &str = "Migration";

/// How many later migrations a need names before counting the rest.
const MAX_LISTED: usize = 3;

/// The most output read from Git listing the files of the schema's last commit.
const MAX_GIT_OUTPUT: usize = 64 * 1024 * 1024;

/// What a proposal of `definition` needs when the one `schema.sql` among `listing.every` (every file, as the extractor
/// lists them) that the extractor would read is an old baseline: unless it (or the authored definition that adopts it,
/// `adopted`) names its schema or migrations, a blocking need naming the later JavaScript or TypeScript migrations among
/// `listing.subjects`, so vendored ones don't count.
pub(super) fn needs(definition: &Value, adopted: Option<&Value>, listing: &Listing, runner: &Runner, root: &Path) -> Vec<Value> {
    if names_schema(definition, adopted) {
        return Vec::new();
    }
    let Some(schema) = discovered_schema(listing.every) else {
        return Vec::new();
    };
    let migrations: Vec<&str> = listing
        .subjects
        .iter()
        .map(String::as_str)
        .filter(|file| script_migration(file))
        .collect();
    if migrations.is_empty() {
        return Vec::new();
    }
    let why = match committed_with(runner, root, schema, &migrations) {
        Some(had) => later(&migrations, &had),
        None => beside(schema, &migrations),
    };
    let Some(why) = why else {
        return Vec::new();
    };
    vec![blocking(format!(
        "{schema} looks like an old baseline: {why}, which sql-schema doesn't read, so its schema would miss their \
         changes; set inputs.schema to a current dump of the schema (one CI writes, say), or don't adopt sql-schema"
    ))]
}

/// Whether `file` is a JavaScript or TypeScript migration: directly in a migration directory outside test, fixture,
/// example and vendored directories, and named, as Sequelize, Knex, TypeORM and MikroORM name them, by its timestamp
/// or number (`20261108133726-add-expires-at-to-shares.js`, `Migration20240101000000.ts`).
fn script_migration(file: &str) -> bool {
    if ignored(file) || !DIRECTORIES.contains(&name(parent(file))) {
        return false;
    }
    let Some(stem) = EXTENSIONS.iter().find_map(|extension| name(file).strip_suffix(extension)) else {
        return false;
    };
    let numbered = |stem: &str| stem.starts_with(|c: char| c.is_ascii_digit());
    !stem.ends_with(DECLARATION) && (numbered(stem) || stem.strip_prefix(MIKRO_ORM_PREFIX).is_some_and(numbered))
}

/// The files of `migrations`' directories (project-relative) in the last commit that changed `schema`, or `None` when
/// the history can't say: no commit has the schema, the clone is shallow, or Git fails.
fn committed_with(runner: &Runner, root: &Path, schema: &str, migrations: &[&str]) -> Option<BTreeSet<String>> {
    let git = |args: &[&str]| {
        let output = runner
            .git_with(root, args, None, MAX_GIT_OUTPUT, &[("GIT_LITERAL_PATHSPECS", "1")])
            .ok()?;
        String::from_utf8(output).ok()
    };
    if git(&["rev-parse", "--is-shallow-repository"])?.trim() != "false" {
        return None;
    }
    let schema = crate::project::path(schema);
    let commit = git(&["log", "-1", "--format=%H", "--", &schema])?.trim().to_owned();
    if commit.is_empty() {
        return None;
    }
    let directories: BTreeSet<String> = migrations.iter().map(|file| crate::project::path(parent(file))).collect();
    let directories: Vec<&str> = directories.iter().map(String::as_str).collect();
    let listed = runner
        .git_paths(
            root,
            &["ls-tree", "-r", "-z", "--name-only", commit.as_str()],
            &directories,
            MAX_GIT_OUTPUT,
            &[("GIT_LITERAL_PATHSPECS", "1")],
        )
        .ok()?;
    let listed = String::from_utf8(listed).ok()?;
    Some(
        listed
            .split('\0')
            .filter(|path| !path.is_empty())
            .map(crate::explore::project_relative)
            .collect(),
    )
}

/// Why the schema misses `migrations`, given the files of their directories in its last commit (`had`): those it
/// didn't have came later.
fn later(migrations: &[&str], had: &BTreeSet<String>) -> Option<String> {
    let later: Vec<&str> = migrations.iter().copied().filter(|file| !had.contains(*file)).collect();
    match later.as_slice() {
        [] => None,
        [one] => Some(format!("1 later migration ({one}) is a JavaScript or TypeScript file")),
        several => Some(format!(
            "{} later migrations ({}) are JavaScript or TypeScript files",
            several.len(),
            listed(several)
        )),
    }
}

/// Why `schema` may miss `migrations` without history: those in a migration directory beside it (its own, its
/// directory's parent, or a child of either).
fn beside(schema: &str, migrations: &[&str]) -> Option<String> {
    let directory = parent(schema);
    let near = [directory, parent(directory)];
    let directories: BTreeSet<&str> = migrations
        .iter()
        .map(|file| parent(file))
        .filter(|found| near.contains(found) || near.contains(&parent(found)))
        .collect();
    if directories.is_empty() {
        return None;
    }
    let directories: Vec<&str> = directories.into_iter().collect();
    Some(format!(
        "the migrations beside it ({}) are JavaScript or TypeScript files",
        listed(&directories)
    ))
}

/// `paths`, the first [`MAX_LISTED`] by name and how many more.
fn listed(paths: &[&str]) -> String {
    let shown = paths[..paths.len().min(MAX_LISTED)].join(", ");
    match paths.len().saturating_sub(MAX_LISTED) {
        0 => shown,
        more => format!("{shown} and {more} more"),
    }
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

fn name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

#[cfg(test)]
mod tests {
    use super::super::EXTRACTOR;
    use super::super::tests::{candidate, committed_candidate};
    use super::*;
    use serde_json::json;

    /// The blocking need for `schema`, an old baseline beside later migrations in a format the extractor doesn't read.
    fn baseline_need(schema: &str, why: &str) -> Value {
        json!([{"kind": "configuration", "blocking": true, "message": format!(
            "{schema} looks like an old baseline: {why}, which sql-schema doesn't read, so its schema would miss their \
             changes; set inputs.schema to a current dump of the schema (one CI writes, say), or don't adopt sql-schema"
        )}])
    }

    #[test]
    fn a_baseline_schema_with_later_script_migrations_needs_a_current_dump() {
        let schema = "server/migrations/baseline/schema.sql";
        let later = [
            "server/migrations/20261108133726-add-expires-at-to-shares.js",
            "server/migrations/20261222110642-add-documents-source-external-id-index.js",
        ];
        // Compacted into a baseline, after which the schema grows by Sequelize migrations.
        let compacted = committed_candidate(&[&["server/migrations/20200101000000-create-shares.js", schema], &later], &[]);
        let why = format!("2 later migrations ({}) are JavaScript or TypeScript files", later.join(", "));
        assert_eq!(compacted["needs"], baseline_need(schema, &why), "{compacted}");
        // Later TypeORM migrations elsewhere in the repository count too, as do uncommitted ones.
        let typeorm = "api/src/migrations/1712345678901-AddExpiry.ts";
        let elsewhere = committed_candidate(&[&["db/schema.sql"], &[typeorm]], &[]);
        let why = format!("1 later migration ({typeorm}) is a JavaScript or TypeScript file");
        assert_eq!(elsewhere["needs"], baseline_need("db/schema.sql", &why), "{elsewhere}");
        let uncommitted = committed_candidate(&[&["db/schema.sql"]], &[typeorm]);
        assert_eq!(uncommitted["needs"], baseline_need("db/schema.sql", &why), "{uncommitted}");
        // A dump committed with (or after) the last migration is current.
        let dumped = committed_candidate(&[&[later[0]], &[later[1], schema]], &[]);
        assert!(dumped["needs"].is_null(), "{dumped}");
        let redumped = committed_candidate(&[&[schema], &later, &[schema]], &[]);
        assert!(redumped["needs"].is_null(), "{redumped}");
        // Later migrations in vendored code aren't the application's.
        let vendored = committed_candidate(
            &[
                &["db/schema.sql"],
                &["external/.gitattributes", "external/lib/migrations/20240101000000_init.js"],
            ],
            &[],
        );
        assert!(vendored["needs"].is_null(), "{vendored}");
    }

    #[test]
    fn without_history_only_script_migrations_beside_the_schema_count() {
        for (schema, migration) in [
            (
                "server/migrations/baseline/schema.sql",
                "server/migrations/20261108133726-add-expires-at-to-shares.js",
            ),
            ("db/schema.sql", "db/migrations/20240101000000_create_owners.ts"),
            ("db/schema/schema.sql", "db/migrations/Migration20240101000000.ts"),
        ] {
            let beside = candidate(&[schema, migration]);
            let why = format!(
                "the migrations beside it ({}) are JavaScript or TypeScript files",
                parent(migration)
            );
            assert_eq!(beside["needs"], baseline_need(schema, &why), "{beside}");
        }
        // Elsewhere in the repository, or not named as migrations are, they say nothing about the schema.
        for others in [
            &["services/billing/migrations/20240101000000_create_invoices.js"][..],
            &[
                "db/migrations/index.ts",
                "db/migrations/helpers.js",
                "db/migrations/20240101000000_types.d.ts",
            ],
            &["tests/db/migrations/20240101000000_create_owners.js"],
        ] {
            let files: Vec<&str> = ["db/schema.sql"].into_iter().chain(others.iter().copied()).collect();
            let quiet = candidate(&files);
            assert!(quiet["needs"].is_null(), "{quiet}");
        }
    }

    #[test]
    fn a_definition_that_names_its_schema_needs_no_current_dump() {
        let files = [
            "db/schema.sql".to_owned(),
            "db/migrations/20240101000000_create_owners.js".to_owned(),
        ];
        let listing = Listing {
            files: &files,
            subjects: &files,
            every: &files,
        };
        let root = tempfile::tempdir().unwrap();
        let runner = crate::runtime::Runner::new(root.path().to_path_buf(), false);
        assert_eq!(needs(&json!({}), None, &listing, &runner, root.path()).len(), 1);
        let adopted = json!({"extractor": EXTRACTOR, "inputs": {"schema": "db/schema.sql"}});
        assert!(needs(&json!({}), Some(&adopted), &listing, &runner, root.path()).is_empty());
    }
}
