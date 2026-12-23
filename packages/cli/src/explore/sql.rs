//! `sql-schema` proposals set `inputs.dialect` when the application names its database: its one database driver, ORM
//! provider or adapter (`pg` in `package.json`, Prisma's `provider = "postgresql"`, `gem "mysql2"`, `psycopg`,
//! `github.com/jackc/pgx`, `org.postgresql`, `Npgsql`). The extractor then checks column types (its unknown-type
//! warning) even when the SQL shows nothing only that dialect writes, where it would otherwise assume the dialect and
//! not check them. Only exactly one database family sets it: none, or several (a SQLite test database beside the
//! production one, an H2 in-memory database), leaves the extractor to detect the dialect as before. Manifests in test,
//! fixture, example and vendored directories (named in any case) don't count.
//!
//! A repository with several migration directories, or several `schema.sql` files (one per database, say), that the
//! extractor would choose between and nothing else it reads first is proposed with a blocking `configuration` need
//! naming them, since every extraction fails until `inputs.migrations` or `inputs.schema` selects one. One `schema.sql`
//! that later JavaScript or TypeScript migrations have outdated is proposed with a blocking need too ([`baseline`]).

use super::committed::Committed;
use super::policies::{Policy, configuration};
use manifests::{OTHER, reader};
use projections_extractor_catalog::candidacy::{sqlc_config, unchosen_migrations, unchosen_schemas};
use serde_json::{Value, json};
use std::collections::BTreeSet;

mod baseline;
mod manifests;

pub(super) const EXTRACTOR: &str = "sql-schema";

pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).prepare(|definition, scan, _, adopted| {
    if let Some(dialect) = proposed_dialect(definition, adopted, scan.listing.files, scan.committed) {
        definition["inputs"]["dialect"] = json!(dialect);
    }
    let needs = schema_needs(definition, adopted, scan.listing.every);
    if !needs.is_empty() {
        return configuration(needs);
    }
    configuration(baseline::needs(definition, adopted, scan.listing, scan.runner, scan.root))
})];

/// What a proposal of `definition` needs to read a schema: unless it (or the authored definition that adopts it,
/// `adopted`) names its schema or migrations, the migration directories, or else the `schema.sql` files, among `files`
/// (every file, as the extractor lists them) that the extractor can't choose between, which every extraction fails on
/// until `inputs.migrations` or `inputs.schema` names one.
fn schema_needs(definition: &Value, adopted: Option<&Value>, files: &[String]) -> Vec<Value> {
    if names_schema(definition, adopted) {
        return Vec::new();
    }
    let directories = unchosen_migrations(files);
    if !directories.is_empty() {
        return vec![blocking(format!(
            "the repository has several migration directories ({}): set inputs.migrations to the one to read",
            directories.join(", ")
        ))];
    }
    let unchosen = unchosen_schemas(files);
    if unchosen.is_empty() {
        return Vec::new();
    }
    let paths: Vec<&str> = unchosen.iter().map(|path| path.as_str()).collect();
    vec![blocking(format!(
        "the repository has several schema.sql files ({}): set inputs.schema to the one to read",
        paths.join(", ")
    ))]
}

/// Whether `definition`, or the authored definition that adopts it (`adopted`), names its schema or migrations.
fn names_schema(definition: &Value, adopted: Option<&Value>) -> bool {
    let named = |definition: &Value| {
        ["schema", "migrations"]
            .iter()
            .any(|input| definition["inputs"].get(input).is_some())
    };
    named(definition) || adopted.is_some_and(named)
}

/// A configuration need that every extraction fails without.
fn blocking(message: String) -> Value {
    json!({"kind": "configuration", "blocking": true, "message": message})
}

/// Directories whose manifests describe something other than the application: tests, fixtures, examples, vendored code.
const IGNORED: &[&str] = &[
    "test",
    "tests",
    "spec",
    "fixture",
    "fixtures",
    "testdata",
    "example",
    "examples",
    "sample",
    "samples",
    "vendor",
    "third_party",
    "node_modules",
];

/// The dialect to propose for `definition`, unless it (or the authored definition that adopts it, `adopted`) names
/// one: the one database family the manifests among `files` name.
fn proposed_dialect(definition: &Value, adopted: Option<&Value>, files: &[String], committed: &Committed) -> Option<&'static str> {
    let named = |definition: &Value| definition["inputs"].get("dialect").is_some();
    if named(definition) || adopted.is_some_and(named) {
        return None;
    }
    // The sqlc configuration the extractor reads chooses the dialect by its `engine`; with none it reads, the manifests
    // say.
    if sqlc_config(files).is_some() {
        return None;
    }
    let mut families = BTreeSet::new();
    for file in files.iter().filter(|file| !ignored(file)) {
        let Some(read) = reader(file) else { continue };
        let Some(text) = committed.text(file) else { continue };
        families.extend(read(&text));
    }
    match families.into_iter().collect::<Vec<_>>().as_slice() {
        [only] if *only != OTHER => Some(only),
        _ => None,
    }
}

/// Whether `file` is in a directory that describes something other than the application, named in any case (`Tests`).
fn ignored(file: &str) -> bool {
    file.split('/')
        .rev()
        .skip(1)
        .any(|directory| IGNORED.iter().any(|name| directory.eq_ignore_ascii_case(name)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    /// The dialect proposed for a repository of `files` (path, contents).
    fn proposed(files: &[(&str, &str)]) -> Option<&'static str> {
        let root = tempfile::tempdir().unwrap();
        for (path, contents) in files {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, contents).unwrap();
        }
        let listed: Vec<String> = files.iter().map(|(path, _)| (*path).to_owned()).collect();
        let project: &Path = root.path();
        let committed = Committed::working_tree(project);
        proposed_dialect(&json!({"extractor": EXTRACTOR}), None, &listed, &committed)
    }

    const SQL: (&str, &str) = ("migrations/001_orders.sql", "CREATE TABLE orders (id uuid PRIMARY KEY);");

    #[test]
    fn the_applications_one_database_driver_names_the_dialect() {
        let cases: [(&str, &str, &str); 8] = [
            (
                "package.json",
                r#"{"dependencies": {"@nestjs/core": "10", "pg": "8"}}"#,
                "postgresql",
            ),
            (
                "prisma/schema.prisma",
                "datasource db {\n  provider = \"mysql\"\n  url = env(\"URL\")\n}\n",
                "mysql",
            ),
            (
                "Gemfile",
                "source 'https://rubygems.org'\ngem 'rails'\ngem \"pg\", \"~> 1.5\"\n",
                "postgresql",
            ),
            ("requirements.txt", "Django==5.0\npsycopg[binary]>=3.1\n", "postgresql"),
            (
                "pyproject.toml",
                "[project]\ndependencies = [\"fastapi\", \"mysqlclient>=2\"]\n",
                "mysql",
            ),
            (
                "go.mod",
                "module x\n\nrequire (\n\tgithub.com/jackc/pgx/v5 v5.5.0\n)\n",
                "postgresql",
            ),
            (
                "pom.xml",
                "<project><dependencies><dependency><groupId>com.microsoft.sqlserver</groupId><artifactId>mssql-jdbc</artifactId></dependency></dependencies></project>",
                "sqlserver",
            ),
            (
                "src/Api/Api.csproj",
                "<PackageReference Include=\"Npgsql.EntityFrameworkCore.PostgreSQL\" Version=\"8\" />",
                "postgresql",
            ),
        ];
        for (path, text, dialect) in cases {
            assert_eq!(proposed(&[SQL, (path, text)]), Some(dialect), "{path}");
        }
    }

    #[test]
    fn none_or_several_families_leave_the_dialect_to_detection() {
        assert_eq!(proposed(&[SQL]), None);
        // A production and a test database, an unsupported one, and npm's dev dependencies.
        let both = r#"{"dependencies": {"pg": "8", "better-sqlite3": "9"}}"#;
        assert_eq!(proposed(&[SQL, ("package.json", both)]), None);
        let h2 = "<project><dependencies><dependency><groupId>org.postgresql</groupId><artifactId>postgresql</artifactId></dependency>\
                  <dependency><groupId>com.h2database</groupId><artifactId>h2</artifactId><scope>test</scope></dependency></dependencies></project>";
        let postgres_only = "<project><dependencies><dependency><groupId>org.postgresql</groupId><artifactId>postgresql</artifactId></dependency></dependencies></project>";
        assert_eq!(proposed(&[SQL, ("pom.xml", postgres_only)]), Some("postgresql"));
        assert_eq!(proposed(&[SQL, ("pom.xml", h2)]), None);
        let cockroach = "datasource db {\n  provider = \"cockroachdb\"\n}\n";
        assert_eq!(proposed(&[SQL, ("schema.prisma", cockroach)]), None);
        let dev = r#"{"dependencies": {"pg": "8"}, "devDependencies": {"sqlite3": "5"}}"#;
        assert_eq!(proposed(&[SQL, ("package.json", dev)]), Some("postgresql"));
        // Prose that mentions a database names no requirement.
        let prose = "[project]\ndescription = \"Talks to postgres\"\ndependencies = [\"mysqlclient>=2\"]\n";
        assert_eq!(proposed(&[SQL, ("pyproject.toml", prose)]), Some("mysql"));
        // sqlc's engine chooses the dialect.
        let sqlc = ("sqlc.yaml", "version: \"2\"\nsql:\n  - engine: sqlite\n    schema: schema.sql\n");
        assert_eq!(proposed(&[SQL, ("package.json", r#"{"dependencies": {"pg": "8"}}"#), sqlc]), None);
        let several = [
            SQL,
            ("package.json", r#"{"dependencies": {"pg": "8"}}"#),
            ("api/sqlc.yaml", sqlc.1),
            ("worker/sqlc.yaml", sqlc.1),
        ];
        assert_eq!(proposed(&several), Some("postgresql"));
        // One the extractor leaves out (a `tmp` copy) doesn't make a second.
        let scratch = [
            SQL,
            ("package.json", r#"{"dependencies": {"pg": "8"}}"#),
            sqlc,
            ("tmp/sqlc.yaml", sqlc.1),
        ];
        assert_eq!(proposed(&scratch), None);
        // An example application's driver doesn't count.
        let example = ("examples/mysql/package.json", r#"{"dependencies": {"mysql2": "3"}}"#);
        assert_eq!(
            proposed(&[SQL, ("package.json", r#"{"dependencies": {"pg": "8"}}"#), example]),
            Some("postgresql")
        );
    }

    #[test]
    fn a_nuget_include_names_each_package_it_lists() {
        let project = |items: &str| format!("<Project Sdk=\"Microsoft.NET.Sdk\">\n  <ItemGroup>\n    {items}\n  </ItemGroup>\n</Project>");
        let cases = [
            (
                "<PackageReference Include=\"Npgsql;Microsoft.Data.Sqlite\" Version=\"8.0.0\" />",
                None,
            ),
            (
                "<PackageReference Include=\"Serilog;Npgsql\" Version=\"8.0.0\" />",
                Some("postgresql"),
            ),
            (
                "<PackageReference IncludeAssets=\"runtime\" Include=\"Npgsql\" Version=\"8.0.0\" />",
                Some("postgresql"),
            ),
            ("<PackageReferenceMetadata Include=\"Npgsql\" />", None),
            ("<PackageReference Include=\"NpgsqlFakeTool\" />", None),
            (
                "<PackageReference Include=\"Npgsql\" />\n<PackageReference Remove=\"Npgsql\" />",
                None,
            ),
            ("<PackageReference Include=\"Npgsql\" Condition=\"false\" />", None),
        ];
        for (items, dialect) in cases {
            assert_eq!(proposed(&[SQL, ("src/Api/Api.csproj", &project(items))]), dialect, "{items}");
        }
        let disabled = "<Project><ItemGroup Condition=\" 'false' \"><PackageReference Include=\"Npgsql\" /></ItemGroup></Project>";
        assert_eq!(proposed(&[SQL, ("src/Api/Api.csproj", disabled)]), None);
    }

    #[test]
    fn only_a_poms_direct_dependencies_name_its_database() {
        let postgres =
            "<dependency><groupId>org.postgresql</groupId><artifactId>postgresql</artifactId><version>42.7.3</version></dependency>";
        let h2 = "<dependency><groupId>com.h2database</groupId><artifactId>h2</artifactId><version>2.2.224</version></dependency>";
        let pom = |inside: String| {
            format!("<project xmlns=\"http://maven.apache.org/POM/4.0.0\">\n<modelVersion>4.0.0</modelVersion>\n{inside}\n</project>")
        };
        let cases = [
            (
                format!("<dependencyManagement><dependencies>{postgres}</dependencies></dependencyManagement>"),
                None,
            ),
            (format!("<dependencies>{postgres}</dependencies>"), Some("postgresql")),
            (
                format!(
                    "<dependencies>{postgres}</dependencies><build><plugins><plugin><dependencies>{h2}</dependencies></plugin></plugins></build>"
                ),
                Some("postgresql"),
            ),
            (
                format!(
                    "<build><pluginManagement><plugins><plugin><dependencies>{postgres}</dependencies></plugin></plugins></pluginManagement></build>"
                ),
                None,
            ),
            (
                format!("<profiles><profile><dependencies>{postgres}</dependencies></profile></profiles>"),
                None,
            ),
            (
                format!("<description><![CDATA[<dependencies>{postgres}</dependencies>]]></description>"),
                None,
            ),
            (
                format!(
                    "<dependencies><dependency><groupId>com.mysql</groupId><artifactId>mysql-connector-j</artifactId><exclusions >{postgres}</exclusions></dependency></dependencies>"
                ),
                Some("mysql"),
            ),
            (
                format!(
                    "<dependencies>{}</dependencies>",
                    postgres.replace(">postgresql<", ">postgresql-bom<")
                ),
                None,
            ),
        ];
        for (inside, dialect) in cases {
            assert_eq!(proposed(&[SQL, ("pom.xml", &pom(inside.clone()))]), dialect, "{inside}");
        }
        let gradle = "buildscript {\n  dependencies { classpath 'com.h2database:h2:2.2.224' }\n}\n\
                      dependencies {\n  implementation platform('org.postgresql:postgresql-bom:42.7.3')\n  runtimeOnly 'com.mysql:mysql-connector-j:8.4.0'\n}\n";
        assert_eq!(proposed(&[SQL, ("build.gradle", gradle)]), Some("mysql"));
    }

    #[test]
    fn test_directories_are_ignored_in_any_case() {
        let api = (
            "src/Api/Api.csproj",
            "<Project><ItemGroup><PackageReference Include=\"Npgsql\" Version=\"8.0.0\" /></ItemGroup></Project>",
        );
        let tests = "<Project><PropertyGroup><IsTestProject>true</IsTestProject></PropertyGroup>\
                     <ItemGroup><PackageReference Include=\"Microsoft.Data.Sqlite\" Version=\"8.0.0\" /></ItemGroup></Project>";
        assert_eq!(
            proposed(&[SQL, api, ("Tests/Api.Tests/Api.Tests.csproj", tests)]),
            Some("postgresql")
        );
        assert_eq!(proposed(&[SQL, ("Tests/Api.Tests/Api.Tests.csproj", tests)]), None);
        let python = [
            SQL,
            ("requirements.txt", "psycopg==3.1.18\n"),
            ("Tests/requirements.txt", "aiosqlite\n"),
        ];
        assert_eq!(proposed(&python), Some("postgresql"));
    }

    #[test]
    fn python_requirements_are_read_by_their_normalized_names() {
        let cases = [
            ("requirements.txt", "psycopg2__binary>=2.9.9\n", Some("postgresql")),
            ("requirements.txt", "\u{feff}psycopg==3.1.18\n", Some("postgresql")),
            ("requirements.txt", "Django==5.0\npsycopg/\n", None),
            (
                "pyproject.toml",
                "[tool.poetry.dependencies]\npsycopg = { version = \"^3.1\", optional = true }\n",
                None,
            ),
        ];
        for (path, text, dialect) in cases {
            assert_eq!(proposed(&[SQL, (path, text)]), dialect, "{text}");
        }
    }

    #[test]
    fn only_runtime_requirements_files_count() {
        let runtime = ("requirements.txt", "psycopg==3.1.18\n");
        for other in [
            "requirements-dev.txt",
            "requirements/test.txt",
            "requirements/constraints.txt",
            "constraints.txt",
        ] {
            assert_eq!(proposed(&[SQL, runtime, (other, "aiosqlite\n")]), Some("postgresql"), "{other}");
        }
        for counted in ["requirements-prod.txt", "requirements/base.txt"] {
            assert_eq!(proposed(&[SQL, (counted, "psycopg==3.1.18\n")]), Some("postgresql"), "{counted}");
            assert_eq!(proposed(&[SQL, runtime, (counted, "aiosqlite\n")]), None, "{counted}");
        }
    }

    /// The `sql-schema` candidate explore proposes for a new Git repository of `files`, each holding one table.
    pub(super) fn candidate(files: &[&str]) -> Value {
        committed_candidate(&[], files)
    }

    /// The `sql-schema` candidate explore proposes for a new Git repository with a commit of each of `commits` (files
    /// written or rewritten) and then `uncommitted` files, each holding one table, except that a `.gitattributes` marks
    /// its directory vendored.
    pub(super) fn committed_candidate(commits: &[&[&str]], uncommitted: &[&str]) -> Value {
        let root = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(root.path()).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.com",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .current_dir(&root)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
        };
        let write = |files: &[&str], table: usize| {
            for file in files {
                let path = root.join(file);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                let contents = match path.file_name().and_then(|name| name.to_str()) {
                    Some(".gitattributes") => "* linguist-vendored".to_owned(),
                    _ => format!("CREATE TABLE owners_{table} (id integer PRIMARY KEY);"),
                };
                std::fs::write(path, contents).unwrap();
            }
        };
        git(&["init", "-q", "--template="]);
        for (index, files) in commits.iter().enumerate() {
            write(files, index);
            git(&["add", "--all"]);
            git(&["commit", "-q", "-m", "Change"]);
        }
        write(uncommitted, commits.len());
        let candidates = crate::explore::candidates(&crate::runtime::Runner::new(root.clone(), false), &root).unwrap();
        candidates
            .into_iter()
            .find(|candidate| candidate["extractor"] == EXTRACTOR)
            .unwrap()
    }

    #[test]
    fn several_schema_files_need_inputs_schema_naming_them() {
        let schemas = [
            "src/main/resources/db/h2/schema.sql",
            "src/main/resources/db/mysql/schema.sql",
            "src/main/resources/db/postgres/schema.sql",
        ];
        let several = candidate(&schemas);
        assert_eq!(
            several["needs"],
            json!([{"kind": "configuration", "blocking": true, "message": format!(
                "the repository has several schema.sql files ({}): set inputs.schema to the one to read",
                schemas.join(", ")
            )}]),
            "{several}"
        );
        // One schema.sql is read as it is, as are several beside the one migration directory read first.
        let one = candidate(&schemas[..1]);
        assert!(one["needs"].is_null(), "{one}");
        let migrations = candidate(&[schemas[0], schemas[1], "db/migrations/001_owners.sql"]);
        assert!(migrations["needs"].is_null(), "{migrations}");
    }

    #[test]
    fn several_migration_directories_need_inputs_migrations_naming_them() {
        let directories = ["apps/ui-library/supabase/migrations", "supabase/migrations"];
        let several = candidate(&[
            "apps/ui-library/supabase/migrations/20250417083412_add_todos.sql",
            "apps/www/schema.sql",
            "supabase/migrations/20251117000000_docs_search.sql",
        ]);
        assert_eq!(
            several["needs"],
            json!([{"kind": "configuration", "blocking": true, "message": format!(
                "the repository has several migration directories ({}): set inputs.migrations to the one to read",
                directories.join(", ")
            )}]),
            "{several}"
        );
        // One migration directory is read as it is.
        let one = candidate(&["supabase/migrations/20251117000000_docs_search.sql", "apps/www/schema.sql"]);
        assert!(one["needs"].is_null(), "{one}");
    }

    #[test]
    fn a_definition_that_names_its_schema_needs_none() {
        let schemas = ["db/h2/schema.sql".to_owned(), "db/mysql/schema.sql".to_owned()];
        let migrations = ["a/migrations/001.sql".to_owned(), "b/migrations/001.sql".to_owned()];
        for files in [&schemas, &migrations] {
            assert_eq!(schema_needs(&json!({}), None, files).len(), 1);
            for inputs in [json!({"schema": "db/h2/schema.sql"}), json!({"migrations": "a/migrations"})] {
                let adopted = json!({"extractor": EXTRACTOR, "inputs": inputs});
                assert!(schema_needs(&json!({}), Some(&adopted), files).is_empty(), "{inputs}");
                assert!(schema_needs(&json!({"inputs": inputs}), None, files).is_empty(), "{inputs}");
            }
        }
    }

    #[test]
    fn a_definition_that_names_its_dialect_keeps_it() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("package.json"), r#"{"dependencies": {"pg": "8"}}"#).unwrap();
        let committed = Committed::working_tree(root.path());
        let files = ["package.json".to_owned()];
        let adopted = json!({"extractor": EXTRACTOR, "inputs": {"dialect": "sqlite"}});
        assert_eq!(proposed_dialect(&json!({}), Some(&adopted), &files, &committed), None);
        assert_eq!(proposed_dialect(&json!({}), None, &files, &committed), Some("postgresql"));
    }
}
