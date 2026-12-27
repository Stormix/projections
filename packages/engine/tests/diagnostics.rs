//! What the engine answers to a corpus of invalid and tricky requests, every
//! diagnostic's code, JSON Pointer path and message, pinned in
//! `fixtures/diagnostics.json`. It pins how readers build and report paths:
//! a change to how they're built must not change a byte of what they report.
//! Set `PROJECTIONS_UPDATE_GOLDEN=1` to write the snapshot again.

use projections_engine::{DATA_RULES, Field, FieldType, handle};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const SNAPSHOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/diagnostics.json");

/// Values of the wrong type for most fields, some holding keys that need escaping.
fn wrong_values() -> [Value; 7] {
    [
        json!(5),
        json!("x"),
        json!(""),
        json!(null),
        json!(["x", 5]),
        json!([["x"], {"k": true}]),
        json!({"~a/b": [1, {"c~1": "x"}]}),
    ]
}

/// A value `field_type` accepts.
fn valid(field_type: FieldType) -> Value {
    match field_type {
        FieldType::Text | FieldType::String => json!("v"),
        FieldType::Number | FieldType::Nonnegative => json!(1),
        FieldType::Boolean => json!(true),
        FieldType::NullableString => json!(null),
        FieldType::Strings => json!(["v"]),
        FieldType::Object => json!({}),
        FieldType::Enum(values) => json!(values[0]),
        FieldType::Array(_) => json!([]),
        FieldType::Record(record) => valid_fields(record.fields),
    }
}

/// Every required field of `fields`, valid.
fn valid_fields(fields: &[Field]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter(|field| field.required)
            .map(|field| (field.name.to_owned(), valid(field.field_type)))
            .collect(),
    )
}

/// `data` valid for every rule that applies to an item of `kind` in `collection`.
fn valid_data(schema: &str, vocabulary: Option<&str>, collection: &str, kind: &str) -> Map<String, Value> {
    let mut data = Map::new();
    for rule in DATA_RULES.iter().filter(|rule| {
        rule.schema == schema
            && rule.vocabulary.is_none_or(|declared| Some(declared) == vocabulary)
            && rule.collection == collection
            && rule.kinds.is_none_or(|kinds| kinds.contains(&kind))
    }) {
        data.extend(valid_fields(rule.fields).as_object().unwrap().clone());
    }
    data
}

/// The kind of every entity in `schema`: one its rules name, else `entity`.
fn entity_kind(schema: &str) -> &'static str {
    DATA_RULES
        .iter()
        .find(|rule| rule.schema == schema && rule.collection == "entities")
        .and_then(|rule| rule.kinds.and_then(|kinds| kinds.first()).copied())
        .unwrap_or("entity")
}

/// An extraction whose one item of interest, `item`, has `data` over its valid data; the others are valid.
fn extraction(schema: &str, vocabulary: Option<&str>, collection: &str, kind: &str, data: Value) -> Value {
    let mut item_data = valid_data(schema, vocabulary, collection, kind);
    item_data.extend(data.as_object().unwrap().clone());
    let end = |id: &str| {
        let kind = entity_kind(schema);
        json!({"id": id, "kind": kind, "label": id, "data": valid_data(schema, vocabulary, "entities", kind)})
    };
    let (entities, relationships) = if collection == "entities" {
        (json!([{"id": "item", "kind": kind, "label": "item", "data": item_data}]), json!([]))
    } else {
        let relationship = json!({"id": "item", "kind": kind, "label": "item", "from": "a", "to": "b", "data": item_data});
        (json!([end("a"), end("b")]), json!([relationship]))
    };
    let mut extraction = json!({"protocolVersion": 0, "schema": schema, "entities": entities, "relationships": relationships});
    if let Some(vocabulary) = vocabulary {
        extraction["vocabularies"] = json!([vocabulary]);
    }
    extraction
}

/// The record a field holds, itself or as an array's items.
fn record_of(field: &Field) -> Option<&'static [Field]> {
    match field.field_type {
        FieldType::Record(record) | FieldType::Array(&FieldType::Record(record)) => Some(record.fields),
        _ => None,
    }
}

/// `data` with `value` at `trail` (the field names down through records), each record's other required fields valid.
fn nested_data(fields: &[Field], trail: &[&str], value: &Value) -> Value {
    let (name, rest) = trail.split_first().unwrap();
    let field = fields.iter().find(|field| field.name == *name).unwrap();
    let inner = match record_of(field) {
        Some(record) if !rest.is_empty() => {
            let mut object = valid_fields(record);
            object
                .as_object_mut()
                .unwrap()
                .extend(nested_data(record, rest, value).as_object().unwrap().clone());
            if matches!(field.field_type, FieldType::Array(_)) {
                json!([object])
            } else {
                object
            }
        }
        _ => value.clone(),
    };
    json!({(*name): inner})
}

/// The field at `trail`.
fn field_at(fields: &'static [Field], trail: &[&str]) -> &'static Field {
    let (name, rest) = trail.split_first().unwrap();
    let field = fields.iter().find(|field| field.name == *name).unwrap();
    if rest.is_empty() {
        field
    } else {
        field_at(record_of(field).unwrap(), rest)
    }
}

/// A case for each wrong value of each field, down through records and arrays of records.
fn field_cases(
    cases: &mut Vec<(String, Value)>,
    prefix: &str,
    root: &'static [Field],
    trail: &[&str],
    fields: &[Field],
    build: &dyn Fn(Value) -> Value,
) {
    for field in fields {
        let mut trail = trail.to_vec();
        trail.push(field.name);
        for (index, wrong) in wrong_values().iter().enumerate() {
            cases.push((
                format!("{prefix}/{}/{index}", trail.join(".")),
                build(nested_data(root, &trail, wrong)),
            ));
        }
        let record = match field.field_type {
            FieldType::Record(record) | FieldType::Array(&FieldType::Record(record)) => Some(record),
            _ => None,
        };
        if let Some(record) = record {
            field_cases(cases, prefix, root, &trail, record.fields, build);
            let mut object = valid_fields(record.fields);
            object["~k/"] = json!(1);
            let holder = field_at(root, &trail);
            let value = if matches!(holder.field_type, FieldType::Array(_)) {
                json!([object])
            } else {
                object
            };
            cases.push((
                format!("{prefix}/{}/unknown", trail.join(".")),
                build(nested_data(root, &trail, &value)),
            ));
        }
    }
}

fn digest(extraction: Value) -> Value {
    json!({"version": 0, "operation": "digest", "extraction": extraction})
}

fn graph(entities: Value, relationships: Value) -> Value {
    json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities, "relationships": relationships})
}

fn cases() -> Vec<(String, Value)> {
    let mut cases = Vec::new();
    for (index, rule) in DATA_RULES.iter().enumerate() {
        let kind = rule.kinds.and_then(|kinds| kinds.first()).copied().unwrap_or("thing");
        let prefix = format!("data/{index}/{}/{}/{kind}", rule.schema, rule.collection);
        let build = |data: Value| digest(extraction(rule.schema, rule.vocabulary, rule.collection, kind, data));
        cases.push((format!("{prefix}/valid"), build(json!({}))));
        field_cases(&mut cases, &prefix, rule.fields, &[], rule.fields, &build);
    }
    let deep = (0..52).fold(json!(1), |inner, level| {
        if level % 2 == 0 {
            json!([inner])
        } else {
            json!({format!("k~/{level}"): inner})
        }
    });
    let entity = |extra: Value| {
        let mut item = json!({"id": "e", "kind": "entity", "label": "e"});
        item.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        item
    };
    for (id, value) in [
        (
            "depth/data",
            graph(json!([entity(json!({"data": {"a/b": deep.clone()}}))]), json!([])),
        ),
        ("depth/metadata", {
            let mut extraction = graph(json!([]), json!([]));
            extraction["metadata"] = json!({"m~": deep.clone()});
            extraction
        }),
        (
            "unsafe/data-array",
            graph(
                json!([entity(json!({"data": {"x~y": [0, {"z/": 9_007_199_254_740_993_u64}]}}))]),
                json!([]),
            ),
        ),
        (
            "unsafe/data-negative",
            graph(json!([entity(json!({"data": {"n": [[-9_007_199_254_740_993_i64]]}}))]), json!([])),
        ),
        ("unsafe/metadata", {
            let mut extraction = graph(json!([]), json!([]));
            extraction["metadata"] = json!({"m": [{"k/": 9_007_199_254_740_993_u64}]});
            extraction
        }),
        (
            "evidence/line-zero",
            graph(
                json!([entity(
                    json!({"evidence": [{"kind": "source", "source": "a", "location": {"line": 0}}]})
                )]),
                json!([]),
            ),
        ),
        (
            "evidence/misplaced-line",
            graph(
                json!([entity(
                    json!({"evidence": [{"kind": "source", "source": "a"}, {"kind": "source", "source": "b", "line": 3}]})
                )]),
                json!([]),
            ),
        ),
        (
            "evidence/unknown",
            graph(
                json!([entity(json!({"evidence": [{"kind": "source", "source": "a", "~x/": 1}]}))]),
                json!([]),
            ),
        ),
        (
            "evidence/blank-source",
            graph(json!([entity(json!({"evidence": [{"kind": "source", "source": " "}]}))]), json!([])),
        ),
        (
            "evidence/column",
            graph(
                json!([entity(
                    json!({"evidence": [{"kind": "k", "source": "s", "location": {"line": 1, "column": 1.5}}]})
                )]),
                json!([]),
            ),
        ),
        ("item/unknown-field", graph(json!([entity(json!({"a~/b": 1}))]), json!([]))),
        (
            "item/previous-duplicate",
            graph(json!([entity(json!({"previousIds": ["p", "p"]}))]), json!([])),
        ),
        ("item/blank-kind", graph(json!([{"id": "e", "kind": "", "label": "e"}]), json!([]))),
        ("item/data-not-object", graph(json!([entity(json!({"data": [1]}))]), json!([]))),
        ("item/confidence", graph(json!([entity(json!({"confidence": "sure"}))]), json!([]))),
        (
            "ids/duplicate-entity",
            graph(json!([entity(json!({})), entity(json!({}))]), json!([])),
        ),
        (
            "ids/duplicate-across",
            graph(
                json!([entity(json!({}))]),
                json!([{"id": "e", "kind": "k", "label": "l", "from": "e", "to": "e"}]),
            ),
        ),
        (
            "ids/missing-endpoint",
            graph(
                json!([entity(json!({}))]),
                json!([{"id": "r", "kind": "k", "label": "l", "from": "e", "to": "gone"}]),
            ),
        ),
        (
            "ids/claimed-twice",
            graph(
                json!([entity(json!({"previousIds": ["old"]})), {"id": "f", "kind": "k", "label": "f", "previousIds": ["old"]}]),
                json!([]),
            ),
        ),
        (
            "ids/claims-current",
            graph(
                json!([entity(json!({"previousIds": ["f"]})), {"id": "f", "kind": "k", "label": "f"}]),
                json!([]),
            ),
        ),
        ("dag/cycle", {
            let mut extraction = graph(
                json!([entity(json!({})), {"id": "f", "kind": "entity", "label": "f"}]),
                json!([{"id": "r1", "kind": "k", "label": "l", "from": "e", "to": "f"}, {"id": "r2", "kind": "k", "label": "l", "from": "f", "to": "e"}]),
            );
            extraction["schema"] = json!("dag/v0");
            extraction
        }),
        (
            "valid/escaped-keys",
            graph(
                json!([entity(
                    json!({"data": {"a/b": {"~": [1, 2.5, {"c~1": null}]}}, "evidence": [{"kind": "k", "source": "s", "location": {"line": 2, "column": 3}}], "previousIds": ["p"]})
                )]),
                json!([]),
            ),
        ),
    ] {
        cases.push((id.to_owned(), digest(value)));
    }
    cases
}

/// A response as the snapshot holds it: each diagnostic's code, path and message, or a valid extraction's digest.
fn summary(response: &Value) -> Value {
    if response["ok"] == true {
        response["result"]["digest"].clone()
    } else {
        let diagnostics = response["diagnostics"].as_array().unwrap();
        diagnostics.iter().map(|d| json!([d["code"], d["path"], d["message"]])).collect()
    }
}

/// The snapshot as written: one case per line, so a change shows as the lines it changes.
fn render(cases: &BTreeMap<String, Value>) -> String {
    let lines: Vec<String> = cases
        .iter()
        .map(|(id, value)| format!("  {}: {value}", Value::from(id.as_str())))
        .collect();
    format!("{{\n{}\n}}\n", lines.join(",\n"))
}

#[test]
fn every_diagnostic_matches_the_snapshot() {
    let actual: BTreeMap<String, Value> = cases()
        .into_iter()
        .map(|(id, request)| {
            let response = handle(serde_json::to_string(&request).unwrap().as_bytes());
            (id, summary(&response))
        })
        .collect();
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        std::fs::write(SNAPSHOT, render(&actual)).unwrap();
    }
    let expected: BTreeMap<String, Value> = serde_json::from_str(
        &std::fs::read_to_string(SNAPSHOT).unwrap_or_else(|error| panic!("{SNAPSHOT}: {error}; set PROJECTIONS_UPDATE_GOLDEN=1")),
    )
    .unwrap();
    assert_eq!(actual.keys().collect::<Vec<_>>(), expected.keys().collect::<Vec<_>>());
    for (id, response) in &actual {
        assert_eq!(response, &expected[id], "{id}");
    }
    // The corpus reaches the readers under test: it fails in each of them.
    let failures = actual.values().filter(|response| response.is_array()).count();
    assert!(failures > 400, "{failures}");
}
