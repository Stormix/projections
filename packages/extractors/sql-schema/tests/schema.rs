//! What sql-schema reads: migrations replayed in order, statements it can't read listed and bounded, and each layout
//! and dialect it knows.

use projections_extractor_sdk::{Diagnostic, Failed, Summaries, normalize_extraction, repository_files, testing};
use projections_extractor_sql_ddl::{self as ddl, Dialect, Rules, Script, apply};
use projections_extractor_sql_schema::collect;
use serde_json::{Map, Value, json};
use std::fs;
use std::path::Path;

fn write(root: &Path, path: &str, text: impl AsRef<[u8]>) {
    let full = root.join(path);
    fs::create_dir_all(full.parent().unwrap()).unwrap();
    fs::write(full, text).unwrap();
}

#[test]
fn postgres_late_primary_key_keeps_the_same_output_order_as_an_inline_key() {
    // Rails consumes the constraint vector directly, not an unordered set of facts.
    for (column, alter) in [("id int PRIMARY KEY", ""), ("id int", "ALTER TABLE t ADD PRIMARY KEY(id);")] {
        let sql = format!("CREATE TABLE t ({column}, CHECK(id > 0)); {alter} CREATE INDEX ix ON t(id);");
        let schema = ddl::read(&[("schema.sql".to_owned(), sql)], Dialect::Postgres, &Rules::default());
        let kinds: Vec<_> = schema.tables[0].constraints.iter().map(|c| c.kind).collect();
        assert_eq!(kinds, ["primary-key", "check", "index"], "{column}");
    }
}

#[test]
fn postgres_cascade_binds_explicit_columns_to_the_first_eligible_index() {
    // Only an omitted target list requires the primary key.
    for (references, survives) in [("p(id)", true), ("p", false)] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    "CREATE TABLE p(id int);
CREATE UNIQUE INDEX earlier ON p(id);
ALTER TABLE p ADD PRIMARY KEY(id);
CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY(id) REFERENCES {references});
ALTER TABLE p DROP CONSTRAINT p_pkey CASCADE;"
                ),
            )],
            json!({"dialect":"postgresql"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert_eq!(constraint(&extraction, "c", "fk").is_some(), survives, "{references}");
    }
}

#[test]
fn postgres_reusing_a_table_name_does_not_steal_its_old_index() {
    for create in [
        "ALTER TABLE a RENAME TO p; ALTER TABLE p ADD PRIMARY KEY(x);",
        "CREATE TABLE p(x int PRIMARY KEY);",
        "ALTER TABLE a RENAME TO p; ALTER TABLE p ADD COLUMN y int PRIMARY KEY;",
    ] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    "CREATE TABLE a(x int);
CREATE TABLE p(id int PRIMARY KEY);
CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY(id) REFERENCES p(id));
ALTER TABLE p RENAME TO q;
{create}
ALTER INDEX p_pkey RENAME TO q_pkey;
ALTER TABLE q DROP CONSTRAINT q_pkey CASCADE;
ALTER TABLE p DROP CONSTRAINT p_pkey1;"
                ),
            )],
            json!({"dialect":"postgresql"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert!(constraint(&extraction, "c", "fk").is_none());
        assert!(!entities(&extraction).values().any(|e| e["data"]["type"] == "primary-key"));
    }
}

#[test]
fn postgres_missing_binding_does_not_retroactively_choose_a_later_key() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p(id int);
CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY(id) REFERENCES p(id));
ALTER TABLE p ADD CONSTRAINT u UNIQUE(id);
ALTER TABLE p DROP CONSTRAINT u CASCADE;",
        )],
        json!({"dialect":"postgresql"}),
    );
    assert!(diagnostics.contains("cannot determine which unique key supports"), "{diagnostics}");
    assert!(constraint(&extraction, "c", "fk").is_some());
}

#[test]
fn postgres_table_renames_preserve_generated_key_names_and_free_the_new_name() {
    for (drop, survives) in [("", true), ("ALTER TABLE q DROP CONSTRAINT p_pkey CASCADE;", false)] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    "CREATE TABLE p(id int PRIMARY KEY, x int);
CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY(id) REFERENCES p(id));
ALTER TABLE p RENAME TO intermediate;
ALTER TABLE intermediate RENAME TO q;
CREATE INDEX q_pkey ON q(x);
{drop}"
                ),
            )],
            json!({"dialect":"postgresql"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert!(!extraction.to_string().contains("sql-ddl:"));
        assert!(constraint(&extraction, "q", "q_pkey").is_some());
        assert_eq!(constraint(&extraction, "c", "fk").is_some(), survives);
        assert_eq!(
            entities(&extraction).contains_key("constraint:table%3Aq/primary-key/%5B%22id%22%5D"),
            survives
        );
    }
}

#[test]
fn postgres_primary_name_respects_the_relation_namespace() {
    // PostgreSQL avoids both relation and constraint names in the same schema.
    for (prior, key) in [
        ("CREATE SEQUENCE p_pkey;", "p_pkey1"),
        ("CREATE SEQUENCE p_pkey; CREATE SEQUENCE p_pkey1;", "p_pkey2"),
        ("CREATE TABLE p_pkey(id int);", "p_pkey1"),
        ("CREATE VIEW p_pkey AS SELECT 1 AS id;", "p_pkey1"),
        ("CREATE SCHEMA audit; CREATE SEQUENCE audit.p_pkey;", "p_pkey"),
        ("CREATE TABLE a(x int, CONSTRAINT p_pkey CHECK(x > 0));", "p_pkey1"),
        ("CREATE TABLE a(x int, CHECK(x > 0));", "p_pkey"),
        (
            "CREATE TABLE a(x int PRIMARY KEY, CONSTRAINT p_pkey FOREIGN KEY(x) REFERENCES a);",
            "p_pkey1",
        ),
        (
            "CREATE SCHEMA audit; CREATE TABLE audit.a(x int, CONSTRAINT p_pkey CHECK(x > 0));",
            "p_pkey",
        ),
        (
            "CREATE TABLE a(x int, CONSTRAINT p_pkey CHECK(x > 0)); ALTER TABLE a DROP CONSTRAINT p_pkey;",
            "p_pkey",
        ),
        ("CREATE TYPE p_pkey AS ENUM ('a');", "p_pkey"),
        ("CREATE SEQUENCE public.p_pkey;", "p_pkey1"),
        (r#"CREATE SEQUENCE "P_pkey";"#, "p_pkey"),
        ("CREATE SEQUENCE p_pkey; DROP SEQUENCE p_pkey;", "p_pkey"),
    ] {
        for declaration in [
            "CREATE TABLE p(id int PRIMARY KEY);",
            "CREATE TABLE p(id int); ALTER TABLE p ADD PRIMARY KEY(id);",
        ] {
            let sql = format!("{prior} {declaration} CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY(id) REFERENCES p);");
            for (change, survives) in [
                ("".to_owned(), true),
                (format!("ALTER TABLE p DROP CONSTRAINT {key} CASCADE;"), false),
            ] {
                let (extraction, diagnostics) = extract(&[("schema.sql", format!("{sql} {change}"))], json!({"dialect":"postgresql"}));
                assert!(diagnostics.is_empty(), "{diagnostics}");
                assert_eq!(constraint(&extraction, "c", "fk").is_some(), survives, "{sql} {change}");
            }
        }
    }
}

#[test]
fn postgres_sibling_check_reserves_a_name_without_backing_the_foreign_key() {
    for (drop, survives) in [("p_pkey", true), ("p_pkey1", false)] {
        let sql = format!(
            "CREATE TABLE p(id int PRIMARY KEY, x int, CONSTRAINT p_pkey CHECK(x > 0));
             CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY(id) REFERENCES p);
             ALTER TABLE p DROP CONSTRAINT {drop} CASCADE;"
        );
        let (extraction, diagnostics) = extract(&[("schema.sql", sql)], json!({"dialect":"postgresql"}));
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert_eq!(constraint(&extraction, "c", "fk").is_some(), survives, "{drop}");
        assert_eq!(constraint(&extraction, "p", "p_pkey").is_some(), !survives, "{drop}");
    }
}

#[test]
fn sqlite_single_quoted_rename_targets_are_identifiers_in_expressions() {
    for (target, expected) in [("'renamed'", r#""renamed""#), ("'a\"b'", r#""a""b""#), ("'a''b'", r#""a'b""#)] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    "CREATE TABLE t(x INTEGER, CHECK (x > 0));
CREATE INDEX ix ON t(x) WHERE x <> 'x';
ALTER TABLE t RENAME COLUMN x TO {target};"
                ),
            )],
            json!({"dialect":"sqlite"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        let actual = target[1..target.len() - 1].replace("''", "'");
        assert!(
            entities(&extraction)
                .values()
                .any(|item| item["kind"] == "column" && item["label"] == actual)
        );
        assert_eq!(constraint(&extraction, "t", "ix").unwrap()["data"]["columns"], json!([actual]));
        let items = entities(&extraction);
        let check = items.values().find(|e| e["data"]["type"] == "check").unwrap();
        assert_eq!(check["data"]["expression"], format!("{expected} > 0"));
        assert_eq!(
            constraint(&extraction, "t", "ix").unwrap()["data"]["where"],
            format!("{expected} <> 'x'")
        );
    }
}

#[test]
fn sqlite_quoted_targets_bind_generated_columns_and_expression_indexes() {
    for (target, expected) in [("'r'", r#""r""#), ("''", r#""""#)] {
        for again in [false, true] {
            let next = if again {
                format!("ALTER TABLE t RENAME COLUMN {target} TO z;")
            } else {
                String::new()
            };
            let sql = format!(
                "CREATE TABLE t(x INT, y INT GENERATED ALWAYS AS (x+1), CHECK(x>0));
CREATE INDEX e ON t(x+1);
ALTER TABLE t RENAME COLUMN x TO {target};
{next}"
            );
            let (extraction, diagnostics) = extract(&[("schema.sql", sql)], json!({"dialect":"sqlite"}));
            assert!(diagnostics.is_empty(), "{diagnostics}");
            let column = if again { "z" } else { expected };
            let items = entities(&extraction);
            assert_eq!(items["column:table%3At/y"]["data"]["generated"], format!("{column}+1"));
            assert_eq!(
                constraint(&extraction, "t", "e").unwrap()["data"]["expression"],
                format!("{column}+1")
            );
            let check = items.values().find(|e| e["data"]["type"] == "check").unwrap();
            assert_eq!(check["data"]["expression"], format!("{column}>0"));
        }
    }
}

#[test]
fn sqlite_renames_the_quoted_reference_again_but_not_the_matching_literal() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t(x TEXT, CHECK (x <> 'middle'));
ALTER TABLE t RENAME COLUMN x TO 'middle';
ALTER TABLE t RENAME COLUMN 'middle' TO final_name;",
        )],
        json!({"dialect":"sqlite"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let items = entities(&extraction);
    let check = items.values().find(|e| e["data"]["type"] == "check").unwrap();
    assert_eq!(check["data"]["expression"], "final_name <> 'middle'");
}

#[test]
fn postgres_partial_index_ids_preserve_the_first_and_ignore_predicate_spacing() {
    let base = "constraint:table%3At/index/%5B%22x%22%5D";
    let ids = |rest: &str| {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!("CREATE TABLE t(x int); CREATE INDEX ON t(x) WHERE x > 0; {rest}"),
            )],
            json!({"dialect":"postgresql"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        let mut ids: Vec<_> = entities(&extraction).keys().filter(|id| id.starts_with(base)).cloned().collect();
        ids.sort();
        ids
    };
    assert_eq!(ids(""), [base]);
    let pair = ids("CREATE INDEX ON t(x) WHERE x<0;");
    assert_eq!(pair.len(), 2);
    assert_eq!(pair[0], base);
    assert_eq!(pair, ids("CREATE INDEX ON t(x) WHERE (x  <  0);"));
    assert_ne!(pair, ids("CREATE INDEX ON t(x) WHERE x < -1;"));
    assert_eq!(ids("CREATE INDEX ON t(x);").len(), 2);
    let compound = |predicate: &str| ids(&format!("CREATE INDEX ON t(x) WHERE {predicate};"));
    assert_eq!(compound("((x < 0) AND (x > -5))"), compound("x < 0 AND x > -5"));
    // A third term makes the left operand a boolean subtree. Keep its grouping, not comparison wrappers.
    for (plain, wrapped) in [
        ("x > 0 AND x < 5 AND x <> 3", "((x > 0) AND (x < 5) AND (x <> 3))"),
        ("x < 0 OR x > 5 OR x = 3", "((x < 0) OR (x > 5) OR (x = 3))"),
        ("(x < 0 OR x > 2) AND x < 4", "(((x < 0) OR (x > 2)) AND (x < 4))"),
        ("x < 4 AND (x < 0 OR x > 2)", "(x < 4) AND ((x < 0) OR (x > 2))"),
    ] {
        assert_eq!(compound(plain), compound(wrapped), "{plain}");
    }
    assert_ne!(compound("(x < 0 OR x > 2) AND x < 4"), compound("x < 0 OR x > 2 AND x < 4"));
}

/// The extraction of `files` with `inputs`, and its diagnostics.
fn extract(files: &[(&str, impl AsRef<[u8]>)], inputs: Value) -> (Value, String) {
    let root = tempfile::tempdir().unwrap();
    for (path, text) in files {
        write(root.path(), path, text);
    }
    let definition = json!({"id": "schema", "extractor": "sql-schema", "inputs": inputs});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let extraction = testing::extract(&cx, collect).unwrap();
    (extraction, cx.diagnostics())
}

fn entities(extraction: &Value) -> Map<String, Value> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| (entity["id"].as_str().unwrap().to_owned(), entity.clone()))
        .collect()
}

fn columns(extraction: &Value, table: &str) -> Vec<String> {
    let prefix = format!("column:table%3A{table}/");
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["id"].as_str().and_then(|id| id.strip_prefix(&prefix)).map(str::to_owned))
        .collect()
}

#[test]
fn migrations_replay_renames_and_drops_and_keys_follow_them() {
    let (extraction, diagnostics) = extract(
        &[
            (
                "migrations/001_init.up.sql",
                "CREATE TABLE teams (id serial PRIMARY KEY, name text);
CREATE TABLE people (id serial PRIMARY KEY, team_id int REFERENCES teams (id), nick text, legacy text);
CREATE INDEX people_nick_idx ON people (nick);
CREATE TABLE scratch (id int);",
            ),
            (
                "migrations/002_rework.up.sql",
                "ALTER TABLE teams RENAME TO squads;
ALTER TABLE squads RENAME COLUMN id TO squad_id;
ALTER TABLE people RENAME COLUMN team_id TO squad_id;
ALTER TABLE people DROP COLUMN legacy, ADD COLUMN email varchar(200) NOT NULL DEFAULT '';
ALTER TABLE people ALTER COLUMN nick SET NOT NULL, ALTER COLUMN email DROP DEFAULT;
ALTER INDEX people_nick_idx RENAME TO people_nickname_idx;
DROP TABLE scratch;
DROP TABLE IF EXISTS never_was;
DROP TABLE missing;",
            ),
        ],
        json!({}),
    );
    let tables = entities(&extraction);
    assert!(!tables.contains_key("table:teams") && !tables.contains_key("table:scratch"));
    assert_eq!(columns(&extraction, "people"), ["id", "squad_id", "nick", "email"]);
    let nick = &tables["column:table%3Apeople/nick"]["data"];
    assert_eq!(nick["nullable"], false);
    assert_eq!(tables["column:table%3Apeople/email"]["data"]["hasDefault"], false);
    assert!(tables.contains_key("constraint:table%3Apeople/index/people_nickname_idx"));
    let key = tables
        .values()
        .find(|e| e["data"]["type"] == "foreign-key")
        .expect("the key to squads");
    assert_eq!(
        (&key["data"]["columns"], &key["data"]["target"], &key["data"]["references"]),
        (&json!(["squad_id"]), &json!("table:squads"), &json!(["squad_id"]))
    );
    // Dropping a table that never was is a note, not a failure; `IF EXISTS` isn't even that.
    assert_eq!(
        extraction["metadata"]["notes"],
        json!(["migrations/002_rework.up.sql:9: drops table missing, which doesn't exist"])
    );
    assert!(diagnostics.contains("drops table missing"), "{diagnostics}");
}

#[test]
fn statements_it_cannot_read_are_listed_with_bounded_diagnostics() {
    let functions: String = (0..30)
        .map(|n| format!("CREATE FUNCTION f{n}() RETURNS int LANGUAGE sql AS $$ SELECT {n} $$;\n"))
        .collect();
    let (extraction, diagnostics) = extract(
        &[
            ("db/migrations/1_functions.sql", functions.as_str()),
            ("db/migrations/2_broken.sql", "CREATE TABLE broken (note text DEFAULT 'unclosed);\n"),
            (
                "db/migrations/3_after.sql",
                "CREATE TABLE after_broken (id int PRIMARY KEY);\nCREATE TABLE odd (id int) PARTITION BY RANGE (id) WHATEVER;\n",
            ),
        ],
        json!({"dialect": "postgresql"}),
    );
    // Every file after the one that can't be tokenized is still applied.
    assert!(entities(&extraction).contains_key("table:after_broken"));
    let metadata = &extraction["metadata"];
    assert_eq!(metadata["skippedCount"], 31);
    assert_eq!(metadata["skipped"][30]["kind"], "CREATE TABLE");
    assert!(
        metadata["notes"][0].as_str().unwrap().starts_with("db/migrations/2_broken.sql:1:"),
        "{}",
        metadata["notes"]
    );
    let lines: Vec<&str> = diagnostics.lines().collect();
    assert_eq!(
        lines.iter().filter(|line| line.contains("not a schema statement")).count(),
        20,
        "{diagnostics}"
    );
    assert!(
        lines.contains(&"11 more statements aren't read; metadata.skipped lists them"),
        "{diagnostics}"
    );
    assert!(metadata["limitations"].as_array().unwrap().contains(&json!(
        "31 statements aren't read (1 CREATE TABLE, 30 CREATE FUNCTION); metadata.skipped lists each."
    )));
}

#[test]
fn a_table_it_cannot_read_is_listed_before_any_number_of_procedures() {
    let procedures: String = (0..600)
        .map(|n| format!("CREATE PROCEDURE [dbo].[P{n}] AS BEGIN SELECT {n} END\nGO\n"))
        .collect();
    // A zero-width space pasted before a statement, which no database reads, comes before its first word.
    let tables = "CREATE TABLE [dbo].[Read] ([Id] INT NOT NULL)\nGO\n\u{200b}CREATE TABLE [dbo].[Unread] ([Id] INT NOT NULL)\nGO\n";
    let (extraction, diagnostics) = extract(
        &[("db/1_procedures.sql", procedures.as_str()), ("db/2_tables.sql", tables)],
        json!({"schema": ["db/1_procedures.sql", "db/2_tables.sql"], "dialect": "sqlserver"}),
    );
    assert!(entities(&extraction).contains_key("table:Read"));
    let metadata = &extraction["metadata"];
    assert_eq!(metadata["skippedCount"], 601);
    let listed = metadata["skipped"].as_array().unwrap();
    assert_eq!(listed.len(), 500);
    let table = json!({"source": "db/2_tables.sql", "line": 3, "kind": "CREATE TABLE", "text": "\u{200b}CREATE TABLE [dbo].[Unread] ([Id] INT NOT NULL)"});
    assert_eq!(listed.last(), Some(&table), "{}", metadata["skipped"]);
    let first = diagnostics.lines().find(|line| line.contains("not a schema statement")).unwrap();
    assert!(
        first.starts_with("db/2_tables.sql:3: not a schema statement Projections reads (CREATE TABLE)"),
        "{diagnostics}"
    );
    assert!(metadata["limitations"].as_array().unwrap().contains(&json!(
        "601 statements aren't read (1 CREATE TABLE, 600 CREATE PROCEDURE); metadata.skipped lists each."
    )));
}

#[test]
fn reads_liquibase_changelogs_and_atlas_directories() {
    let (liquibase, _) = extract(
        &[
            (
                "db/migrations/001-users.sql",
                "--liquibase formatted sql\n--changeset dev:1\nCREATE TABLE users (id int PRIMARY KEY);\n--rollback DROP TABLE users;\n",
            ),
            (
                "db/migrations/002-email.sql",
                "-- liquibase formatted sql\n--changeset dev:2\nALTER TABLE users ADD COLUMN email text;\n",
            ),
        ],
        json!({}),
    );
    assert_eq!(liquibase["metadata"]["layout"], "liquibase");
    assert_eq!(columns(&liquibase, "users"), ["id", "email"]);
    let (atlas, _) = extract(
        &[
            ("migrations/atlas.sum", "h1:abc=\n"),
            ("migrations/20240102000000_b.sql", "ALTER TABLE a ADD COLUMN b int;\n"),
            (
                "migrations/20240101000000_a.sql",
                "CREATE TABLE a (id int);\nCREATE TABLE atlas_schema_revisions (version text);\n",
            ),
        ],
        json!({}),
    );
    assert_eq!(atlas["metadata"]["layout"], "atlas");
    assert_eq!(columns(&atlas, "a"), ["id", "b"]);
    // Atlas's own revisions table is bookkeeping.
    assert!(!entities(&atlas).contains_key("table:atlas_schema_revisions"));
}

/// Each entity's ID and data: what a comparison compares, without where each item was read from.
fn items(extraction: &Value) -> Vec<(String, Value)> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| (entity["id"].as_str().unwrap().to_owned(), entity["data"].clone()))
        .collect()
}

/// The extraction of the fixture `tests/fixtures/<name>` with `inputs`, or why it failed.
fn fixture(name: &str, inputs: Value) -> anyhow::Result<Value> {
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name);
    let definition = json!({"id": "schema", "extractor": "sql-schema", "inputs": inputs});
    let cx = testing::context(&project, definition).with_files(repository_files(&project).unwrap());
    testing::extract(&cx, collect)
}

/// The file names of an extraction's migrations, in the order they ran.
fn migration_order(extraction: &Value) -> Vec<&str> {
    extraction["metadata"]["migrations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["source"].as_str().unwrap().rsplit('/').next().unwrap())
        .collect()
}

/// The journal fixture's migrations in the order its lock lists them: a migration merged second runs after the one
/// before it, whatever its timestamp.
const JOURNAL_LOCK_ORDER: [&str; 4] = [
    "init.sql",
    "20240305090000_entry_tags.sql",
    "20240312150000_publications.sql",
    "20240310120000_publication_slugs.sql",
];

#[test]
fn reads_a_reylo_migrate_project_s_schema_sql_or_its_migrations_in_its_lock_s_order() {
    // The schema.sql beside its lock is the schema, though its migrations directory is the one directory.
    let declared = fixture("journal/v2", json!({})).unwrap();
    assert_eq!(declared["metadata"]["sources"], json!(["reylo/schema.sql"]));
    assert_eq!(declared["metadata"]["layout"], Value::Null);
    // Its migrations replay in the lock's order, which runs a migration merged second after the one before it, and
    // reach the tables schema.sql declares.
    let migrated = fixture("journal/v2", json!({"migrations": "reylo/migrations"})).unwrap();
    assert_eq!(migrated["metadata"]["layout"], "reylo");
    assert_eq!(migration_order(&migrated), JOURNAL_LOCK_ORDER);
    let mut from_schema = items(&declared);
    let mut from_migrations = items(&migrated);
    from_schema.sort_by(|a, b| a.0.cmp(&b.0));
    from_migrations.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(from_migrations, from_schema);
}

#[test]
fn a_reylo_migrations_directory_sqlc_names_replays_in_the_order_of_the_lock_beside_it() {
    let extraction = fixture("journal/sqlc", json!({})).unwrap();
    assert_eq!(extraction["metadata"]["layout"], "reylo");
    assert_eq!(migration_order(&extraction), JOURNAL_LOCK_ORDER);
    // The slugs migration finds the publications table it alters, so the migrations reach the declared schema.
    assert_eq!(extraction["metadata"]["notes"], json!([]));
    let mut from_migrations = items(&extraction);
    let mut from_schema = items(&fixture("journal/v2", json!({})).unwrap());
    from_schema.sort_by(|a, b| a.0.cmp(&b.0));
    from_migrations.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(from_migrations, from_schema);
    // Directories with locks of their own each replay in their own lock's order.
    let two = fixture("journal/sqlc-two-locks", json!({})).unwrap();
    assert_eq!(two["metadata"]["layout"], "reylo");
    let billing = ["init.sql", "20240305000000_payments.sql", "20240302000000_payment_methods.sql"];
    assert_eq!(migration_order(&two), [JOURNAL_LOCK_ORDER.as_slice(), &billing].concat());
    assert_eq!(two["metadata"]["notes"], json!([]));
    assert_eq!(columns(&two, "payments"), ["id", "invoice_id", "method"]);
}

#[test]
fn only_the_reylo_lock_beside_the_migrations_directory_orders_it() {
    // A reylo.lock left inside the migrations directory isn't Reylo's lock, as Reylo reads only the one beside it.
    let extraction = fixture("journal/stray-lock", json!({})).unwrap();
    assert_eq!(extraction["metadata"]["layout"], "reylo");
    assert_eq!(migration_order(&extraction), JOURNAL_LOCK_ORDER);
    assert_eq!(extraction["metadata"]["notes"], json!([]));
}

#[test]
fn a_reylo_lock_s_problems_cite_its_entries_by_number_never_its_values() {
    // A migration listed twice runs once, and its second entry is a duplicate, not a file the directory lacks.
    let duplicate = fixture("journal/duplicate-entry", json!({})).unwrap();
    assert_eq!(migration_order(&duplicate), ["init.sql", "20240305090000_entry_tags.sql"]);
    assert_eq!(
        duplicate["metadata"]["ignored"],
        json!([{"source": "reylo/reylo.lock", "reason": "entry 3 of its migrations repeats entry 1"}])
    );
    // A lock it can't read fails, saying where without repeating what the file holds.
    for (name, summary, first, value) in [
        (
            "journal/draft-version",
            "This extractor doesn't read this version of Reylo Migrate's lock: set inputs.schema to read the schema file instead",
            "a lock of a version Projections doesn't read (it reads 1 to 2)",
            "draft",
        ),
        (
            "journal/unnamed-entry",
            "Reylo Migrate's lock can't be read: fix it, or set inputs.schema to read the schema file instead",
            "entry 2 of its migrations has no name",
            "sample",
        ),
    ] {
        let error = fixture(name, json!({})).unwrap_err();
        let failed = Failed::summarized(&error, Summaries::Sdk);
        assert_eq!(failed.summary, summary, "{name}");
        assert_eq!(failed.first, Some(Diagnostic::new(first).at("reylo/reylo.lock", None)), "{name}");
        assert!(!format!("{error:#}").contains(value), "{name}: {error:#}");
    }
}

#[test]
fn a_reylo_project_without_schema_sql_replays_its_migrations_in_its_lock_s_order() {
    // Its schema from a command (`migrate.schema`), in a directory of its own (`dir`): no schema.sql to read.
    let (extraction, diagnostics) = extract(
        &[
            (".reylo.yaml", "dir: db\nmigrate:\n  schema: $(cat schema/tables.sql)\n"),
            (
                "db/reylo.lock",
                "version: 1\nmigrations:\n  - name: init.sql\n    checksum: 8f2a61c0\n  - name: 20240312150000_b.sql\n    checksum: c2e85a19\n  - name: 20240310120000_a.sql\n    checksum: 47fd0b63\n",
            ),
            (
                "db/migrations/init.sql",
                "create table notes (id bigint primary key, body text not null);\n",
            ),
            (
                "db/migrations/20240312150000_b.sql",
                "create table labels (id bigint primary key);\n",
            ),
            (
                "db/migrations/20240310120000_a.sql",
                "alter table labels add column name text not null;\n",
            ),
            // Written after the lock, and not yet in it: it runs last.
            (
                "db/migrations/20240401000000_draft.sql",
                "alter table notes alter column body drop not null;\n",
            ),
            ("schema/tables.sql", "create table unrelated (id int);\n"),
        ],
        json!({}),
    );
    assert_eq!(extraction["metadata"]["layout"], "reylo");
    assert_eq!(columns(&extraction, "labels"), ["id", "name"]);
    assert_eq!(entities(&extraction)["column:table%3Anotes/body"]["data"]["nullable"], true);
    assert!(!entities(&extraction).contains_key("table:unrelated"));
    assert!(!diagnostics.contains("labels"), "{diagnostics}");
}

#[test]
fn a_reylo_lock_names_the_layout_only_of_reylo_migrations_and_only_when_no_other_is_chosen() {
    // Flyway's migrations beside a lock replay as Flyway's, and a schema.sql beside them isn't read.
    let (flyway, _) = extract(
        &[
            ("db/reylo.lock", "version: 1\nmigrations: []\n"),
            ("db/schema.sql", "CREATE TABLE declared (id int);\n"),
            ("db/migrations/V1__a.sql", "CREATE TABLE a (id int);\n"),
        ],
        json!({}),
    );
    assert_eq!(flyway["metadata"]["layout"], "flyway");
    assert_eq!(columns(&flyway, "a"), ["id"]);
    assert!(!entities(&flyway).contains_key("table:declared"));
    // A Reylo project's migrations replay in the layout chosen, rather than its schema.sql being read.
    let reylo = [
        (
            "db/reylo.lock",
            "version: 1\nmigrations:\n  - name: init.sql\n    checksum: 8f2a61c0\n",
        ),
        ("db/schema.sql", "CREATE TABLE declared (id int);\n"),
        ("db/migrations/init.sql", "CREATE TABLE a (id int);\n"),
    ];
    let (chosen, _) = extract(&reylo, json!({"layout": "numbered"}));
    assert_eq!(chosen["metadata"]["layout"], "numbered");
    assert_eq!(columns(&chosen, "a"), ["id"]);
    assert!(!entities(&chosen).contains_key("table:declared"));
    let (as_flyway, _) = extract(&reylo, json!({"layout": "flyway"}));
    assert_eq!(as_flyway["metadata"]["layout"], "flyway");
    assert!(!entities(&as_flyway).contains_key("table:declared"));
    let (declared, _) = extract(&reylo, json!({"layout": "reylo"}));
    assert_eq!(declared["metadata"]["sources"], json!(["db/schema.sql"]));
}

#[test]
fn only_sql_files_are_read_and_a_reylo_lock_only_to_order_a_reylo_directory() {
    let not_utf8: &[u8] = b"\xff\xfe\n";
    let (atlas, _) = extract(
        &[
            ("migrations/atlas.sum", not_utf8),
            ("migrations/20240101000000_a.sql", b"CREATE TABLE a (id int);\n".as_slice()),
        ],
        json!({}),
    );
    assert_eq!(atlas["metadata"]["layout"], "atlas");
    assert_eq!(columns(&atlas, "a"), ["id"]);
    let (numbered, _) = extract(
        &[
            ("db/reylo.lock", not_utf8),
            ("db/migrations/1_a.sql", b"CREATE TABLE a (id int);\n".as_slice()),
        ],
        json!({"layout": "numbered"}),
    );
    assert_eq!(columns(&numbered, "a"), ["id"]);
}

#[test]
fn numbered_and_unnumbered_files_of_a_layout_it_doesn_t_know_warn_that_the_unnumbered_run_last() {
    let mixed = [
        ("db/migrations/init.sql", "CREATE TABLE a (id int);\n"),
        ("db/migrations/20240101000000_b.sql", "ALTER TABLE a ADD COLUMN b int;\n"),
    ];
    let (extraction, diagnostics) = extract(&mixed, json!({}));
    assert_eq!(extraction["metadata"]["layout"], "numbered");
    assert!(
        diagnostics.contains("init.sql has no leading number, so it runs after the numbered migrations"),
        "{diagnostics}"
    );
    // The layout chosen, or every file numbered, is no assumption.
    let (_, chosen) = extract(&mixed, json!({"layout": "numbered"}));
    assert!(!chosen.contains("no leading number"), "{chosen}");
    let (_, numbered) = extract(&[("db/migrations/1_a.sql", "CREATE TABLE a (id int);\n")], json!({}));
    assert!(!numbered.contains("no leading number"), "{numbered}");
}

#[test]
fn says_which_dialect_it_assumed_when_the_syntax_is_ambiguous() {
    let (extraction, diagnostics) = extract(
        &[("schema.sql", "CREATE TABLE plain (id integer PRIMARY KEY, name text);\n")],
        json!({}),
    );
    assert_eq!(extraction["metadata"]["dialect"]["name"], "postgresql");
    assert!(
        diagnostics.contains("Dialect: nothing in the files is only one dialect's syntax"),
        "{diagnostics}"
    );
    let (chosen, diagnostics) = extract(
        &[("schema.sql", "CREATE TABLE plain (id integer PRIMARY KEY);\n")],
        json!({"dialect": "sqlite"}),
    );
    assert_eq!(chosen["metadata"]["dialect"], json!({"name": "sqlite", "detected": false}));
    assert!(diagnostics.is_empty(), "{diagnostics}");
}

/// The `database` renderer's `sql-billing` and `sql-circulation` scenario fixtures are the billing and circulation
/// fixtures' extractions, as the runner normalizes them.
#[test]
fn the_database_renderer_scenarios_are_this_extractor_s_output() {
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/database/fixtures");
    for fixture in ["billing", "circulation"] {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(fixture);
        for (revision, side) in [("v1", "before"), ("v2", "after")] {
            let root = fixtures.join(revision).canonicalize().unwrap();
            let definition = json!({"id": "schema", "extractor": "sql-schema", "inputs": {}});
            let cx = testing::context(&root, definition).with_files(repository_files(&root).unwrap());
            let extraction = normalize_extraction(&testing::extract(&cx, collect).unwrap()).unwrap();
            testing::golden(&renderer.join(format!("sql-{fixture}-{side}.json")), &extraction);
        }
    }
}

fn constraint<'e>(extraction: &'e Value, table: &str, name: &str) -> Option<&'e Value> {
    let table = format!("table:{table}");
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "constraint" && e["data"]["table"] == table.as_str() && e["data"]["databaseName"] == name)
}

#[test]
fn postgres_cascade_ignores_changes_to_other_indexes() {
    for (extra, remove) in [
        ("CREATE UNIQUE INDEX uq ON p(id);", "DROP INDEX uq;"),
        ("ALTER TABLE p ADD CONSTRAINT uq UNIQUE(id);", "ALTER TABLE p DROP CONSTRAINT uq;"),
        (
            "ALTER TABLE p ADD CONSTRAINT uq UNIQUE(id);",
            "ALTER TABLE p DROP CONSTRAINT uq CASCADE;",
        ),
        (
            "ALTER TABLE p ADD CONSTRAINT uq UNIQUE(id);",
            "ALTER TABLE p DROP CONSTRAINT uq, ADD CONSTRAINT uq UNIQUE(c2); ALTER TABLE p DROP CONSTRAINT uq CASCADE;",
        ),
    ] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    "CREATE TABLE p(ID int PRIMARY KEY, c2 int); {extra} CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY(id) REFERENCES p(id)); {remove} CREATE UNIQUE INDEX later ON p(id); ALTER TABLE p DROP CONSTRAINT P_PKEY CASCADE;"
                ),
            )],
            json!({"dialect": "postgresql"}),
        );
        assert!(constraint(&extraction, "c", "fk").is_none(), "{remove}: {diagnostics}");
        assert!(diagnostics.is_empty(), "{remove}: {diagnostics}");
    }
}

#[test]
fn postgres_cascade_tracks_renamed_keys_even_when_names_are_reused_on_one_line() {
    for (drop, survives) in [("uq", true), ("original", false)] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    "CREATE TABLE p(a int CONSTRAINT uq UNIQUE,b int); CREATE TABLE c(x int,CONSTRAINT fk FOREIGN KEY(x) REFERENCES p(a)); ALTER TABLE p RENAME CONSTRAINT uq TO original; ALTER TABLE p ADD CONSTRAINT uq UNIQUE(b); ALTER TABLE p DROP CONSTRAINT {drop} CASCADE;"
                ),
            )],
            json!({"dialect": "postgresql"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert_eq!(constraint(&extraction, "c", "fk").is_some(), survives, "{drop}");
        assert!(!extraction.to_string().contains("sql-ddl:"));
    }
}

#[test]
fn postgres_cascade_matches_folded_but_not_distinct_quoted_columns() {
    for column in ["id", "ID"] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    r#"CREATE TABLE p(id int PRIMARY KEY, "ID" int UNIQUE);
CREATE TABLE c(x int, y int, CONSTRAINT folded FOREIGN KEY(x) REFERENCES p({column}),
 CONSTRAINT quoted FOREIGN KEY(y) REFERENCES p("ID"));
ALTER TABLE p DROP CONSTRAINT p_pkey CASCADE;"#
                ),
            )],
            json!({"dialect": "postgresql"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert!(constraint(&extraction, "c", "folded").is_none());
        assert!(constraint(&extraction, "c", "quoted").is_some());
        assert!(!extraction.to_string().contains("sql-ddl:"));
    }
}

#[test]
fn postgres_drop_constraint_cascade_drops_only_dependent_foreign_keys() {
    let initial = "CREATE TABLE p (id int CONSTRAINT p_pk PRIMARY KEY, code text CONSTRAINT p_uq UNIQUE);
CREATE TABLE c (pid int, pcode text,
  CONSTRAINT fk_id FOREIGN KEY (pid) REFERENCES p(id),
  CONSTRAINT fk_code FOREIGN KEY (pcode) REFERENCES p(code));";
    for (drop, removed, kept) in [("p_pk", "fk_id", "fk_code"), ("p_uq", "fk_code", "fk_id")] {
        let (extraction, diagnostics) = extract(
            &[("schema.sql", format!("{initial}\nALTER TABLE p DROP CONSTRAINT {drop} CASCADE;"))],
            json!({"dialect": "postgresql"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert!(constraint(&extraction, "c", removed).is_none(), "{drop}: {removed}");
        assert!(constraint(&extraction, "c", kept).is_some(), "{drop}: {kept}");
    }
}

#[test]
fn postgres_drop_constraint_cascade_handles_implicit_and_reordered_references() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p(a int, b int, CONSTRAINT p_pk PRIMARY KEY (a, b));
CREATE TABLE c (a int, b int,
    CONSTRAINT implicit FOREIGN KEY (a, b) REFERENCES p,
    CONSTRAINT reordered FOREIGN KEY (b, a) REFERENCES p(b, a));
CREATE TABLE other(a int, b int, CONSTRAINT other_pk PRIMARY KEY (a, b));
ALTER TABLE c ADD CONSTRAINT unrelated FOREIGN KEY (a, b) REFERENCES other(a, b);
CREATE UNIQUE INDEX partial ON p(a, b) WHERE a > 0;
ALTER TABLE p DROP CONSTRAINT p_pk CASCADE;",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    assert!(constraint(&extraction, "c", "implicit").is_none());
    assert!(constraint(&extraction, "c", "reordered").is_none());
    assert!(constraint(&extraction, "c", "unrelated").is_some());
    assert!(constraint(&extraction, "p", "partial").is_some());
}

#[test]
fn postgres_drop_constraint_cascade_preserves_same_name_standalone_index() {
    for actual_foreign_key in [false, true] {
        let mut schema =
            String::from("CREATE TABLE parent(id int PRIMARY KEY);\nCREATE TABLE p(id int);\nCREATE UNIQUE INDEX ix ON p(id);");
        if actual_foreign_key {
            schema.push_str("\nALTER TABLE p ADD CONSTRAINT ix FOREIGN KEY (id) REFERENCES parent(id);");
        }
        schema.push_str("\nCREATE TABLE c(id int REFERENCES p(id));\nALTER TABLE p DROP CONSTRAINT IF EXISTS ix CASCADE;");
        let (extraction, diagnostics) = extract(&[("schema.sql", schema)], json!({"dialect": "postgresql"}));
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert_eq!(
            constraint(&extraction, "p", "ix").unwrap()["data"]["type"],
            "unique",
            "{actual_foreign_key}"
        );
        assert!(
            entities(&extraction)
                .values()
                .any(|e| e["data"]["table"] == "table:c" && e["data"]["type"] == "foreign-key")
        );
        assert!(
            !entities(&extraction)
                .values()
                .any(|e| e["data"]["table"] == "table:p" && e["data"]["type"] == "foreign-key")
        );
    }
}

#[test]
fn postgres_cascade_ignores_indexes_added_after_foreign_key_declaration() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p(id int PRIMARY KEY);
CREATE TABLE c(id int, CONSTRAINT fk FOREIGN KEY (id) REFERENCES p(id));
CREATE UNIQUE INDEX extra ON p(id);
ALTER TABLE p DROP CONSTRAINT p_pkey CASCADE;",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(constraint(&extraction, "c", "fk").is_none(), "{diagnostics}");
    assert!(constraint(&extraction, "p", "extra").is_some());
    assert!(diagnostics.is_empty(), "{diagnostics}");
}

#[test]
fn postgres_drop_index_keeps_same_name_foreign_key() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p(id int PRIMARY KEY);
CREATE TABLE c(id int, CONSTRAINT ix FOREIGN KEY (id) REFERENCES p(id));
CREATE UNIQUE INDEX ix ON c(id);
DROP INDEX ix;
DROP INDEX p_pkey;",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert_eq!(constraint(&extraction, "c", "ix").unwrap()["data"]["type"], "foreign-key");
    assert!(
        entities(&extraction)
            .values()
            .any(|e| e["data"]["table"] == "table:p" && e["data"]["type"] == "primary-key")
    );
    assert!(diagnostics.contains("backs a constraint"), "{diagnostics}");
}

#[test]
fn postgres_cascade_keeps_declaration_binding_across_files_and_key_renames() {
    let (extraction, diagnostics) = extract(
        &[
            (
                "migrations/001_init.sql",
                "CREATE TABLE p (id int CONSTRAINT original PRIMARY KEY);
CREATE TABLE c(id int CONSTRAINT fk REFERENCES p(id));",
            ),
            (
                "migrations/002_update.sql",
                "CREATE UNIQUE INDEX extra ON p(id);
ALTER TABLE p RENAME CONSTRAINT original TO renamed;
ALTER TABLE p DROP CONSTRAINT renamed CASCADE;",
            ),
        ],
        json!({"dialect": "postgresql"}),
    );
    assert!(
        !entities(&extraction)
            .values()
            .any(|e| e["data"]["table"] == "table:c" && e["data"]["type"] == "foreign-key")
    );
    assert!(constraint(&extraction, "p", "extra").is_some());
    assert!(diagnostics.is_empty(), "{diagnostics}");
}

#[test]
fn postgres_drop_constraint_cascade_removes_fk_bound_before_a_second_index_can_help() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p (id int PRIMARY KEY);
CREATE UNIQUE INDEX other ON p(id);
CREATE TABLE c (id int, CONSTRAINT fk FOREIGN KEY (id) REFERENCES p(id));
ALTER TABLE p DROP CONSTRAINT p_pkey CASCADE;",
        )],
        json!({"dialect": "postgresql"}),
    );
    // The former ambiguity expectation kept fk incorrectly: pg_constraint.conindid names p_pkey.
    assert!(diagnostics.is_empty(), "{diagnostics}");
    assert!(constraint(&extraction, "c", "fk").is_none());
    assert!(constraint(&extraction, "p", "other").is_some());
}

#[test]
fn a_constraint_rename_is_its_tables_own_and_an_index_rename_the_index_s() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/renames")
        .canonicalize()
        .unwrap();
    let definition = json!({"id": "schema", "extractor": "sql-schema", "inputs": {}});
    let cx = testing::context(&root, definition).with_files(repository_files(&root).unwrap());
    let extraction = testing::extract(&cx, collect).unwrap();
    // invoices' key alone is renamed; receipts' keeps the name the two shared.
    assert!(constraint(&extraction, "invoices", "invoices_owner_fk").is_some());
    assert!(constraint(&extraction, "invoices", "owner_fk").is_none());
    assert!(constraint(&extraction, "receipts", "owner_fk").is_some());
    // The index of the same name is renamed by ALTER INDEX, and no foreign key with it.
    assert!(constraint(&extraction, "owners", "owners_id_idx").is_some());
    assert!(constraint(&extraction, "owners", "owner_fk").is_none());
    assert_eq!(extraction["metadata"]["skippedCount"], 0);
}

#[test]
fn reads_names_as_each_database_does() {
    // PostgreSQL folds unquoted names to lower case, Oracle to upper case; SQL Server matches them in any case.
    let (postgres, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE Accounts (Id int PRIMARY KEY, \"Mixed\" text);\nALTER TABLE accounts ADD COLUMN owner text;\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert_eq!(columns(&postgres, "accounts"), ["id", "Mixed", "owner"]);
    let (oracle, _) = extract(
        &[("schema.sql", "CREATE TABLE accounts (id NUMBER PRIMARY KEY);\n")],
        json!({"dialect": "oracle"}),
    );
    assert_eq!(columns(&oracle, "ACCOUNTS"), ["ID"]);
    let (tsql, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE [dbo].[Accounts] ([Id] INT NOT NULL)\nGO\nALTER TABLE dbo.accounts ADD [Email] NVARCHAR(50) NULL\nGO\n",
        )],
        json!({}),
    );
    assert_eq!(tsql["metadata"]["dialect"]["name"], "sqlserver");
    assert_eq!(columns(&tsql, "Accounts"), ["Id", "Email"]);
}

#[test]
fn replay_follows_each_change_to_keys_defaults_and_types() {
    let (extraction, _) = extract(
        &[(
            "migrations/001.sql",
            "CREATE TYPE audit.status AS ENUM ('open');
CREATE TABLE audit.events (id int CONSTRAINT events_pk PRIMARY KEY, status audit.status, n int DEFAULT 7, m int DEFAULT nextval('s'));
ALTER TABLE audit.events ALTER COLUMN n SET DEFAULT nextval('ids'), ALTER COLUMN m DROP DEFAULT;
ALTER TYPE audit.status RENAME TO state;
ALTER TABLE audit.events RENAME TO log;
ALTER TABLE audit.log ADD COLUMN email text;
CREATE INDEX log_email_idx ON audit.log (lower(email));
ALTER TABLE audit.log ADD CONSTRAINT email_check CHECK (email <> '');
ALTER TABLE audit.log DROP COLUMN email;
CREATE TABLE parents (code text PRIMARY KEY);
CREATE TABLE children (parent text REFERENCES parents);
ALTER TABLE parents DROP COLUMN code CASCADE;
ALTER TABLE audit.log DROP CONSTRAINT events_pk;",
        )],
        json!({"dialect": "postgresql"}),
    );
    let tables = entities(&extraction);
    let log = "column:table%3Aaudit.log";
    // A default replaces a sequence, and dropping a sequence's default drops it.
    assert_eq!(
        (
            &tables[&format!("{log}/n")]["data"]["autoIncrement"],
            &tables[&format!("{log}/n")]["data"]["default"]
        ),
        (&json!(true), &Value::Null)
    );
    assert_eq!(tables[&format!("{log}/m")]["data"]["autoIncrement"], false);
    // The renamed type stays in its schema, and its column with it.
    assert!(tables.contains_key("enum:audit.state"));
    assert!(
        extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["kind"] == "enum-type" && r["to"] == "enum:audit.state")
    );
    // An expression index and a check on a dropped column go with it; a key that named no columns does too.
    let kinds: Vec<&Value> = tables
        .values()
        .filter(|e| e["kind"] == "constraint")
        .map(|e| &e["data"]["databaseName"])
        .collect();
    assert!(
        !kinds.contains(&&json!("log_email_idx")) && !kinds.contains(&&json!("email_check")),
        "{kinds:?}"
    );
    assert!(!tables.values().any(|e| e["data"]["type"] == "foreign-key"));
    // The named inline key is dropped by its name.
    assert!(
        !tables
            .values()
            .any(|e| e["data"]["type"] == "primary-key" && e["data"]["table"] == "table:audit.log")
    );
    assert_eq!(extraction["metadata"]["notes"], json!([]));
}

#[test]
fn reads_sqlite_and_mysql_keys_as_their_databases_do() {
    let (sqlite, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE a (code TEXT PRIMARY KEY) STRICT;\nCREATE TABLE b (id INTEGER PRIMARY KEY);\nCREATE TABLE c (code TEXT PRIMARY KEY) WITHOUT ROWID;\n",
        )],
        json!({"dialect": "sqlite"}),
    );
    let tables = entities(&sqlite);
    let nullable = |id: &str| tables[id]["data"]["nullable"].clone();
    assert_eq!(nullable("column:table%3Aa/code"), true);
    assert_eq!(nullable("column:table%3Ab/id"), false);
    assert_eq!(nullable("column:table%3Ac/code"), false);
    let (mysql, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (id INT PRIMARY KEY, kind ENUM('Draft','Sent'));\nALTER TABLE t MODIFY id BIGINT;\n",
        )],
        json!({"dialect": "mysql"}),
    );
    let tables = entities(&mysql);
    assert_eq!(tables["column:table%3At/id"]["data"]["nullable"], false);
    assert_eq!(tables["column:table%3At/kind"]["data"]["type"], "enum('Draft', 'Sent')");
}

#[test]
fn sqlite_column_edits_do_not_freeze_implicit_references_before_a_rebuild() {
    for edit in ["", "ALTER TABLE p DROP COLUMN x;", "ALTER TABLE p RENAME COLUMN x TO y;"] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!(
                    "CREATE TABLE p(old_id INT PRIMARY KEY, x TEXT);
CREATE TABLE c(pid INT REFERENCES p, fixed INT REFERENCES p(old_id));
{edit}
CREATE TABLE p_new(new_id INT PRIMARY KEY, old_id INT UNIQUE);
DROP TABLE p;
ALTER TABLE p_new RENAME TO p;"
                ),
            )],
            json!({"dialect":"sqlite"}),
        );
        assert!(diagnostics.is_empty(), "{edit}: {diagnostics}");
        let all = entities(&extraction);
        for (column, expected) in [("pid", "new_id"), ("fixed", "old_id")] {
            let key = all
                .values()
                .find(|e| e["data"]["type"] == "foreign-key" && e["data"]["columns"] == json!([column]))
                .unwrap();
            assert_eq!(key["data"]["references"], json!([expected]), "{edit}: {column}");
        }
        assert!(dangling(&extraction).is_empty());
    }
}

#[test]
fn sqlite_implicit_references_follow_the_replacement_primary_key() {
    for ddl in [
        "DROP TABLE p; CREATE TABLE p(b INTEGER PRIMARY KEY);",
        "CREATE TABLE tmp(b INTEGER PRIMARY KEY); DROP TABLE p; ALTER TABLE tmp RENAME TO p;",
    ] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!("CREATE TABLE p(a INTEGER PRIMARY KEY); CREATE TABLE c(x INTEGER REFERENCES p); {ddl}"),
            )],
            json!({"dialect": "sqlite"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        let all = entities(&extraction);
        let fk = all.values().find(|e| e["data"]["type"] == "foreign-key").unwrap();
        assert_eq!(fk["data"]["references"], json!(["b"]));
        assert_eq!(fk["data"]["target"], "table:p");
        assert!(dangling(&extraction).is_empty());
    }
}

#[test]
fn sqlite_missing_parent_does_not_prevent_renaming_or_dropping_the_child() {
    for (ddl, count) in [("ALTER TABLE c RENAME TO c2;", 1), ("DROP TABLE c;", 0)] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                format!("CREATE TABLE p(id int PRIMARY KEY); CREATE TABLE c(x int REFERENCES p(id)); DROP TABLE p; {ddl}"),
            )],
            json!({"dialect": "sqlite"}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        let all = entities(&extraction);
        let keys: Vec<_> = all.values().filter(|e| e["data"]["type"] == "foreign-key").collect();
        assert_eq!(keys.len(), count);
        if let Some(fk) = keys.first() {
            assert_eq!(fk["data"]["table"], "table:c2");
            assert_eq!(fk["data"].get("target"), Some(&Value::Null));
            assert_eq!(fk["data"]["references"], json!(["id"]));
        }
        assert!(dangling(&extraction).is_empty());
    }
}

#[test]
fn postgres_dropping_a_parent_with_cascade_still_removes_incoming_keys() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p(id int PRIMARY KEY); CREATE TABLE c(x int REFERENCES p(id)); DROP TABLE p CASCADE;",
        )],
        json!({"dialect":"postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let all = entities(&extraction);
    assert!(all.contains_key("table:c"));
    assert!(!all.values().any(|e| e["data"]["type"] == "foreign-key"));
}

#[test]
fn sqlite_duplicate_table_replay_keeps_the_child_declaration_with_a_diagnostic() {
    // SQLite rejects duplicate CREATE TABLE. The extractor reports it and replays the replacement.
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(x INTEGER REFERENCES p(id)); CREATE TABLE p(code TEXT);",
        )],
        json!({"dialect":"sqlite"}),
    );
    assert!(diagnostics.contains("replaces"), "{diagnostics}");
    assert!(
        entities(&extraction)
            .values()
            .any(|e| e["data"]["type"] == "foreign-key" && e["data"]["references"] == json!(["id"]))
    );
    assert!(dangling(&extraction).is_empty());
}

#[test]
fn sqlite_child_foreign_key_survives_replacing_its_parent() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "PRAGMA foreign_keys = OFF;
CREATE TABLE parents (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE children (parent_id INTEGER REFERENCES parents(id));
CREATE TABLE parents_new (id INTEGER PRIMARY KEY, name TEXT NOT NULL, code TEXT);
DROP TABLE parents;
ALTER TABLE parents_new RENAME TO parents;
PRAGMA foreign_keys = ON;",
        )],
        json!({"dialect": "sqlite"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let tables = entities(&extraction);
    assert!(tables.contains_key("column:table%3Aparents/code"));
    let key = tables
        .values()
        .find(|e| e["data"]["type"] == "foreign-key")
        .expect("child declaration survives");
    assert_eq!(key["data"]["columns"], json!(["parent_id"]));
    assert_eq!(key["data"]["target"], "table:parents");
    assert_eq!(key["data"]["references"], json!(["id"]));
    assert_eq!(dangling(&extraction), Vec::<String>::new());
}

#[test]
fn sqlite_drop_table_removes_only_foreign_keys_declared_by_the_dropped_table() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE parent (id INTEGER PRIMARY KEY, self_id INTEGER REFERENCES parent(id));
CREATE TABLE child (parent_id INTEGER CONSTRAINT child_fk REFERENCES parent(id));
DROP TABLE parent;",
        )],
        json!({"dialect": "sqlite"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let tables = entities(&extraction);
    assert_eq!(tables.values().filter(|e| e["data"]["type"] == "foreign-key").count(), 1);
    // Locate by the declaring table instead of depending on inline-name handling.
    let key = tables.values().find(|e| e["data"]["type"] == "foreign-key").unwrap();
    assert_eq!(key["data"]["table"], "table:child");
    assert_eq!(dangling(&extraction), Vec::<String>::new());
}

#[test]
fn keeps_two_keys_from_the_same_columns_to_one_table() {
    let (extraction, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE a (id int PRIMARY KEY, code text UNIQUE);\nCREATE TABLE b (x int, FOREIGN KEY (x) REFERENCES a (id), FOREIGN KEY (x) REFERENCES a (code));\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    let keys = entities(&extraction)
        .values()
        .filter(|e| e["data"]["type"] == "foreign-key")
        .count();
    assert_eq!(keys, 2);
}

#[test]
fn reads_the_table_lists_sql_server_accepts_without_a_comma_or_with_one_too_many() {
    let files = [
        // No comma between the last column and a table constraint.
        (
            "Sql/dbo/Tables/T3.sql",
            "CREATE TABLE [dbo].[T3] (\n    [Id] INT NOT NULL\n    CONSTRAINT [PK_T3] PRIMARY KEY CLUSTERED ([Id] ASC)\n);\n",
        ),
        // A comma after the last table constraint.
        (
            "Sql/dbo/Tables/T4.sql",
            "CREATE TABLE [dbo].[T4] (\n    [Id] INT NOT NULL,\n    [T3Id] INT NOT NULL,\n    CONSTRAINT [PK_T4] PRIMARY KEY CLUSTERED ([Id] ASC),\n    CONSTRAINT [FK_T4_T3] FOREIGN KEY ([T3Id]) REFERENCES [dbo].[T3] ([Id]) ON DELETE CASCADE,\n);\n",
        ),
        (
            "Sql/dbo/Tables/T5.sql",
            "CREATE TABLE [dbo].[T5] (\n    [Id] INT NOT NULL,\n    [Flag] BIT NOT NULL CONSTRAINT [DF_T5_Flag] DEFAULT (0),\n    CONSTRAINT [PK_T5] PRIMARY KEY CLUSTERED ([Id] ASC)\n);\n",
        ),
        ("Sql/Sql.sqlproj", "<Project />\n"),
    ];
    let (extraction, _) = extract(&files, json!({}));
    assert_eq!(extraction["metadata"]["skippedCount"], 0, "{}", extraction["metadata"]["skipped"]);
    for (table, key) in [("T3", "PK_T3"), ("T4", "PK_T4"), ("T5", "PK_T5")] {
        assert_eq!(columns(&extraction, table)[0], "Id", "{table}");
        let primary = constraint(&extraction, table, key).unwrap_or_else(|| panic!("{table} has no {key}"));
        assert_eq!(primary["data"]["columns"], json!(["Id"]), "{table}");
    }
    assert_eq!(columns(&extraction, "T3"), ["Id"]);
    assert!(constraint(&extraction, "T4", "FK_T4_T3").is_some());
    // Only SQL Server accepts them: PostgreSQL, MySQL, SQLite and Oracle don't.
    for dialect in ["postgresql", "mysql", "sqlite", "oracle"] {
        let (other, _) = extract(
            &[(
                "schema.sql",
                "CREATE TABLE t (id INT,);\nCREATE TABLE u (id INT NOT NULL PRIMARY KEY (id));\n",
            )],
            json!({"dialect": dialect}),
        );
        assert_eq!(other["metadata"]["skippedCount"], 2, "{dialect}: {}", other["metadata"]["skipped"]);
    }
}

#[test]
fn a_byte_order_mark_that_starts_a_line_is_passed_over() {
    // Files concatenated into one leave each one's byte order mark before its first statement.
    for (dialect, sql) in [
        (
            "sqlserver",
            "CREATE TABLE [dbo].[A] ([Id] INT NOT NULL)\nGO\n\u{feff}CREATE TABLE [dbo].[B] ([Id] INT NOT NULL, [Note] NVARCHAR(20) DEFAULT N'x')\nGO\n",
        ),
        (
            "mysql",
            "CREATE TABLE A (Id INT NOT NULL);\n\u{feff}CREATE TABLE B (Id INT NOT NULL, Note VARCHAR(20) DEFAULT 'x');\n",
        ),
    ] {
        let (extraction, _) = extract(&[("schema.sql", sql)], json!({"dialect": dialect}));
        assert_eq!(
            extraction["metadata"]["skippedCount"], 0,
            "{dialect}: {}",
            extraction["metadata"]["skipped"]
        );
        assert_eq!(columns(&extraction, "B"), ["Id", "Note"], "{dialect}");
        let note = &entities(&extraction)["column:table%3AB/Note"];
        assert_eq!(
            note["evidence"][0]["location"]["line"],
            3 - u64::from(dialect == "mysql"),
            "{dialect}"
        );
    }
    // One inside a string or a quoted name is its text.
    let (extraction, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE \"\n\u{feff}t\" (id int);\nCOMMENT ON TABLE \"\n\u{feff}t\" IS 'first\n\u{feff}second';\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    let tables = entities(&extraction);
    let table = &tables["table:%0A%EF%BB%BFt"];
    assert_eq!(table["data"]["comment"], "first\n\u{feff}second");
}

#[test]
fn splits_batches_at_their_separators() {
    // A MySQL procedure's body is one statement, whatever it holds.
    let (mysql, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (id int);\nDELIMITER //\nCREATE PROCEDURE p() BEGIN\n  SET @ready = 1;\n  CREATE TABLE runtime_only (id int);\nEND //\nDELIMITER ;\nCREATE TABLE u (id int);\n",
        )],
        json!({"dialect": "mysql"}),
    );
    let tables = entities(&mysql);
    assert!(
        tables.contains_key("table:u") && !tables.contains_key("table:runtime_only"),
        "{:?}",
        tables.keys()
    );
    assert_eq!(mysql["metadata"]["skipped"][0]["kind"], "CREATE PROCEDURE");
    // An Oracle package is one statement, to its `/`.
    let (oracle, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (id NUMBER);\nCREATE OR REPLACE PACKAGE BODY p AS\n  PROCEDURE q IS BEGIN EXECUTE IMMEDIATE 'CREATE TABLE x (id NUMBER)'; NULL; END;\nEND p;\n/\nCREATE TABLE u (id NUMBER);\n",
        )],
        json!({"dialect": "oracle"}),
    );
    assert!(entities(&oracle).contains_key("table:U"));
    assert_eq!(oracle["metadata"]["skippedCount"], 1);
    // A long statement not read is listed by the start of its text only.
    let long = format!(
        "CREATE FUNCTION f() RETURNS int AS $$ SELECT {} $$ LANGUAGE sql; CREATE TABLE z (id int);\n",
        "1 + ".repeat(200)
    );
    let (postgres, _) = extract(&[("schema.sql", &long)], json!({"dialect": "postgresql"}));
    let text = postgres["metadata"]["skipped"][0]["text"].as_str().unwrap();
    assert!(text.chars().count() <= 161 && text.ends_with('…'), "{text}");
}

#[test]
fn reads_dbup_scripts_and_globs_with_question_marks() {
    let (dbup, _) = extract(
        &[
            (
                "db/migrations/Script0002 - Orders.sql",
                "CREATE TABLE Orders (Id INT IDENTITY(1,1) PRIMARY KEY, CustomerId INT REFERENCES Customers (Id))\nGO\n",
            ),
            (
                "db/migrations/Script0001 - Customers.sql",
                "CREATE TABLE Customers (Id INT IDENTITY(1,1) PRIMARY KEY)\nGO\n",
            ),
        ],
        json!({}),
    );
    assert_eq!(dbup["metadata"]["layout"], "dbup");
    assert_eq!(
        dbup["metadata"]["migrations"][0]["source"],
        "db/migrations/Script0001 - Customers.sql"
    );
    let (glob, _) = extract(
        &[("db/schema-1.sql", "CREATE TABLE a (id int);\n")],
        json!({"schema": "db/schema-?.sql"}),
    );
    assert_eq!(glob["presence"], "present");
}

#[test]
fn reads_only_the_up_sections_of_migrations_sqlc_names_one_by_one() {
    let (extraction, _) = extract(
        &[
            (
                "sqlc.yaml",
                "version: \"2\"\nsql:\n  - engine: postgresql\n    schema: [\"db/00001_authors.sql\", \"db/00002_books.sql\"]\n",
            ),
            (
                "db/00001_authors.sql",
                "-- +goose Up\nCREATE TABLE authors (id int PRIMARY KEY);\n-- +goose Down\nDROP TABLE authors;\n",
            ),
            (
                "db/00002_books.sql",
                "-- +goose Up\nCREATE TABLE books (id int, author_id int REFERENCES authors);\n-- +goose Down\nDROP TABLE books;\n",
            ),
        ],
        json!({}),
    );
    let tables = entities(&extraction);
    assert!(
        tables.contains_key("table:authors") && tables.contains_key("table:books"),
        "{:?}",
        tables.keys()
    );
    assert_eq!(extraction["metadata"]["layout"], "goose");
}

#[test]
fn what_sqlc_names_runs_in_its_order_apart_only_from_reylo_directories_with_locks_of_their_own() {
    // Files of the same name run in the order sqlc names them.
    let (files, _) = extract(
        &[
            (
                "sqlc.yaml",
                "version: \"2\"\nsql:\n  - engine: postgresql\n    schema: [\"z/schema.sql\", \"a/schema.sql\"]\n",
            ),
            ("z/schema.sql", "CREATE TABLE users (id int PRIMARY KEY);\n"),
            ("a/schema.sql", "ALTER TABLE users ADD COLUMN email text;\n"),
        ],
        json!({}),
    );
    assert_eq!(columns(&files, "users"), ["id", "email"]);
    assert_eq!(files["metadata"]["notes"], json!([]));
    // A lock beside migrations that aren't Reylo's leaves them with the rest sqlc names, in their layout's order.
    let (flyway, _) = extract(
        &[
            (
                "sqlc.yaml",
                "version: \"2\"\nsql:\n  - engine: postgresql\n    schema: [\"db/migrations\", \"common\"]\n",
            ),
            ("db/reylo.lock", "version: 1\nmigrations: []\n"),
            ("db/migrations/V2__email.sql", "ALTER TABLE users ADD COLUMN email text;\n"),
            ("common/V1__users.sql", "CREATE TABLE users (id int PRIMARY KEY);\n"),
        ],
        json!({}),
    );
    assert_eq!(flyway["metadata"]["layout"], "flyway");
    assert_eq!(columns(&flyway, "users"), ["id", "email"]);
    assert_eq!(flyway["metadata"]["notes"], json!([]));
    // Atlas's sum names its directory's layout before a lock beside it does, as detection has it.
    let (atlas, _) = extract(
        &[
            (
                "sqlc.yaml",
                "version: \"2\"\nsql:\n  - engine: postgresql\n    schema: [\"db/migrations\", \"common\"]\n",
            ),
            ("db/reylo.lock", "version: 1\nmigrations: []\n"),
            ("db/migrations/atlas.sum", "h1:abc=\n"),
            (
                "db/migrations/20240102000000_email.sql",
                "ALTER TABLE users ADD COLUMN email text;\n",
            ),
            ("common/20240101000000_users.sql", "CREATE TABLE users (id int PRIMARY KEY);\n"),
        ],
        json!({}),
    );
    assert_eq!(atlas["metadata"]["layout"], "atlas");
    assert_eq!(columns(&atlas, "users"), ["id", "email"]);
    // What sqlc names before and after a Reylo directory runs before and after it.
    let (around, _) = extract(
        &[
            (
                "sqlc.yaml",
                "version: \"2\"\nsql:\n  - engine: postgresql\n    schema: [\"common/000_base.sql\", \"reylo/migrations\", \"common/99999999999999_email.sql\"]\n",
            ),
            ("common/000_base.sql", "CREATE TABLE base (id int PRIMARY KEY);\n"),
            (
                "reylo/reylo.lock",
                "version: 1\nmigrations:\n  - name: init.sql\n    checksum: 8f2a61c0\n",
            ),
            ("reylo/migrations/init.sql", "CREATE TABLE users (id int PRIMARY KEY);\n"),
            ("common/99999999999999_email.sql", "ALTER TABLE users ADD COLUMN email text;\n"),
        ],
        json!({}),
    );
    assert_eq!(columns(&around, "users"), ["id", "email"]);
    assert!(entities(&around).contains_key("table:base"));
    assert_eq!(around["metadata"]["notes"], json!([]));
}

#[test]
fn a_tsql_alter_table_continues_on_its_next_lines() {
    let (extraction, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE dbo.X (Id INT NOT NULL CONSTRAINT PK_X PRIMARY KEY, Note NVARCHAR(50) NULL, Legacy INT NULL, Flag BIT NOT NULL CONSTRAINT DF_X_Flag DEFAULT 0)
GO
ALTER TABLE dbo.X
    ALTER COLUMN Note NVARCHAR(200) NOT NULL
ALTER TABLE dbo.X
    DROP COLUMN Legacy
ALTER TABLE dbo.X
    DROP CONSTRAINT DF_X_Flag
GO
",
        )],
        json!({"dialect": "sqlserver"}),
    );
    let tables = entities(&extraction);
    let note = &tables["column:table%3AX/Note"]["data"];
    assert_eq!((&note["type"], &note["nullable"]), (&json!("nvarchar(200)"), &json!(false)));
    assert!(!tables.contains_key("column:table%3AX/Legacy"), "{:?}", tables.keys());
    assert_eq!(tables["column:table%3AX/Flag"]["data"]["hasDefault"], false);
    assert_eq!(extraction["metadata"]["skippedCount"], 0, "{}", extraction["metadata"]["skipped"]);
}

#[test]
fn sqlc_schema_paths_resolve_from_the_configuration_s_directory() {
    let (extraction, _) = extract(
        &[
            (
                "services/api/sqlc.yaml",
                "version: \"2\"\nsql:\n  - engine: postgresql\n    schema: \"../../db/migrations\"\n",
            ),
            ("db/migrations/001_users.sql", "CREATE TABLE users (id bigint PRIMARY KEY);\n"),
        ],
        json!({}),
    );
    assert_eq!(extraction["presence"], "present");
    assert!(entities(&extraction).contains_key("table:users"));
    let root = tempfile::tempdir().unwrap();
    write(
        root.path(),
        "services/api/sqlc.yaml",
        "version: \"2\"\nsql:\n  - engine: postgresql\n    schema: \"../../../shared\"\n",
    );
    let definition = json!({"id": "schema", "extractor": "sql-schema", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let error = testing::extract(&cx, collect).unwrap_err().to_string();
    assert!(error.contains("outside the project"), "{error}");
}

#[test]
fn an_ssdt_project_s_files_apply_whatever_their_order() {
    let (extraction, _) = extract(
        &[
            ("Shop/Shop.sqlproj", "<Project />\n"),
            (
                "Shop/dbo/Tables/Customers.sql",
                "CREATE TABLE [dbo].[Customers] ([Id] INT NOT NULL PRIMARY KEY)\n",
            ),
            (
                "Shop/dbo/Tables/FK_Orders_Customers.sql",
                "ALTER TABLE [dbo].[Orders] ADD CONSTRAINT [FK_Orders_Customers] FOREIGN KEY ([CustomerId]) REFERENCES [dbo].[Customers] ([Id])\n",
            ),
            (
                "Shop/dbo/Tables/IX_Orders_CustomerId.sql",
                "CREATE INDEX [IX_Orders_CustomerId] ON [dbo].[Orders] ([CustomerId])\n",
            ),
            (
                "Shop/dbo/Tables/Orders.Description.sql",
                "EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Each order', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'Orders'\n",
            ),
            (
                "Shop/dbo/Tables/Orders.sql",
                "CREATE TABLE [dbo].[Orders] ([Id] INT NOT NULL PRIMARY KEY, [CustomerId] INT NOT NULL)\n",
            ),
        ],
        json!({}),
    );
    let tables = entities(&extraction);
    assert!(
        tables.values().any(|e| e["data"]["databaseName"] == "FK_Orders_Customers"),
        "{:?}",
        tables.keys()
    );
    assert!(tables.values().any(|e| e["data"]["databaseName"] == "IX_Orders_CustomerId"));
    assert_eq!(tables["table:Orders"]["data"]["comment"], "Each order");
    assert_eq!(extraction["metadata"]["skippedCount"], 0, "{}", extraction["metadata"]["skipped"]);
}

#[test]
fn files_with_a_byte_order_mark_read_as_their_text() {
    let user = "\u{feff}CREATE TABLE [dbo].[User] (
    [Id]    UNIQUEIDENTIFIER NOT NULL,
    [Email] NVARCHAR (256)   NOT NULL,
    CONSTRAINT [PK_User] PRIMARY KEY CLUSTERED ([Id] ASC)
);


GO
CREATE UNIQUE NONCLUSTERED INDEX [IX_User_Email]
    ON [dbo].[User]([Email] ASC);

";
    // SQL Server Management Studio saves scripts as UTF-16 with a byte order mark.
    let utf16 =
        |text: &str, bytes: fn(u16) -> [u8; 2]| -> Vec<u8> { std::iter::once(0xfeff).chain(text.encode_utf16()).flat_map(bytes).collect() };
    let send = "CREATE TABLE [dbo].[Send] ([Id] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, [UserId] UNIQUEIDENTIFIER NULL REFERENCES [dbo].[User] ([Id]))\nGO\n";
    let device = "CREATE TABLE [dbo].[Device] ([Id] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY)\nGO\n";
    let (extraction, diagnostics) = extract(
        &[
            ("Sql/Sql.sqlproj", "<Project />\n".as_bytes().to_vec()),
            ("Sql/dbo/Tables/User.sql", user.as_bytes().to_vec()),
            ("Sql/dbo/Tables/Send.sql", utf16(send, u16::to_le_bytes)),
            ("Sql/dbo/Tables/Device.sql", utf16(device, u16::to_be_bytes)),
        ],
        json!({}),
    );
    let tables = entities(&extraction);
    assert!(tables.contains_key("table:User"), "{:?}\n{diagnostics}", tables.keys());
    assert_eq!(columns(&extraction, "User"), ["Id", "Email"]);
    assert!(tables.values().any(|e| e["data"]["databaseName"] == "IX_User_Email"));
    assert!(
        tables.contains_key("table:Send") && tables.contains_key("table:Device"),
        "{:?}",
        tables.keys()
    );
    assert!(related(
        &extraction,
        "foreign-key",
        "column:table%3ASend/UserId",
        "column:table%3AUser/Id"
    ));
    assert_eq!(extraction["metadata"]["skippedCount"], 0, "{}", extraction["metadata"]["skipped"]);
}

/// The relationships whose end isn't an entity of the extraction.
fn dangling(extraction: &Value) -> Vec<String> {
    let ids = entities(extraction);
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| !ids.contains_key(r["from"].as_str().unwrap()) || !ids.contains_key(r["to"].as_str().unwrap()))
        .map(|r| format!("{} {} -> {}", r["kind"], r["from"], r["to"]))
        .collect()
}

/// Whether the extraction has a relationship of `kind` from `from` to `to`.
fn related(extraction: &Value, kind: &str, from: &str, to: &str) -> bool {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["kind"] == kind && r["from"] == from && r["to"] == to)
}

#[test]
fn references_name_tables_and_columns_as_they_were_declared() {
    // #1480: SQL Server and SQLite match names in any case, and bind these to Users(Id) and Accounts.email.
    let sql = "CREATE TABLE Users (Id int PRIMARY KEY);
CREATE TABLE Orders (Id int PRIMARY KEY, UserId int, CONSTRAINT fk_u FOREIGN KEY (userid) REFERENCES users(id));
CREATE TABLE Accounts (id int PRIMARY KEY, email varchar(100), CONSTRAINT uq_e UNIQUE (EMAIL));
CREATE INDEX ix_e ON Accounts (Email);
";
    for dialect in ["sqlserver", "sqlite"] {
        let (extraction, _) = extract(&[("schema.sql", sql)], json!({"dialect": dialect}));
        let key = constraint(&extraction, "Orders", "fk_u").unwrap();
        assert_eq!(key["data"]["target"], "table:Users", "{dialect}");
        assert_eq!(
            (&key["data"]["columns"], &key["data"]["references"]),
            (&json!(["UserId"]), &json!(["Id"])),
            "{dialect}"
        );
        let id = key["id"].as_str().unwrap();
        assert!(related(&extraction, "references", id, "table:Users"), "{dialect}");
        assert!(
            related(
                &extraction,
                "foreign-key",
                "column:table%3AOrders/UserId",
                "column:table%3AUsers/Id"
            ),
            "{dialect}"
        );
        for name in ["uq_e", "ix_e"] {
            let item = constraint(&extraction, "Accounts", name).unwrap();
            assert_eq!(item["data"]["columns"], json!(["email"]), "{dialect} {name}");
            let id = item["id"].as_str().unwrap();
            assert!(
                related(&extraction, "constrains", id, "column:table%3AAccounts/email"),
                "{dialect} {name}"
            );
        }
        assert_eq!(dangling(&extraction), Vec::<String>::new(), "{dialect}");
    }
    // PostgreSQL's quoted "Users" and unquoted users are two tables, each its own key's target.
    let (postgres, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE \"Users\" (id int PRIMARY KEY);\nCREATE TABLE users (id int PRIMARY KEY);
CREATE TABLE a (u int, CONSTRAINT to_quoted FOREIGN KEY (u) REFERENCES \"Users\"(id), CONSTRAINT to_folded FOREIGN KEY (u) REFERENCES USERS(id));\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert_eq!(constraint(&postgres, "a", "to_quoted").unwrap()["data"]["target"], "table:Users");
    assert_eq!(constraint(&postgres, "a", "to_folded").unwrap()["data"]["target"], "table:users");
    assert_eq!(dangling(&postgres), Vec::<String>::new());
}

#[test]
fn named_inline_foreign_key_preserves_the_name_without_requiring_drop_support() {
    for dialect in ["sqlite", "oracle"] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                r#"CREATE TABLE p(id int PRIMARY KEY);
CREATE TABLE c(pid int CONSTRAINT "ChildRef" REFERENCES p(id));"#,
            )],
            json!({"dialect": dialect}),
        );
        assert!(diagnostics.is_empty(), "{dialect}: {diagnostics}");
        let all = entities(&extraction);
        let key = all.values().find(|e| e["data"]["type"] == "foreign-key").unwrap();
        assert_eq!(key["data"]["databaseName"], "ChildRef", "{dialect}");
    }
}

#[test]
fn named_inline_foreign_keys_can_be_dropped_like_table_constraints() {
    for dialect in ["postgresql", "sqlserver"] {
        for child in [
            "CREATE TABLE c(pid int CONSTRAINT c_fk REFERENCES p(id));",
            "CREATE TABLE c(pid int, CONSTRAINT c_fk FOREIGN KEY(pid) REFERENCES p(id));",
        ] {
            let initial = format!("CREATE TABLE p(id int PRIMARY KEY);\n{child}");
            let (before, diagnostics) = extract(&[("schema.sql", &initial)], json!({"dialect": dialect}));
            assert!(diagnostics.is_empty(), "{diagnostics}");
            assert_eq!(
                constraint(&before, "c", "c_fk").unwrap()["data"]["type"],
                "foreign-key",
                "{dialect}: {child}"
            );
            let (after, diagnostics) = extract(
                &[("schema.sql", format!("{initial}\nALTER TABLE c DROP CONSTRAINT c_fk;"))],
                json!({"dialect": dialect}),
            );
            assert!(
                !entities(&after).values().any(|e| e["data"]["type"] == "foreign-key"),
                "{dialect}: {child}"
            );
            assert!(diagnostics.is_empty(), "{diagnostics}");
        }
    }
}

#[test]
fn leaves_out_only_each_dialect_s_own_default_schema() {
    // #1468: dbo is an ordinary schema in PostgreSQL.
    let (postgres, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE public.users(id int);\nCREATE TABLE dbo.users(id int);\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    let tables = entities(&postgres);
    assert!(
        tables.contains_key("table:users") && tables.contains_key("table:dbo.users"),
        "{:?}",
        tables.keys()
    );
    assert_eq!(postgres["metadata"]["notes"], json!([]));
    // SQL Server's dbo in any case.
    let (tsql, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE [dbo].[Orders] (Id int);\nALTER TABLE [DBO].[Orders] ADD Total int;\n",
        )],
        json!({"dialect": "sqlserver"}),
    );
    assert_eq!(columns(&tsql, "Orders"), ["Id", "Total"]);
    assert_eq!(tsql["metadata"]["skippedCount"], 0);
    // SQLite's main, whichever statement names it.
    for sql in [
        "CREATE TABLE main.users (id INTEGER PRIMARY KEY);\nALTER TABLE main.users ADD COLUMN email TEXT;
CREATE INDEX ix_users_email ON users(email);\nCREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id));\n",
        "CREATE TABLE users (id INTEGER PRIMARY KEY);\nALTER TABLE main.users ADD COLUMN email TEXT;
CREATE INDEX main.ix_users_email ON users(email);\nCREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES main.users(id));\n",
    ] {
        let (sqlite, _) = extract(&[("schema.sql", sql)], json!({"dialect": "sqlite"}));
        assert_eq!(columns(&sqlite, "users"), ["id", "email"], "{sql}");
        let index = constraint(&sqlite, "users", "ix_users_email").unwrap();
        assert_eq!(index["data"]["columns"], json!(["email"]));
        let key = entities(&sqlite)
            .into_values()
            .find(|e| e["data"]["type"] == "foreign-key")
            .unwrap();
        assert_eq!(key["data"]["target"], "table:users", "{sql}");
        assert_eq!(sqlite["metadata"]["skippedCount"], 0, "{}", sqlite["metadata"]["skipped"]);
        assert_eq!(dangling(&sqlite), Vec::<String>::new());
    }
    // A quoted name with a dot in it is one name, not users in main, and its ID can't be users'.
    let (quoted, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE \"main.users\" (id INTEGER PRIMARY KEY);\nCREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);\n",
        )],
        json!({"dialect": "sqlite"}),
    );
    let tables = entities(&quoted);
    assert_eq!(tables["table:%22main.users%22"]["label"], "\"main.users\"");
    assert!(tables.contains_key("table:users"));
    assert_eq!(quoted["metadata"]["notes"], json!([]));
}

#[test]
fn a_tsql_default_for_a_column_names_the_column_whole() {
    // #1468: [dbo.x] is one column's name, not x in dbo.
    let (extraction, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE dbo.t ([dbo.x] int, [x] int);\nGO\nALTER TABLE dbo.t ADD CONSTRAINT df DEFAULT (7) FOR [dbo.x];\n",
        )],
        json!({"dialect": "sqlserver"}),
    );
    let tables = entities(&extraction);
    assert_eq!(tables["column:table%3At/dbo.x"]["data"]["default"], "(7)");
    assert_eq!(tables["column:table%3At/x"]["data"]["hasDefault"], false);
}

#[test]
fn an_index_s_name_is_its_table_s_schema_s() {
    // #1470: PostgreSQL creates an unqualified index in its table's schema.
    let (extraction, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE public.u(id int);\nCREATE TABLE audit.o(id int);\nCREATE INDEX ix ON public.u(id);\nCREATE INDEX ix ON audit.o(id);
COMMENT ON INDEX audit.ix IS 'audit''s';\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(constraint(&extraction, "u", "ix").is_some());
    let audit = constraint(&extraction, "audit.o", "ix").unwrap();
    assert_eq!(audit["data"]["comment"], "audit's");
    assert_eq!(extraction["metadata"]["notes"], json!([]));
}

#[test]
fn an_oracle_index_is_its_owner_s() {
    // Oracle's index is its owner's, whatever its table's: s1.ix and s2.ix are two, and ix a third.
    let (oracle, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (a NUMBER, b NUMBER);\nCREATE INDEX s1.ix ON t (a);\nCREATE INDEX s2.ix ON t (b);
CREATE INDEX ix ON t (a);\nDROP INDEX s2.ix;\nALTER INDEX s1.ix RENAME TO iy;
CREATE INDEX \"ix.part\" ON t (b);\nDROP INDEX \"ix.part\";\nALTER INDEX ix RENAME TO \"ix.whole\";
CREATE TABLE s1.u (a NUMBER, CONSTRAINT uq UNIQUE (a));\nALTER INDEX s1.uq RENAME TO ux;\n",
        )],
        json!({"dialect": "oracle"}),
    );
    let mut names: Vec<String> = entities(&oracle)
        .values()
        .filter(|e| e["data"]["type"] == "index")
        .map(|e| e["data"]["databaseName"].as_str().unwrap().to_owned())
        .collect();
    names.sort();
    // A quoted name with a dot in it is one name, unqualified, and a key declared with its table is its table's owner's.
    assert_eq!(names, ["\"ix.whole\"", "S1.IY"]);
    assert!(constraint(&oracle, "S1.U", "UX").is_some());
    assert_eq!(oracle["metadata"]["notes"], json!([]));
    // An index replacing a key found by its table's owner replaces it, whatever name each has.
    let (replaced, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE s1.u (a NUMBER, CONSTRAINT uq UNIQUE (a));\nCREATE INDEX s1.uq ON s1.u (a);\n",
        )],
        json!({"dialect": "oracle"}),
    );
    assert!(constraint(&replaced, "S1.U", "UQ").is_none());
    assert!(constraint(&replaced, "S1.U", "S1.UQ").is_some());
    assert_eq!(oracle["metadata"]["skippedCount"], 0, "{}", oracle["metadata"]["skipped"]);
}

#[test]
fn a_statement_not_read_changes_nothing() {
    // #1483: a collated and a descending key column are a key's columns.
    let (sqlite, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (a TEXT, b INT, PRIMARY KEY (a COLLATE NOCASE, b DESC));\n",
        )],
        json!({"dialect": "sqlite"}),
    );
    let tables = entities(&sqlite);
    let key = &tables["constraint:table%3At/primary-key/%5B%22a%22%2C%22b%22%5D"]["data"];
    assert_eq!((&key["collation"], &key["order"]), (&json!({"a": "NOCASE"}), &json!({"b": "desc"})));
    assert_eq!(tables["column:table%3At/a"]["data"]["primaryKey"], true);
    assert_eq!(sqlite["metadata"]["skippedCount"], 0);
    assert_eq!(diagnostics, "");
    // A table with a key it can't read isn't created, nor its foreign keys, nor does it replace the one before it; an
    // ALTER TABLE with an operation it can't read changes nothing.
    let (postgres, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p (id int PRIMARY KEY);\nCREATE TABLE c (id int);
CREATE TABLE c (p int REFERENCES p (id), PRIMARY KEY ((p + 1)));
CREATE TABLE d (p int REFERENCES p (id), PRIMARY KEY ((p + 1)));
ALTER TABLE p ADD COLUMN n int, ALTER COLUMN id SET STATISTICS 100;\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    let tables = entities(&postgres);
    assert!(!tables.contains_key("table:d"), "{:?}", tables.keys());
    assert_eq!(columns(&postgres, "c"), ["id"]);
    assert_eq!(columns(&postgres, "p"), ["id"]);
    assert!(!tables.values().any(|e| e["data"]["type"] == "foreign-key"));
    assert_eq!(postgres["metadata"]["skippedCount"], 3, "{}", postgres["metadata"]["skipped"]);
    assert_eq!(postgres["metadata"]["notes"], json!([]));
    // A T-SQL default with another operation after it isn't read; `WITH VALUES` is the default's own.
    let (tsql, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (a int, b int)\nGO\nALTER TABLE t ADD CONSTRAINT df DEFAULT (7) FOR a, CONSTRAINT ck CHECK (a > 0)
GO\nALTER TABLE t ADD CONSTRAINT df_b DEFAULT (8) FOR b WITH VALUES\nGO\n",
        )],
        json!({"dialect": "sqlserver"}),
    );
    let tables = entities(&tsql);
    assert_eq!(tables["column:table%3At/a"]["data"]["hasDefault"], false);
    assert_eq!(tables["column:table%3At/b"]["data"]["default"], "(8)");
    assert_eq!(tsql["metadata"]["skippedCount"], 1, "{}", tsql["metadata"]["skipped"]);
}

#[test]
fn column_renames_keep_partial_index_dependencies() {
    let initial = "CREATE TABLE t (id int, active boolean);
CREATE INDEX ix ON t(id) WHERE active;
ALTER TABLE t RENAME COLUMN active TO enabled;";
    let (postgres, diagnostics) = extract(
        &[("schema.sql", format!("{initial}\nALTER TABLE t DROP COLUMN enabled;"))],
        json!({"dialect": "postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    assert!(constraint(&postgres, "t", "ix").is_none());

    let (sqlite, diagnostics) = extract(&[("schema.sql", initial)], json!({"dialect": "sqlite"}));
    assert!(diagnostics.is_empty(), "{diagnostics}");
    assert_eq!(constraint(&sqlite, "t", "ix").unwrap()["data"]["where"], "enabled");
}

#[test]
fn column_renames_update_generated_columns_checks_and_index_expressions() {
    for dialect in ["postgresql", "sqlite"] {
        let (extraction, diagnostics) = extract(
            &[(
                "schema.sql",
                "CREATE TABLE t(a int, b int GENERATED ALWAYS AS (a + 1) STORED, CHECK (a > 0));
CREATE INDEX ix ON t ((abs(a)));
ALTER TABLE t RENAME COLUMN a TO x;",
            )],
            json!({"dialect": dialect}),
        );
        assert!(diagnostics.is_empty(), "{diagnostics}");
        let tables = entities(&extraction);
        assert_eq!(tables["column:table%3At/b"]["data"]["generated"], "x + 1", "{dialect}");
        let check = tables.values().find(|e| e["data"]["type"] == "check").unwrap();
        assert_eq!(check["data"]["expression"], "x > 0", "{dialect}");
        assert_eq!(
            constraint(&extraction, "t", "ix").unwrap()["data"]["expression"],
            "(abs(x))",
            "{dialect}"
        );
    }
}

#[test]
fn column_renames_leave_function_names_and_string_literals_untouched() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (id int, abs int, note text);
CREATE INDEX ix ON t(id) WHERE abs(abs) > 0 AND note <> 'abs';
ALTER TABLE t RENAME COLUMN abs TO \"Size\";
",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    assert_eq!(
        constraint(&extraction, "t", "ix").unwrap()["data"]["where"],
        "abs(\"Size\") > 0 AND note <> 'abs'"
    );
}

#[test]
fn repeated_renames_follow_qualified_references_and_included_columns() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            r#"CREATE TABLE t (id int, a int, "A" int);
CREATE INDEX ix ON t(id) INCLUDE (a, "A") WHERE t.A > "A";
ALTER TABLE t RENAME COLUMN a TO "Next";
ALTER TABLE t RENAME COLUMN "Next" TO done;"#,
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let data = &constraint(&extraction, "t", "ix").unwrap()["data"];
    assert_eq!(data["where"], r#"t.done > "A""#);
    assert_eq!(data["include"], json!(["done", "A"]));
}

#[test]
fn sqlite_renames_match_case_insensitively_without_changing_other_tables() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t(id int, flag int);
CREATE TABLE u(id int, flag int);
CREATE INDEX ix ON t(id) WHERE FLAG AND flag;
CREATE INDEX iy ON u(id) WHERE FLAG AND flag;
ALTER TABLE t RENAME COLUMN flag TO [is active];",
        )],
        json!({"dialect": "sqlite"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    assert_eq!(
        constraint(&extraction, "t", "ix").unwrap()["data"]["where"],
        "[is active] AND [is active]"
    );
    assert_eq!(constraint(&extraction, "u", "iy").unwrap()["data"]["where"], "FLAG AND flag");
}

#[test]
fn renaming_delimited_columns_keeps_token_boundaries() {
    for (dialect, predicate, expected) in [
        ("postgresql", r#"NOT"Active""#, "NOT enabled"),
        ("postgresql", r#"NOT "Active""#, "NOT enabled"),
        ("postgresql", r#""Active"IS TRUE"#, "enabled IS TRUE"),
        ("postgresql", r#"CASE WHEN"Active"THEN true END"#, "CASE WHEN enabled THEN true END"),
        ("sqlite", "NOT[Active]", "NOT enabled"),
        ("sqlite", "[Active]IN (0,1)", "enabled IN (0,1)"),
    ] {
        let sql = format!(
            r#"CREATE TABLE t(id int, "Active" boolean);
CREATE INDEX ix ON t(id) WHERE {predicate};
ALTER TABLE t RENAME COLUMN "Active" TO enabled;"#
        );
        let (out, notes) = extract(&[("schema.sql", &sql)], json!({"dialect": dialect}));
        assert!(notes.is_empty(), "{notes}");
        assert_eq!(constraint(&out, "t", "ix").unwrap()["data"]["where"], expected);
        if dialect == "postgresql" {
            let drop = format!("{sql} ALTER TABLE t DROP COLUMN enabled;");
            let (after, _) = extract(&[("schema.sql", drop)], json!({"dialect": dialect}));
            assert!(constraint(&after, "t", "ix").is_none());
        }
    }
}

#[test]
fn postgres_column_renames_keep_bitwise_and_distinct_from_unicode_quotes() {
    for (columns, predicate, rename, expected) in [
        ("u int, a int", "u&a", r#"a TO "A""#, r#"u& "A""#),
        ("u int, a int", "U&a", r#"a TO "A""#, r#"U& "A""#),
        (r#"x int, "A" int"#, r#"x&"A""#, "x TO u", r#"u &"A""#),
        ("v int, a int", "v&a", r#"a TO "A""#, r#"v&"A""#),
        ("u int, a int", "u & a", r#"a TO "A""#, r#"u & "A""#),
        ("a int", r#"U&"a""#, r#"a TO "B""#, r#""B""#),
        ("a int", r#"u&"a""#, "a TO b", "b"),
        ("u int, a int", r#"U&"a" + u"#, "u TO b", r#"U&"a" + b"#),
        ("nu int, a int", "nu&a", r#"a TO "A""#, r#"nu&"A""#),
        ("x int", "x&'1'", "x TO u", "u &'1'"),
        ("x int", "x&'1'", "x TO v", "v&'1'"),
        ("u int, a int", "t.u&a", r#"a TO "A""#, r#"t.u& "A""#),
        ("x int", r#""x"&"x""#, "x TO u", "u&u"),
    ] {
        let sql = format!(
            "CREATE TABLE t(id int, {columns});
CREATE INDEX ix ON t(id) WHERE {predicate} > 0;
ALTER TABLE t RENAME COLUMN {rename};"
        );
        let (out, notes) = extract(&[("schema.sql", sql)], json!({"dialect":"postgresql"}));
        assert!(notes.is_empty(), "{notes}");
        assert_eq!(constraint(&out, "t", "ix").unwrap()["data"]["where"], format!("{expected} > 0"));
    }
}

#[test]
fn sqlite_has_no_postgres_unicode_identifier_prefix() {
    let sql = r#"CREATE TABLE t(id int, u int, a int);
CREATE INDEX ix ON t(id) WHERE u&a > 0;
ALTER TABLE t RENAME COLUMN a TO "Anew";"#;
    let (out, notes) = extract(&[("schema.sql", sql)], json!({"dialect":"sqlite"}));
    assert!(notes.is_empty(), "{notes}");
    assert_eq!(constraint(&out, "t", "ix").unwrap()["data"]["where"], r#"u&"Anew" > 0"#);
}

#[test]
fn renaming_a_column_is_not_renaming_a_composite_field() {
    for (expression, from, expected) in [
        ("(rec).a > a", "a", "(rec).a > x"),
        ("(rec).a > 0", "rec", "(x).a > 0"),
        ("(t.t).a > a", "a", "(t.t).a > x"),
        ("(t.t).a > 0", "t", "(t.x).a > 0"),
        ("(t.rec).a > 0", "rec", "(t.x).a > 0"),
        ("t.rec IS NOT NULL", "rec", "t.x IS NOT NULL"),
    ] {
        let sql = format!(
            "CREATE TABLE t(id int, a int, rec pair, t pair);
CREATE INDEX ix ON t(id) WHERE {expression};
ALTER TABLE t RENAME COLUMN {from} TO x;"
        );
        let (out, notes) = extract(&[("schema.sql", sql)], json!({"dialect": "postgresql", "types": ["pair"]}));
        assert!(notes.is_empty(), "{notes}");
        assert_eq!(constraint(&out, "t", "ix").unwrap()["data"]["where"], expected);
    }
}

#[test]
fn qualified_column_renames_distinguish_schema_names_from_field_selectors() {
    for (table, expression, expected) in [
        ("public.t", "public.t.a", "public.t.x"),
        ("public.t", "(rec).t.a", "(rec).t.a"),
        ("public.t", "(rec).a.b", "(rec).a.b"),
        ("public.t", "(arr)[a]", "(arr)[x]"),
        ("t.t", "t.t.a", "t.t.x"),
        ("public.t", "postgres.public.t.a", "postgres.public.t.x"),
    ] {
        let sql = format!(
            "CREATE TABLE {table}(id int, a int, t pair, rec nested, arr int[]);
CREATE INDEX ix ON {table}(id) WHERE {expression} > 0;
ALTER TABLE {table} RENAME COLUMN a TO x;
ALTER TABLE {table} RENAME COLUMN t TO y;"
        );
        let (out, notes) = extract(&[("schema.sql", sql)], json!({"dialect":"postgresql", "types":["pair","nested"]}));
        assert!(notes.is_empty(), "{notes}");
        let key = table.strip_prefix("public.").unwrap_or(table);
        assert_eq!(
            constraint(&out, key, "ix").unwrap()["data"]["where"],
            format!("{expected} > 0"),
            "{expression}"
        );
    }
}

#[test]
fn a_rename_of_a_column_that_doesn_t_exist_changes_nothing() {
    // A key that names no columns references its target's primary key as it is once every statement is applied.
    let sql = "CREATE TABLE p (id int PRIMARY KEY, code int);\nCREATE TABLE c (p int REFERENCES p);
ALTER TABLE p RENAME COLUMN missing TO renamed;\n";
    let script = Script::parse(sql, "schema.sql", Dialect::Postgres).unwrap();
    let (mut schema, rules) = (ddl::Schema::default(), Rules::default());
    let read: Vec<bool> = script
        .statements()
        .map(|statement| apply(&mut schema, &statement, "schema.sql", Dialect::Postgres, &rules))
        .collect();
    assert_eq!(read, [true, true, false]);
    assert_eq!(schema.foreign_keys[0].references, Vec::<String>::new());
}

#[test]
fn key_and_index_columns_keep_their_collation_and_order() {
    let (postgres, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (a text, b int, PRIMARY KEY (a COLLATE \"pg_catalog\".\"C\", b DESC));
CREATE INDEX ON t (a COLLATE \"C\");\nCREATE INDEX ON t (a COLLATE \"POSIX\");\nCREATE INDEX ON t (a COLLATE \"C\" DESC);
ALTER TABLE t RENAME COLUMN a TO name;\n",
        )],
        json!({"dialect": "postgresql"}),
    );
    let data: Vec<Value> = entities(&postgres)
        .into_values()
        .filter(|e| e["kind"] == "constraint")
        .map(|e| json!([e["data"]["type"], e["data"]["columns"], e["data"]["collation"], e["data"]["order"]]))
        .collect();
    // Unnamed indexes told apart by their collations and orders, and each renamed column's options with it.
    for expected in [
        json!(["primary-key", ["name", "b"], {"name": "pg_catalog.C"}, {"b": "desc"}]),
        json!(["index", ["name"], {"name": "C"}, null]),
        json!(["index", ["name"], {"name": "POSIX"}, null]),
        json!(["index", ["name"], {"name": "C"}, {"name": "desc"}]),
    ] {
        assert!(data.contains(&expected), "{expected} in {data:?}");
    }
    assert_eq!(dangling(&postgres), Vec::<String>::new());
    // A key on a column listed twice is a key on that column, with each occurrence's collation.
    let (key, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE k (a TEXT, b INT, PRIMARY KEY (a COLLATE NOCASE, A COLLATE BINARY, b));\n",
        )],
        json!({"dialect": "sqlite"}),
    );
    let tables = entities(&key);
    let primary = &tables["constraint:table%3Ak/primary-key/%5B%22a%22%2C%22b%22%5D"]["data"];
    assert_eq!(primary["collation"], json!({"a": ["NOCASE", "BINARY"]}));
    assert_eq!(tables["column:table%3Ak/a"]["data"]["primaryKey"], true);
    assert_eq!(key["metadata"]["skippedCount"], 0, "{}", key["metadata"]["skipped"]);
    assert_eq!(dangling(&key), Vec::<String>::new());
    // SQLite's key on a column listed twice is two of its columns: not the rowid, and two to reference.
    let (twice, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE p (a INTEGER, PRIMARY KEY (a COLLATE BINARY, a DESC));
CREATE TABLE c (x INTEGER, y INTEGER, FOREIGN KEY (x, y) REFERENCES p);\n",
        )],
        json!({"dialect": "sqlite"}),
    );
    let tables = entities(&twice);
    assert_eq!(tables["column:table%3Ap/a"]["data"]["nullable"], true);
    assert!(
        tables.contains_key("constraint:table%3Ap/primary-key/%5B%22a%22%5D"),
        "{:?}",
        tables.keys()
    );
    let key = tables.values().find(|e| e["data"]["type"] == "foreign-key").unwrap();
    assert_eq!(key["data"]["references"], json!(["a", "a"]));
    for column in ["x", "y"] {
        let from = format!("column:table%3Ac/{column}");
        assert!(related(&twice, "foreign-key", &from, "column:table%3Ap/a"), "{column}");
    }
    assert_eq!(dangling(&twice), Vec::<String>::new());
    // A column listed twice with collations, in any case where the dialect matches names so, is an expression.
    let (sqlite, _) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE t (a TEXT);\nCREATE INDEX ix ON t (a COLLATE NOCASE, A COLLATE BINARY);\n",
        )],
        json!({"dialect": "sqlite"}),
    );
    let index = &constraint(&sqlite, "t", "ix").unwrap()["data"];
    assert_eq!(
        (&index["expression"], &index["columns"]),
        (&json!("a COLLATE NOCASE, A COLLATE BINARY"), &json!([]))
    );
}

#[test]
fn an_item_s_namespace_is_the_schema_its_identifiers_name() {
    let (extraction, _) = extract(
        &[(
            "db/schema.sql",
            r#"CREATE SCHEMA billing;
CREATE TYPE billing."invoice.state" AS ENUM ('open');
CREATE TYPE "status.values" AS ENUM ('a');
CREATE TYPE public.mood AS ENUM ('ok');
CREATE TABLE billing."line.items" (id integer PRIMARY KEY);
CREATE TABLE public.customers (id integer PRIMARY KEY);
"#,
        )],
        json!({"dialect": "postgresql"}),
    );
    let entities = entities(&extraction);
    let namespace = |kind: &str| {
        entities
            .values()
            .filter(|entity| entity["kind"] == kind)
            .map(|entity| {
                (
                    entity["label"].as_str().unwrap().to_owned(),
                    entity["data"].get("namespace").cloned(),
                )
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(
        namespace("enum"),
        vec![
            ("billing.invoice.state".to_owned(), Some(json!("billing"))),
            ("mood".to_owned(), None),
            ("status.values".to_owned(), None),
        ]
    );
    assert_eq!(
        namespace("table"),
        vec![
            ("billing.\"line.items\"".to_owned(), Some(json!("billing"))),
            ("customers".to_owned(), None),
        ]
    );
}

#[test]
fn postgres_unnamed_partial_indexes_are_distinguished_by_predicate() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE orders(customer_id int, status text);
CREATE UNIQUE INDEX ON orders(customer_id) WHERE status = 'open';
CREATE UNIQUE INDEX ON orders(customer_id) WHERE status = 'pending';",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let tables = entities(&extraction);
    let mut predicates: Vec<_> = tables.values().filter_map(|e| e["data"]["where"].as_str()).collect();
    predicates.sort_unstable();
    assert_eq!(predicates, ["status = 'open'", "status = 'pending'"]);
}

#[test]
fn postgres_unnamed_expression_indexes_keep_predicates_separate() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE orders(status text, active boolean);
CREATE INDEX ON orders(lower(status)) WHERE active;
CREATE INDEX ON orders(lower(status)) WHERE NOT active;
CREATE INDEX ON orders(lower(status));",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let tables = entities(&extraction);
    let mut predicates: Vec<_> = tables
        .values()
        .filter(|e| e["data"]["type"] == "index")
        .map(|e| e["data"]["where"].as_str())
        .collect();
    predicates.sort_unstable();
    assert_eq!(predicates, [None, Some("NOT active"), Some("active")]);
}

#[test]
fn postgres_named_partial_and_unnamed_plain_index_ids_stay_stable() {
    let (extraction, diagnostics) = extract(
        &[(
            "schema.sql",
            "CREATE TABLE orders(customer_id int, status text);
CREATE UNIQUE INDEX ON orders(customer_id);
CREATE UNIQUE INDEX active ON orders(customer_id) WHERE status = 'open';",
        )],
        json!({"dialect": "postgresql"}),
    );
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let tables = entities(&extraction);
    assert!(tables.contains_key("constraint:table%3Aorders/unique/%5B%22customer_id%22%5D"));
    assert!(tables.contains_key("constraint:table%3Aorders/unique/active"));
}
