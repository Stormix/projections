//! The typed `schema` module reads what the protocol writes and writes it back unchanged, and its domain constructors
//! draw the item the `Value` API would.

use projections_extractor_sdk::schema::{self, Extraction, Request};
use serde_json::{Value, json};
use std::fs;

const HELPER_CASES: &str = "../../schemas/fixtures/sdk/protocol.json";

#[test]
fn every_request_the_shared_cases_send_reads_and_writes_back_unchanged() {
    let cases: Value = serde_json::from_str(&fs::read_to_string(HELPER_CASES).unwrap()).unwrap();
    let mut read = 0;
    // The cases also send requests no runner sends (text, no protocolVersion, a string for one) to test the messages:
    // every other request must read.
    let sent = |stdin: &Value| stdin.is_object() && stdin["protocolVersion"] == json!(0);
    for case in cases["cases"].as_array().unwrap().iter().filter(|case| sent(&case["stdin"])) {
        let request = serde_json::from_value::<Request>(case["stdin"].clone())
            .unwrap_or_else(|error| panic!("{}: the request doesn't read: {error}", case["id"]));
        assert_eq!(serde_json::to_value(&request).unwrap(), case["stdin"], "{}", case["id"]);
        read += 1;
    }
    assert!(read > 10, "the cases hold requests: {read}");
}

#[test]
fn an_extraction_with_every_field_reads_and_writes_back_unchanged() {
    let extraction = json!({
        "protocolVersion": 0,
        "schema": "database/v0",
        "vocabularies": ["dependency-injection/v0"],
        "entities": [{
            "id": "column:users.id", "kind": "column", "label": "id", "data": {"type": "int"},
            "previousIds": ["column:user.id"], "confidence": "authoritative",
            "evidence": [{"kind": "file", "source": "schema.prisma", "location": {"line": 3, "column": 5}}],
        }],
        "relationships": [{"id": "r", "kind": "foreign-key", "from": "a", "to": "b", "label": "owner"}],
        "volatile": [{"collection": "entities", "kinds": ["column"], "path": "/data/x", "tolerance": {"spread": "/data/s", "factor": 2.0}}],
        "presentation": [{"field": "display"}, {"collection": "relationships", "kinds": ["foreign-key"], "field": "caption"}],
        "missingInputs": ["schema.sql"],
        "presence": "present",
        "metadata": {"at": 1},
    });
    let read: Extraction = serde_json::from_value(extraction.clone()).unwrap();
    assert_eq!(read.entities[0].confidence, Some(schema::Confidence::Authoritative));
    assert_eq!(serde_json::to_value(&read).unwrap(), extraction);
}

#[test]
fn an_extraction_leaves_out_the_optional_fields_it_does_not_have() {
    let extraction = json!({"protocolVersion": 0, "schema": "graph/v0", "entities": [], "relationships": []});
    let read: Extraction = serde_json::from_value(extraction.clone()).unwrap();
    assert_eq!((read.volatile.as_ref(), read.presentation.as_ref()), (None, None));
    assert_eq!(serde_json::to_value(&read).unwrap(), extraction);
}

#[test]
fn a_domain_constructor_draws_the_item_with_its_data_and_keeps_unknown_fields() {
    let data: schema::database::ColumnData =
        serde_json::from_value(json!({"type": "String", "primaryKey": true, "collation": "C"})).unwrap();
    let column = schema::database::column("column:users.name", "name", &data);
    assert_eq!(
        serde_json::to_value(&column).unwrap(),
        json!({"id": "column:users.name", "kind": "column", "label": "name", "data": {"type": "String", "primaryKey": true, "collation": "C"}})
    );
    let key = schema::database::foreign_key("fk", "orders", "users", &schema::database::ForeignKeyData::default());
    assert_eq!(
        serde_json::to_value(&key).unwrap(),
        json!({"id": "fk", "kind": "foreign-key", "from": "orders", "to": "users", "data": {}})
    );
}

#[test]
fn absent_null_and_a_value_stay_three_states() {
    for data in [
        json!({"type": "String"}),
        json!({"type": "String", "databaseType": null}),
        json!({"type": "String", "databaseType": "text"}),
    ] {
        let read: schema::database::ColumnData = serde_json::from_value(data.clone()).unwrap();
        assert_eq!(serde_json::to_value(&read).unwrap(), data);
    }
}
