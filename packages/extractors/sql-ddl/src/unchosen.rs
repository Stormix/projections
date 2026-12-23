//! What the files stage reads, or can't choose between, without inputs, for callers that propose definitions without
//! running it (`projections explore`): the one `schema.sql` it reads alone, and where it would fail asking for
//! `inputs.migrations` or `inputs.schema`.

use crate::files::{migration_directories, schema_files, sqlc_config, ssdt_project};

/// The `schema.sql` files among `files` that the files stage can't choose between without inputs, so that it fails
/// asking for `inputs.schema`: two or more outside test, fixture and vendored directories, where no sqlc configuration,
/// SSDT project or migration directory is read instead. Empty when it can choose.
pub fn unchosen_schemas(files: &[String]) -> Vec<&String> {
    if configured(files) || !migration_directories(files).is_empty() {
        return Vec::new();
    }
    several(schema_files(files, &[]))
}

/// The migration directories among `files` that the files stage can't choose between without inputs, so that it fails
/// asking for `inputs.migrations`: two or more outside test, fixture and vendored directories, where no sqlc
/// configuration or SSDT project is read instead. Empty when it can choose.
pub fn unchosen_migrations(files: &[String]) -> Vec<String> {
    if configured(files) {
        return Vec::new();
    }
    several(migration_directories(files))
}

/// The one `schema.sql` among `files` that the files stage reads without inputs when it reads nothing else: outside
/// test, fixture and vendored directories, where no sqlc configuration, SSDT project, migration directory or other
/// `schema.sql` is found. `None` when it reads something else, or nothing.
pub fn discovered_schema(files: &[String]) -> Option<&String> {
    if configured(files) || !migration_directories(files).is_empty() {
        return None;
    }
    match schema_files(files, &[]).as_slice() {
        [schema] => Some(schema),
        _ => None,
    }
}

/// Whether the files stage reads a sqlc configuration's schema or an SSDT project's files from `files` without inputs,
/// before any migration directory or `schema.sql`.
fn configured(files: &[String]) -> bool {
    sqlc_config(files).is_some() || ssdt_project(files).is_some()
}

/// `found` when it holds two or more, which the files stage can't choose between; else nothing.
fn several<T>(found: Vec<T>) -> Vec<T> {
    if found.len() > 1 { found } else { Vec::new() }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn the_one_schema_file_is_discovered_only_when_nothing_else_is_read() {
        let files = |paths: &[&str]| paths.iter().map(|path| (*path).to_owned()).collect::<Vec<_>>();
        let baseline = "server/migrations/baseline/schema.sql";
        let listed = files(&[baseline, "server/migrations/20261108133726-add-expires-at-to-shares.js"]);
        assert_eq!(discovered_schema(&listed).map(String::as_str), Some(baseline));
        assert_eq!(
            discovered_schema(&files(&[baseline, "tests/schema.sql"])).map(String::as_str),
            Some(baseline)
        );
        assert_eq!(discovered_schema(&files(&[baseline, "db/schema.sql"])), None);
        for first in ["sqlc.yaml", "db/Db.sqlproj", "db/migrations/001_users.sql"] {
            assert_eq!(discovered_schema(&files(&[baseline, first])), None, "{first}");
        }
    }

    #[test]
    fn several_migration_directories_are_unchosen_unless_sqlc_or_ssdt_is_read() {
        let files = |paths: &[&str]| paths.iter().map(|path| (*path).to_owned()).collect::<Vec<_>>();
        let projects = [
            "apps/ui-library/supabase/migrations/20250417083412_add_todos.sql",
            "supabase/migrations/20251117000000_docs_search.sql",
        ];
        assert_eq!(
            unchosen_migrations(&files(&projects)),
            ["apps/ui-library/supabase/migrations", "supabase/migrations"]
        );
        assert!(unchosen_migrations(&files(&projects[..1])).is_empty());
        let fixture = [projects[1], "tests/fixtures/migrations/001.sql"];
        assert!(unchosen_migrations(&files(&fixture)).is_empty());
        for first in ["sqlc.yaml", "db/Db.sqlproj"] {
            let mut listed = files(&projects);
            listed.push(first.to_owned());
            assert!(unchosen_migrations(&listed).is_empty(), "{first}");
        }
    }
}
