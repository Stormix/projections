//! The ownership and overlap rules of presentation declarations, against a
//! made-up rule table: no built-in field is involved.

use super::{declarations_with, unmarked_volatile_with};
use crate::data_rules::{DataRule, Field, FieldType};
use crate::parse::volatile;
use serde_json::{Value, json};

const fn field(name: &'static str, presentation: bool) -> Field {
    Field {
        name,
        field_type: FieldType::String,
        required: false,
        presentation,
    }
}

static RULES: &[DataRule] = &[
    DataRule {
        schema: "graph/v0",
        vocabulary: None,
        collection: "entities",
        kinds: Some(&["service"]),
        fields: &[field("shown", true), field("fact", false)],
    },
    DataRule {
        schema: "graph/v0",
        vocabulary: Some("scenarios/v0"),
        collection: "entities",
        kinds: None,
        fields: &[field("styled", true)],
    },
];

fn read(presentation: Value, volatile_list: Value) -> Result<Vec<String>, String> {
    let volatile = volatile::declarations(&volatile_list, "/volatile").map_err(|failure| failure[0].code.clone())?;
    declarations_with(RULES, &presentation, "/presentation", "graph/v0", &volatile)
        .map(|found| found.into_iter().map(|declaration| declaration.field).collect())
        .map_err(|failure| format!("{} {}", failure[0].code, failure[0].path))
}

fn marked(volatile_list: Value) -> Result<(), String> {
    marked_with(&[], volatile_list)
}

fn marked_with(vocabularies: &[&'static str], volatile_list: Value) -> Result<(), String> {
    let volatile = volatile::declarations(&volatile_list, "/volatile").map_err(|failure| failure[0].code.clone())?;
    unmarked_volatile_with(RULES, "graph/v0", vocabularies, &volatile, "/volatile").map_err(|failure| failure[0].code.clone())
}

#[test]
fn an_extractor_declares_fields_it_owns() {
    let found = read(json!([{"field": "summary"}, {"field": "display", "kinds": ["queue"]}]), json!([]));
    assert_eq!(found, Ok(vec!["display".to_owned(), "summary".to_owned()]));
}

#[test]
fn a_field_the_schema_defines_is_the_schemas_to_declare() {
    assert_eq!(
        read(json!([{"field": "fact", "kinds": ["service"]}]), json!([])),
        Err("presentation-schema-field /presentation/0/field".to_owned())
    );
    assert_eq!(
        read(json!([{"field": "fact"}]), json!([])),
        Err("presentation-schema-field /presentation/0/field".to_owned())
    );
    assert_eq!(
        read(json!([{"field": "styled"}]), json!([])),
        Err("presentation-schema-field /presentation/0/field".to_owned()),
        "every vocabulary's rules count, declared or not"
    );
    assert_eq!(
        read(json!([{"field": "fact", "kinds": ["queue"]}]), json!([])),
        Ok(vec!["fact".to_owned()])
    );
    assert_eq!(
        read(json!([{"field": "fact", "collection": "relationships"}]), json!([])),
        Ok(vec!["fact".to_owned()])
    );
}

#[test]
fn a_declared_field_is_never_volatile() {
    let field = json!([{"field": "took"}]);
    let error = Err("presentation-volatile /presentation/0/field".to_owned());
    assert_eq!(read(field.clone(), json!([{"path": "/data/took"}])), error);
    assert_eq!(read(field.clone(), json!([{"path": "/data/took/ms"}])), error);
    assert_eq!(read(field.clone(), json!([{"path": "/data/*"}])), error);
    assert_eq!(
        read(
            field.clone(),
            json!([{"path": "/data/note", "generated": true, "basis": "/data/took"}])
        ),
        error
    );
    assert_eq!(
        read(field.clone(), json!([{"path": "/data/ms", "tolerance": {"spread": "/data/took"}}])),
        error
    );
    assert!(read(field.clone(), json!([{"path": "/data/took", "kinds": ["queue"]}])).is_err());
    assert_eq!(
        read(
            json!([{"field": "took", "kinds": ["service"]}]),
            json!([{"path": "/data/took", "kinds": ["queue"]}])
        ),
        Ok(vec!["took".to_owned()])
    );
    assert_eq!(
        read(field, json!([{"path": "/data/took", "collection": "relationships"}])),
        Ok(vec!["took".to_owned()])
    );
}

#[test]
fn a_field_the_schema_marks_is_never_volatile() {
    assert_eq!(marked(json!([{"path": "/data/shown"}])), Err("presentation-volatile".to_owned()));
    assert_eq!(marked(json!([{"path": "/data/*/x"}])), Err("presentation-volatile".to_owned()));
    assert_eq!(marked(json!([{"path": "/data/shown", "kinds": ["queue"]}])), Ok(()));
    assert_eq!(marked(json!([{"path": "/data/fact"}])), Ok(()));
    // A vocabulary's mark applies only where the extraction declares the vocabulary: elsewhere the field is open data.
    assert_eq!(marked(json!([{"path": "/data/styled", "kinds": ["queue"]}])), Ok(()));
    assert_eq!(
        marked_with(&["scenarios/v0"], json!([{"path": "/data/styled", "kinds": ["queue"]}])),
        Err("presentation-volatile".to_owned())
    );
}

#[test]
fn declarations_are_listed_once_and_at_most_256() {
    assert_eq!(
        read(json!([{"field": "a"}, {"field": "a", "collection": "entities"}]), json!([])),
        Err("duplicate-presentation /presentation/1".to_owned())
    );
    assert_eq!(
        read(
            json!([{"field": "a", "kinds": ["x", "y"]}, {"field": "a", "kinds": ["x\u{0}y"]}]),
            json!([])
        )
        .map(|fields| fields.len()),
        Ok(2),
        "kinds are compared as lists"
    );
    let most: Vec<Value> = (0..256).map(|index| json!({"field": format!("f{index}")})).collect();
    assert_eq!(read(Value::Array(most), json!([])).map(|fields| fields.len()), Ok(256));
    let many: Vec<Value> = (0..257).map(|index| json!({"field": format!("f{index}")})).collect();
    assert_eq!(
        read(Value::Array(many), json!([])),
        Err("presentation-limit /presentation".to_owned())
    );
    assert_eq!(
        read(json!([{"field": "a", "path": "/data/a"}]), json!([])).map_err(|error| error.split(' ').next().unwrap().to_owned()),
        Err("unknown-field".to_owned())
    );
    assert!(read(json!([{"field": ""}]), json!([])).is_err());
    assert!(read(json!([{"field": "a", "kinds": []}]), json!([])).is_err());
}
