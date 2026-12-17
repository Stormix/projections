use projections_extractor_drizzle::{PASS_ENTITIES, PASS_SCHEMA, Pass, Passes, defaults, extract, table_id};
use projections_extractor_sdk::{repository_files, testing};
use serde_json::{Value, json};
use std::fs;

fn snapshot() -> String {
    let column = |table: &str, name: &str, kind: &str, not_null: bool| {
        json!({"schema": "public", "table": table, "name": name, "type": kind, "typeSchema": null, "notNull": not_null,
               "dimensions": 0, "default": null, "generated": null, "identity": null, "entityType": "columns"})
    };
    let snapshot = json!({
        "type": "base", "version": "10", "dialect": "postgres", "id": "6d1f0f0e-0000-4000-8000-000000000001",
        "prevIds": ["00000000-0000-0000-0000-000000000000"],
        "ddl": [
            {"schema": "public", "name": "members", "isRlsEnabled": false, "entityType": "tables"},
            {"schema": "public", "name": "posts", "isRlsEnabled": false, "entityType": "tables"},
            column("members", "id", "serial", true),
            column("members", "email", "text", true),
            column("members", "deleted_at", "timestamp", false),
            column("posts", "id", "serial", true),
            column("posts", "member_id", "integer", true),
            {"schema": "public", "table": "members", "name": "members_pkey", "columns": ["id"], "nameExplicit": false, "entityType": "pks"},
            {"schema": "public", "table": "posts", "name": "posts_pkey", "columns": ["id"], "nameExplicit": false, "entityType": "pks"},
            {"schema": "public", "table": "posts", "name": "posts_member_id_members_id_fkey", "nameExplicit": false,
             "columns": ["member_id"], "schemaTo": "public", "tableTo": "members", "columnsTo": ["id"],
             "onUpdate": "NO ACTION", "onDelete": "CASCADE", "entityType": "fks"},
        ],
    });
    serde_json::to_string_pretty(&snapshot).unwrap()
}

fn soft_delete() -> Pass {
    Pass::new("soft-delete", |database| {
        let marked: Vec<String> = database
            .schema
            .tables
            .iter()
            .filter(|table| table.column("deleted_at").is_some())
            .map(table_id)
            .collect();
        for entity in database
            .entities
            .iter_mut()
            .filter(|entity| marked.iter().any(|id| entity["id"] == *id))
        {
            entity["data"]["softDelete"] = true.into();
        }
        Ok(())
    })
}

fn extraction(passes: Passes) -> anyhow::Result<Value> {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    write(
        "drizzle.config.ts",
        "export default { dialect: \"postgresql\", schema: \"./src/schema.ts\" };\n",
    );
    write(
        "drizzle/20250101000000_init/migration.sql",
        "CREATE TABLE \"members\" (\"id\" serial PRIMARY KEY);\n",
    );
    write("drizzle/20250101000000_init/snapshot.json", &snapshot());
    let definition = json!({"id": "schema", "extractor": "drizzle-schema", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    testing::extract(&cx, |cx| extract(cx, passes))
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap()
}

#[test]
fn soft_delete_pass_marks_only_tables_with_deleted_at() {
    let built_in = extraction(defaults()).unwrap();
    let extended = extraction(defaults().after(PASS_ENTITIES, [soft_delete()])).unwrap();

    assert_eq!(entity(&extended, "table:public/members")["data"]["softDelete"], true);
    assert!(entity(&extended, "table:public/posts")["data"].get("softDelete").is_none());

    let mut unmarked = extended;
    for entity in unmarked["entities"].as_array_mut().unwrap() {
        entity["data"].as_object_mut().unwrap().remove("softDelete");
    }
    assert_eq!(unmarked, built_in);
    let key = entity(
        &built_in,
        "constraint:table%3Apublic%2Fposts/foreign-key/%5B%22member_id%22%5D%2Ftable%3Apublic%2Fmembers",
    );
    assert_eq!(key["data"]["onDelete"], "cascade");
}

#[test]
fn a_schema_pass_can_hide_a_table() {
    let hide = Pass::new("hide-posts", |database| {
        database.schema.tables.retain(|table| table.name != "posts");
        Ok(())
    });
    let extraction = extraction(defaults().after(PASS_SCHEMA, [hide])).unwrap();
    let tables: Vec<&Value> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "table")
        .collect();
    assert_eq!(tables.len(), 1);
    assert_eq!(tables[0]["id"], "table:public/members");
}

#[test]
fn a_missing_pass_reports_the_available_names() {
    let error = extraction(defaults().after("no-such-pass", [soft_delete()]))
        .unwrap_err()
        .to_string();
    assert!(error.contains("`no-such-pass`"), "{error}");
    assert!(error.contains("files, rows, schema, entities"), "{error}");
}

#[test]
fn the_first_missing_pass_cannot_be_removed_or_masked_by_an_earlier_pass() {
    let mut passes = defaults()
        .replace("unknown", soft_delete())
        .without("missing unknown")
        .before("also-unknown", []);
    passes.0.insert(0, Pass::new("first", |_| panic!("unexpected pass execution")));

    let error = passes.check().unwrap_err().to_string();
    assert!(error.contains("in place of `unknown`"), "{error}");
    assert_eq!(extraction(passes).unwrap_err().to_string(), error);
}

#[test]
fn a_missing_pass_is_reported_before_an_invalid_journal() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("drizzle/meta")).unwrap();
    fs::write(root.path().join("drizzle/meta/_journal.json"), "invalid JSON").unwrap();
    let definition = json!({"id": "database", "extractor": "drizzle-schema", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());

    let error = extract(&cx, defaults()).unwrap_err().to_string();
    assert!(error.contains("_journal.json"), "{error}");
    let error = extract(&cx, defaults().without("unknown")).unwrap_err().to_string();
    assert!(error.contains("without `unknown`"), "{error}");
}
