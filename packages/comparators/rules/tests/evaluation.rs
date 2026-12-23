//! What a comparison reports when a section's expression evaluates to a
//! value of the wrong type for it, and the limit on a change's context.

use projections_comparator_rules::Comparator;
use serde_json::{Value, json};

fn side(items: &[(&str, &str)]) -> Value {
    let entities: Vec<Value> = items
        .iter()
        .map(|(id, label)| json!({"id": id, "kind": "k", "label": label}))
        .collect();
    json!({"protocolVersion": 0, "schema": "architecture/v0", "entities": entities, "relationships": []})
}

/// Rules read without their positions, so messages are as the code writes them.
fn comparator(body: &str) -> Comparator {
    let rules = projections_comparator_rules::parse(&format!("format: projections.comparator\nversion: 0\n{body}")).unwrap();
    Comparator::new(&rules).unwrap_or_else(|failure| panic!("{failure:?}"))
}

/// Compares `before` (`a`, `b`) with `after` (`a` relabelled, `c`).
fn compare(body: &str, options: Value) -> Result<Value, String> {
    comparator(body)
        .compare(&side(&[("a", "A"), ("b", "B")]), &side(&[("a", "A2"), ("c", "C")]), &options)
        .map_err(|failure| failure[0].to_string())
}

#[test]
fn a_checks_message_and_path_are_strings() {
    let body = "checks:\n  - assert: 'false'\n    message: options.message\n    path: options.path\n";
    assert_eq!(
        compare(body, json!({"message": 1, "path": "/options/x"})).unwrap_err(),
        "rules-evaluation at /checks/0/message: Expected a string (in `options.message`)"
    );
    assert_eq!(
        compare(body, json!({"message": "m", "path": 1})).unwrap_err(),
        "rules-evaluation at /checks/0/path: Expected a string (in `options.path`)"
    );
    assert_eq!(
        compare(body, json!({"message": "m", "path": "/options/x"})).unwrap_err(),
        "invalid-options at /options/x: m"
    );
}

#[test]
fn an_identity_pass_condition_is_a_bool() {
    let body = "identity:\n  - name: label\n    when: options.when\n    key: item.label\n";
    assert_eq!(
        compare(body, json!({"when": "yes"})).unwrap_err(),
        "rules-evaluation at /identity/0/when: Expected a bool, not String (in `options.when`)"
    );
    assert!(compare(body, json!({"when": false})).is_ok());
}

#[test]
fn a_null_identity_key_pairs_nothing() {
    // `b` and `c` share a label; the key pairs them only when it isn't null.
    let compare = |key: &str| {
        comparator(&format!("identity:\n  - name: label\n    key: \"{key}\"\n"))
            .compare(&side(&[("b", "Same")]), &side(&[("c", "Same")]), &json!({}))
            .unwrap()["changes"]
            .as_array()
            .unwrap()
            .len()
    };
    assert_eq!(compare("item.label"), 1);
    assert_eq!(compare("null"), 2);
}

#[test]
fn a_classify_condition_is_a_bool_and_a_summary_a_string() {
    assert_eq!(
        compare("classify:\n  where: options.where\n", json!({"where": 1})).unwrap_err(),
        "rules-evaluation at /classify/where: Expected a bool (in `options.where`)"
    );
    assert_eq!(
        compare("classify:\n  summary: options.summary\n", json!({"summary": 1})).unwrap_err(),
        "rules-evaluation at /classify/summary: Expected a string or null summary for a (in `options.summary`)"
    );
    let summaries = compare("classify:\n  summary: options.summary\n", json!({"summary": null})).unwrap();
    assert!(
        summaries["changes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|change| change.get("summary").is_none())
    );
}

#[test]
fn a_context_rule_needs_a_bool_and_lists_of_ids() {
    let rule = |field: &str, expression: &str| format!("context:\n  - name: rule\n    after: \"[]\"\n    {field}: {expression}\n");
    assert_eq!(
        compare(&rule("where", "options.x"), json!({"x": "yes"})).unwrap_err(),
        "rules-evaluation at /context/0/where: Expected a bool (in `options.x`)"
    );
    assert_eq!(
        compare(&rule("before", "options.x"), json!({"x": "b"})).unwrap_err(),
        "rules-evaluation at /context/0/before: Expected a list of IDs (in `options.x`)"
    );
    assert_eq!(
        compare(&rule("before", "options.x"), json!({"x": ["b", 1]})).unwrap_err(),
        "rules-evaluation at /context/0/before: Expected a list of IDs (in `options.x`)"
    );
}

#[test]
fn a_change_has_at_most_a_thousand_context_ids_in_a_revision() {
    let body = "context:\n  - name: everything\n    where: change.id == 'a'\n    after: after.entities.map(e, e.id)\n";
    // `a` changes; every other entity is new, and in `a`'s context.
    let compare = |others: usize| {
        let mut after = vec![("a".to_owned(), "A2".to_owned())];
        after.extend((0..others).map(|index| (format!("n{index:04}"), "N".to_owned())));
        let after: Vec<(&str, &str)> = after.iter().map(|(id, label)| (id.as_str(), label.as_str())).collect();
        comparator(body)
            .compare(&side(&[("a", "A")]), &side(&after), &json!({}))
            .map_err(|failure| failure[0].to_string())
    };
    let comparison = compare(1000).unwrap();
    let change = comparison["changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|change| change["id"] == "a")
        .unwrap();
    assert_eq!(change["context"]["after"].as_array().unwrap().len(), 1000);
    assert_eq!(
        compare(1001).unwrap_err(),
        "context-limit at /context/0/after: A change has at most 1000 context IDs in each revision; a has more after (in `after.entities.map(e, e.id)`)"
    );
}

/// An item without `data` reads as one with an empty map, however the rules reach it: through `before` and `after`, or
/// through `lookup`.
#[test]
fn an_items_data_is_a_map_however_it_is_read() {
    let body = "metadata:\n  values:\n    sides: \"before.entities.all(e, e.data == {}) && after.entities.all(e, e.data == {})\"\n    \
                lookup: \"lookup.after.entities['c'].data == {}\"\n";
    let comparison = compare(body, json!({})).unwrap();
    assert_eq!(
        (&comparison["metadata"]["sides"], &comparison["metadata"]["lookup"]),
        (&json!(true), &json!(true)),
        "{comparison}"
    );
}
