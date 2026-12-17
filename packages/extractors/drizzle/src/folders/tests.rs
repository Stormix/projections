use super::*;
use serde_json::json;

fn replay(snapshots: &[Value]) -> Result<Vec<Row>> {
    replay_with_diagnostics(snapshots, |_| {})
}

fn replay_with_diagnostics(snapshots: &[Value], diagnose: impl FnMut(&str)) -> Result<Vec<Row>> {
    let lines = KeyLines::default();
    let folders: Vec<String> = (0..snapshots.len()).map(|index| format!("{index:04}_step")).collect();
    let migrations: Vec<Migration> = snapshots
        .iter()
        .enumerate()
        .map(|(index, snapshot)| Migration {
            index,
            folder: &folders[index],
            path: &folders[index],
            snapshot,
            lines: &lines,
        })
        .collect();
    read(&migrations, diagnose).map(|(_, rows)| rows)
}

fn names(rows: &[Row], kind: &str) -> Vec<String> {
    let mut names: Vec<String> = rows
        .iter()
        .filter(|row| row.kind == kind)
        .map(|row| Value::Object(row.fields.clone()).to_string())
        .collect();
    names.sort();
    names
}

fn base() -> Value {
    json!({"type": "base", "version":"10", "id": "a", "prevIds": [ROOT], "dialect": "postgres", "footprints": [], "ddl": [
        {"entityType": "tables", "schema": "public", "name": "books"},
        {"entityType": "tables", "schema": "public", "name": "loans"},
        {"entityType": "columns", "schema": "public", "table": "books", "name": "id", "type": "uuid", "typeSchema": null},
        {"entityType": "columns", "schema": "public", "table": "loans", "name": "book_id", "type": "uuid", "typeSchema": null},
        {"entityType": "indexes", "schema": "public", "table": "books", "name": "books_id_idx",
         "columns": [{"value": "id", "isExpression": false}, {"value": "lower(\"id\")", "isExpression": true}]},
        {"entityType": "fks", "schema": "public", "table": "loans", "name": "loans_book_fk", "columns": ["book_id"],
         "schemaTo": "public", "tableTo": "books", "columnsTo": ["id"]},
    ]})
}

fn diff(id: &str, parents: &[&str], deltas: Value) -> Value {
    json!({"type":"diff", "version":"10", "dialect":"postgres", "id":id, "prevIds":parents, "footprints":[], "deltas":deltas})
}

#[test]
fn table_and_column_renames_update_foreign_keys_and_indexes() {
    let renamed = diff(
        "b",
        &["a"],
        json!([
            {"op": "rename", "key": "tables\u{0}[\"public\",\"books\"]", "set": {"name": "titles"}},
            {"op": "rename", "key": "columns\u{0}[\"public\",\"titles\",\"id\"]", "set": {"name": "title_id"}},
        ]),
    );
    let rows = replay(&[base(), renamed]).unwrap();
    assert_eq!(
        names(&rows, "fks"),
        [
            r#"{"columns":["book_id"],"columnsTo":["title_id"],"name":"loans_book_fk","schema":"public","schemaTo":"public","table":"loans","tableTo":"titles"}"#
        ]
    );
    assert_eq!(
        names(&rows, "indexes"),
        [
            r#"{"columns":[{"isExpression":false,"value":"title_id"},{"isExpression":true,"value":"lower(\"id\")"}],"name":"books_id_idx","schema":"public","table":"titles"}"#
        ]
    );
    assert_eq!(names(&rows, "columns").len(), 2);
}

#[test]
fn a_merge_applies_both_branches() {
    let left = diff(
        "b",
        &["a"],
        json!([
            {"op": "create", "row": {"entityType": "tables", "schema": "public", "name": "members"}},
        ]),
    );
    let right = diff(
        "c",
        &["a"],
        json!([
            {"op": "drop", "key": "indexes\u{0}[\"public\",\"books_id_idx\"]"},
        ]),
    );
    let unmerged = replay(&[base(), left.clone(), right.clone()]).unwrap();
    assert_eq!(names(&unmerged, "tables").len(), 3);
    assert!(names(&unmerged, "indexes").is_empty());

    let merged = diff("d", &["c", "b"], json!([]));
    assert_eq!(replay(&[base(), left, right, merged]).unwrap(), unmerged);
}

fn alter_column(id: &str, parent: &str, field: &str, value: Value, hash: &str) -> Value {
    let mut snapshot = diff(
        id,
        &[parent],
        json!([{
            "op":"alter", "key":"columns\u{0}[\"public\",\"books\",\"id\"]", "set":{(field):value}
        }]),
    );
    snapshot["footprints"] = json!([{
        "statementType": "alter_column", "statementTarget": ["column", "public", "books", "id"],
        "writes": [format!("s|colprop|public.books.id.{field}")], "reads": ["n|col|public.books.id"],
        "sqlHash": hash
    }]);
    snapshot
}

#[test]
fn conflicting_defaults_name_the_migrations_even_after_later_changes() {
    let left = alter_column("b", "a", "default", json!("gen_random_uuid()"), "h1");
    let right = alter_column("c", "a", "default", json!("uuidv7()"), "h2");
    let extra = diff("d", &["b"], json!([]));
    let independent = diff("e", &["a"], json!([]));
    let message = replay(&[base(), left, right, extra, independent]).unwrap_err().to_string();
    for detail in ["conflict", "0001_step", "0002_step", "public.books.id"] {
        assert!(message.contains(detail), "{message}");
    }
}

#[test]
fn shared_ancestors_and_identical_idempotent_changes_do_not_conflict() {
    let common = alter_column("b", "a", "default", json!("gen_random_uuid()"), "h1");
    let left = alter_column("c", "b", "default", json!("uuidv7()"), "h2");
    let right = alter_column("d", "b", "default", json!("uuidv7()"), "h2");
    let rows = replay(&[base(), common, left, right]).unwrap();
    let id = rows.iter().find(|row| row.kind == "columns" && row.fields["name"] == "id").unwrap();
    assert_eq!(id.fields["default"], "uuidv7()");
}

#[test]
fn branches_can_change_different_properties_of_the_same_column() {
    let left = alter_column("b", "a", "default", json!("uuidv7()"), "h1");
    let right = alter_column("c", "a", "notNull", json!(true), "h2");
    let rows = replay(&[base(), left, right]).unwrap();
    let id = rows.iter().find(|row| row.kind == "columns" && row.fields["name"] == "id").unwrap();
    assert_eq!(id.fields["default"], "uuidv7()");
    assert_eq!(id.fields["notNull"], true);
}

#[test]
fn branch_conflicts_follow_the_footprint_access_rules() {
    let branch = |id: &str, access: &str| {
        let mut snapshot = diff(id, &["a"], json!([]));
        let mut statement = json!({"statementType":"alter_column","statementTarget":["column","public","books","id"],"writes":[]});
        statement[access] = json!(["resource"]);
        snapshot["footprints"] = json!([statement]);
        snapshot
    };
    for left in ["writes", "reads", "sharedWrites"] {
        for right in ["writes", "reads", "sharedWrites"] {
            let result = replay(&[base(), branch("b", left), branch("c", right)]);
            let compatible = left == right && left != "writes";
            assert_eq!(result.is_ok(), compatible, "{left} and {right}");
        }
    }
}

#[test]
fn unmerged_branches_need_readable_footprints() {
    for invalid in [
        Value::Null,
        json!([{"statementType":"drop_table","statementTarget":["table","public","books"],"writes":[42]}]),
    ] {
        let mut left = diff("b", &["a"], json!([]));
        left["footprints"] = invalid;
        let message = replay(&[base(), left, diff("c", &["a"], json!([]))]).unwrap_err().to_string();
        assert!(message.contains("0001_step") && message.contains("footprints"), "{message}");
    }
}

#[test]
fn a_rename_cannot_overwrite_an_existing_table() {
    let rename = diff(
        "b",
        &["a"],
        json!([
            {"op": "rename", "key": "tables\u{0}[\"public\",\"books\"]", "set": {"name": "loans"}},
        ]),
    );
    let error = replay(&[base(), rename]).unwrap_err();
    assert!(error.root_cause().to_string().contains(r#"["public","loans"]"#), "{error:#}");
}

#[test]
fn invalid_history_cannot_loop_or_silently_replace_a_snapshot() {
    let cyclic = diff("b", &["b"], json!([]));
    let tip = diff("c", &["b"], json!([]));
    for snapshots in [vec![cyclic.clone()], vec![cyclic, tip]] {
        assert!(replay(&snapshots).unwrap_err().to_string().contains("cycle"));
    }
    assert!(replay(&[base(), base()]).unwrap_err().to_string().contains("same snapshot id"));
}

#[test]
fn invalid_deltas_do_not_disappear_from_the_result() {
    for delta in [
        json!({"op":"create", "row":{}}),
        json!({"op":"alter", "key":"tables\u{0}[\"public\",\"books\"]"}),
        json!({"op":"drop", "key":"tables\u{0}{}"}),
        json!({"op":"drop", "key":"tables\u{0}[\"books\"]"}),
        json!({"op":"drop", "key":"tables\u{0}[\"public\",null]"}),
        json!({"op":"unknown", "key":"tables\u{0}[\"public\",\"books\"]"}),
    ] {
        let diff = diff("b", &["a"], json!([delta]));
        assert!(replay(&[base(), diff]).is_err());
    }
}

#[test]
fn a_missing_parent_is_an_error() {
    let orphan = diff("b", &["gone"], json!([]));
    let error = format!("{:#}", replay(&[orphan]).unwrap_err());
    assert!(error.contains("the snapshot gone it follows is missing"), "{error}");
}

#[test]
fn every_snapshot_must_match_its_dialect_and_version() {
    assert!(is_snapshot(&base()));
    for (field, value) in [
        ("version", json!("11")),
        ("prevIds", json!([null])),
        ("prevIds", json!(["previous"])),
        ("type", json!("diff")),
        ("ddl", json!({})),
        ("ddl", json!([{"entityType":"tables"}])),
        ("deltas", json!([])),
    ] {
        let mut first = base();
        first[field] = value;
        assert!(!is_snapshot(&first), "{first}");
        let error = replay(&[first, diff("b", &["a"], json!([]))]).unwrap_err();
        assert!(error.to_string().contains("0000_step"), "{error}");
    }
    assert!(!is_snapshot(&diff("b", &[ROOT], json!([]))));
}

#[test]
fn full_snapshots_need_a_single_tip() {
    for (dialect, version) in [("mysql", "6"), ("sqlite", "7")] {
        let full = |id: &str, parents: &[&str]| {
            json!({
                "dialect":dialect, "version":version, "id":id, "prevIds":parents,
                "ddl":[{"entityType":"tables", "name":id}]
            })
        };
        let mut history = vec![full("a", &[ROOT]), full("b", &["a"]), full("c", &["a"])];
        let error = replay(&history).unwrap_err().to_string();
        assert!(
            error.contains("unmerged") && error.contains("0001_step") && error.contains("0002_step"),
            "{error}"
        );
        history.push(full("d", &["b", "c"]));
        let rows = replay(&history).unwrap();
        assert_eq!(names(&rows, "tables"), [r#"{"name":"d"}"#]);
        history[0]["version"] = json!("99");
        assert!(replay(&history).unwrap_err().to_string().contains("version"));
    }
}

#[test]
fn postgres_cannot_merge_two_independent_bases() {
    let mut second = base();
    second["id"] = json!("b");
    let merge = diff("c", &["a", "b"], json!([]));
    let error = replay(&[base(), second, merge]).unwrap_err();
    assert!(error.to_string().contains("base snapshots"), "{error}");
}

#[test]
fn missing_targets_are_reported_but_repeated_drops_can_merge() {
    let drop = json!([{"op":"drop", "key":"indexes\u{0}[\"public\",\"books_id_idx\"]"}]);
    let left = diff("b", &["a"], drop.clone());
    let right = diff("c", &["a"], drop);
    let merged = diff(
        "d",
        &["b", "c"],
        json!([
            {"op":"alter", "key":"tables\u{0}[\"public\",\"missing\"]", "set":{"isRlsEnabled":true}}
        ]),
    );
    let mut messages = vec![];
    let rows = replay_with_diagnostics(&[base(), left, right, merged], |message| messages.push(message.to_owned())).unwrap();
    assert!(names(&rows, "indexes").is_empty());
    assert_eq!(messages.len(), 2);
    assert!(messages[0].contains("0002_step skipped drop at delta 0") && messages[0].contains("books_id_idx"));
    assert!(messages[1].contains("0003_step skipped alter at delta 0") && messages[1].contains("missing"));
}
