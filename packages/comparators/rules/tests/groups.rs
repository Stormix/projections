//! `groups`: a file tightens the default groups of identical changes, never
//! loosens them.

use projections_comparator_rules::Comparator;
use serde_json::{Value, json};

/// Eight routes, four public and four admin, and a middleware.
fn routes(calls: &[(&str, Value)]) -> Value {
    let mut entities = vec![json!({"id": "auth", "kind": "middleware", "label": "requireAuth"})];
    for audience in ["public", "admin"] {
        for index in 0..4 {
            let id = format!("route:{audience}:{index}");
            entities.push(json!({"id": id, "kind": "route", "label": id}));
        }
    }
    let relationships: Vec<Value> = calls
        .iter()
        .map(|(route, data)| json!({"id": format!("calls:{route}"), "kind": "calls", "from": format!("route:{route}"), "to": "auth", "data": data}))
        .collect();
    json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities, "relationships": relationships})
}

/// Every route gains the same call.
fn every_route_calls() -> (Value, Value) {
    let calls: Vec<(String, Value)> = ["public", "admin"]
        .iter()
        .flat_map(|audience| (0..4).map(move |index| (format!("{audience}:{index}"), json!({"ms": 1000}))))
        .collect();
    let calls: Vec<(&str, Value)> = calls.iter().map(|(route, data)| (route.as_str(), data.clone())).collect();
    (routes(&[]), routes(&calls))
}

fn compare(rules: &str, (before, after): &(Value, Value)) -> Result<Value, String> {
    let text = format!("format: projections.comparator\nversion: 0\n{rules}");
    let comparator = Comparator::from_yaml(&text).map_err(|failure| format!("{failure:?}"))?;
    comparator
        .compare(before, after, &json!({}))
        .map_err(|failure| format!("{failure:?}"))
}

/// Each group's members, and its summary when it has one.
fn groups(comparison: &Value) -> Vec<(Vec<String>, Option<String>)> {
    comparison["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| {
            let members = serde_json::from_value(group["changes"].clone()).unwrap();
            (members, group["summary"].as_str().map(str::to_owned))
        })
        .collect()
}

fn calls(audience: &str) -> Vec<String> {
    (0..4).map(|index| format!("calls:{audience}:{index}")).collect()
}

#[test]
fn without_a_groups_section_the_groups_are_the_default_comparators() {
    let pair = every_route_calls();
    let comparison = compare("", &pair).unwrap();
    let all: Vec<String> = calls("admin").into_iter().chain(calls("public")).collect();
    assert_eq!(groups(&comparison), [(all, None)]);
    let default = projections_comparator_default::compare(&pair.0, &pair.1, &json!({})).unwrap();
    assert_eq!(comparison["groups"], default["groups"]);
    // The baseline the rules read has them too.
    let counted = compare("metadata:\n  values:\n    groups: size(baseline.groups[0].changes)\n", &pair).unwrap();
    assert_eq!(counted["metadata"]["groups"], json!(8));
}

#[test]
fn a_key_splits_a_default_group() {
    let comparison = compare("groups:\n  key: change.id.split(':')[1]\n", &every_route_calls()).unwrap();
    assert_eq!(groups(&comparison), [(calls("admin"), None), (calls("public"), None)]);
}

#[test]
fn where_keeps_changes_apart() {
    let rules = "classify:\n  annotation: \"change.id.contains('admin') ? 'admin' : 'public'\"\ngroups:\n  where: annotation != 'admin'\n";
    let comparison = compare(rules, &every_route_calls()).unwrap();
    assert_eq!(groups(&comparison), [(calls("public"), None)]);
    let none = compare("groups:\n  where: 'false'\n", &every_route_calls()).unwrap();
    assert_eq!(none["groups"], json!([]));
}

#[test]
fn a_summary_says_what_a_groups_members_share() {
    let rules = "groups:
  variables:
    - name: noun
      expression: \"'routes'\"
  key: change.id.split(':')[1]
  summary: \"'Requires auth on ' + string(size(members)) + ' ' + members[0].id.split(':')[1] + ' ' + variables.noun\"
";
    let comparison = compare(rules, &every_route_calls()).unwrap();
    assert_eq!(
        groups(&comparison),
        [
            (calls("admin"), Some("Requires auth on 4 admin routes".to_owned())),
            (calls("public"), Some("Requires auth on 4 public routes".to_owned()))
        ]
    );
}

#[test]
fn a_null_summary_leaves_a_group_without_one() {
    let rules = "groups:\n  key: change.id.split(':')[1]\n  summary: \"members[0].id.contains('admin') ? 'Admin routes' : null\"\n";
    let comparison = compare(rules, &every_route_calls()).unwrap();
    assert_eq!(
        groups(&comparison),
        [(calls("admin"), Some("Admin routes".to_owned())), (calls("public"), None)]
    );
}

#[test]
fn a_key_never_groups_changes_the_default_rule_keeps_apart() {
    // Four calls, each with its own timeout: alike only to a key that ignores what changed.
    let calls: Vec<(String, Value)> = (0..4).map(|index| (format!("public:{index}"), json!({"ms": index}))).collect();
    let calls: Vec<(&str, Value)> = calls.iter().map(|(route, data)| (route.as_str(), data.clone())).collect();
    let comparison = compare("groups:\n  where: 'true'\n  key: \"'same'\"\n", &(routes(&[]), routes(&calls))).unwrap();
    assert_eq!(comparison["groups"], json!([]));
}

#[test]
fn groups_expressions_are_checked_when_the_file_loads() {
    for (section, message) in [
        ("  where: \"'yes'\"\n", "Expected a bool, not string"),
        ("  summary: size(members)\n", "Expected a string, not int"),
        ("  key: members\n", "`members`"),
        ("  summary: change.id\n", "`change`"),
    ] {
        let error = compare(&format!("groups:\n{section}"), &every_route_calls()).unwrap_err();
        assert!(error.contains(message), "{section}: {error}");
    }
    assert!(
        compare("groups:\n  order: x\n", &every_route_calls())
            .unwrap_err()
            .contains("/groups/order")
    );
}

#[test]
fn the_documented_example_says_what_a_group_shares() {
    let rules = "classify:
  annotation: \"item.kind == 'route' ? 'route' : 'other'\"
groups:
  key: annotation
  summary: \"'%d %s changes'.format([size(members), annotations[members[0].id]])\"
";
    let comparison = compare(rules, &every_route_calls()).unwrap();
    let all: Vec<String> = calls("admin").into_iter().chain(calls("public")).collect();
    assert_eq!(groups(&comparison), [(all, Some("8 other changes".to_owned()))]);
}

#[test]
fn coverage_counts_the_groups_expressions() {
    let text = "format: projections.comparator
version: 0
groups:
  where: \"change.status == 'added'\"
  key: change.id.split(':')[1]
  summary: \"'calls'\"
";
    let comparator = Comparator::with_coverage(text).unwrap();
    let (before, after) = every_route_calls();
    comparator.compare(&before, &after, &json!({})).unwrap();
    let coverage = comparator.coverage().unwrap();
    let count = |path: &str| {
        coverage["expressions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["path"] == path)
            .map(|entry| entry["count"].as_u64().unwrap())
    };
    // Each of the eight calls, then each of the two groups.
    assert_eq!(
        [count("/groups/where"), count("/groups/key"), count("/groups/summary")],
        [Some(8), Some(8), Some(2)]
    );
}

#[test]
fn a_groups_condition_is_a_bool_and_a_summary_a_string_at_run_time() {
    let compare = |rules: &str, options: Value| {
        let comparator = Comparator::from_yaml(&format!("format: projections.comparator\nversion: 0\n{rules}")).unwrap();
        let (before, after) = every_route_calls();
        comparator
            .compare(&before, &after, &options)
            .map_err(|failure| format!("{failure:?}"))
    };
    let error = compare("groups:\n  where: options.where\n", json!({"where": "yes"})).unwrap_err();
    assert!(error.contains("Expected a bool"), "{error}");
    let error = compare("groups:\n  summary: options.summary\n", json!({"summary": 1})).unwrap_err();
    assert!(error.contains("Expected a string or null summary for group"), "{error}");
    let comparison = compare("groups:\n  summary: options.summary\n", json!({"summary": "shared"})).unwrap();
    assert!(groups(&comparison).iter().all(|(_, summary)| summary.as_deref() == Some("shared")));
}
