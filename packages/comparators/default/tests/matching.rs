//! Correspondence edge cases: independent claim groups, claims that name
//! missing or exactly matched items, and change ID collisions.

use projections_comparator_default::compare;
use serde_json::{Value, json};

fn entity(id: &str) -> Value {
    json!({"id": id, "kind": "entity", "label": id})
}

fn claim(id: &str, previous: &[&str]) -> Value {
    let mut value = entity(id);
    value["previousIds"] = json!(previous);
    value
}

fn edge(id: &str, from: &str, to: &str) -> Value {
    json!({"id": id, "kind": "edge", "from": from, "to": to})
}

fn graph(entities: Value, relationships: Value) -> Value {
    json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities, "relationships": relationships})
}

fn changes(before: &Value, after: &Value) -> Value {
    compare(before, after, &json!({})).unwrap()["changes"].clone()
}

fn change(id: &str, before: &[&str], after: &[&str], status: &str, correspondence: &str) -> Value {
    json!({"id": id, "collection": "entities", "before": before, "after": after,
        "status": status, "correspondence": correspondence})
}

#[test]
fn independent_claim_groups_stay_separate() {
    let before = graph(json!([entity("a"), entity("b"), entity("c")]), json!([]));
    let after = graph(
        json!([claim("x", &["a"]), claim("y", &["b"]), claim("z1", &["c"]), claim("z2", &["c"])]),
        json!([]),
    );
    assert_eq!(
        changes(&before, &after),
        json!([
            change("x", &["a"], &["x"], "modified", "declared"),
            change("y", &["b"], &["y"], "modified", "declared"),
            change("z1", &["c"], &["z1", "z2"], "modified", "split"),
        ])
    );
}

#[test]
fn claims_naming_missing_items_are_ignored_in_both_directions() {
    let before = graph(json!([entity("a")]), json!([]));
    let after = graph(json!([claim("x", &["never"])]), json!([]));
    let expected = json!([
        change("a", &["a"], &[], "removed", "none"),
        change("x", &[], &["x"], "added", "none"),
    ]);
    assert_eq!(changes(&before, &after), expected);
    let reverse = json!([
        change("a", &[], &["a"], "added", "none"),
        change("x", &["x"], &[], "removed", "none"),
    ]);
    assert_eq!(changes(&after, &before), reverse);
}

#[test]
fn colliding_change_ids_take_the_next_free_suffix() {
    // Entity changes "x" and "x~1" take their IDs first; the relationship
    // change "x" then skips both.
    let before = graph(json!([entity("a"), entity("x"), entity("x~1")]), json!([]));
    let after = graph(json!([entity("a")]), json!([edge("x", "a", "a")]));
    let ids: Vec<_> = compare(&before, &after, &json!({})).unwrap()["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| change["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids, ["x", "x~1", "x~2"]);
}

#[test]
fn merged_entities_share_one_identity_for_ordering() {
    // b and c merge into m, so d hangs below m (depth 2) while e is at depth 1:
    // removals go leaves first, so d leaves before e.
    let before = graph(
        json!([entity("root"), entity("b"), entity("c"), entity("d"), entity("e")]),
        json!([edge("rb", "root", "b"), edge("cd", "c", "d"), edge("re", "root", "e")]),
    );
    let after = graph(json!([entity("root"), claim("m", &["b", "c"])]), json!([edge("rb", "root", "m")]));
    let comparison = compare(&before, &after, &json!({})).unwrap();
    let steps: Vec<_> = comparison["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| (step["kind"].as_str().unwrap().to_owned(), step["changes"].clone()))
        .collect();
    assert_eq!(
        steps,
        [
            ("remove".to_owned(), json!(["d", "cd"])),
            ("remove".to_owned(), json!(["e", "re"])),
            ("restructure".to_owned(), json!(["m", "rb"])),
        ]
    );
}

/// A copy of `color` as workspace-dependencies writes it: its version, and the
/// IDs it would have beside other copies as `previousIds`.
fn copy(id: &str, version: &str, previous: &[&str]) -> Value {
    json!({"id": id, "kind": "package", "label": "color", "data": {"version": version}, "previousIds": previous})
}

/// An extraction whose projection's `correspondence` the runner applied:
/// `configured` names each item's configured claims, which its `previousIds`
/// hold too.
fn applied(entities: Value, configured: Value) -> Value {
    let mut extraction = graph(entities, json!([]));
    extraction["correspondence"] = configured;
    extraction
}

/// Each change as `(before, after, status, correspondence)`.
fn summary(before: &Value, after: &Value) -> Vec<(Value, Value, String, String)> {
    let text = |change: &Value, key: &str| change[key].as_str().unwrap().to_owned();
    changes(before, after)
        .as_array()
        .unwrap()
        .iter()
        .map(|change| {
            (
                change["before"].clone(),
                change["after"].clone(),
                text(change, "status"),
                text(change, "correspondence"),
            )
        })
        .collect()
}

fn listed(before: &[&str], after: &[&str], status: &str, correspondence: &str) -> (Value, Value, String, String) {
    (json!(before), json!(after), status.to_owned(), correspondence.to_owned())
}

#[test]
fn a_configured_claim_ranks_before_the_extractor_s_so_two_old_items_never_merge() {
    // `correspondence: {"package:color@4": ["package:legacy-color"]}`. Before, color is installed once, and claims the
    // line ID the new color 4 has beside color 5.
    let before = graph(
        json!([
            copy("package:color", "4.1.2", &["package:color@4", "package:color@4.1.2"]),
            {"id": "package:legacy-color", "kind": "package", "label": "legacy-color", "data": {"version": "4.1.2"}},
        ]),
        json!([]),
    );
    let after = applied(
        json!([
            copy("package:color@4", "4.1.2", &["package:color@4.1.2", "package:legacy-color"]),
            copy("package:color@5", "5.0.0", &["package:color@5.0.0"]),
        ]),
        json!({"package:color@4": ["package:legacy-color"]}),
    );
    assert_eq!(
        summary(&before, &after),
        [
            listed(&["package:color"], &[], "removed", "none"),
            listed(&["package:legacy-color"], &["package:color@4"], "modified", "declared"),
            listed(&[], &["package:color@5"], "added", "none"),
        ]
    );
    assert_eq!(
        summary(&after, &before),
        [
            listed(&[], &["package:color"], "added", "none"),
            listed(&["package:color@5"], &[], "removed", "none"),
            listed(&["package:color@4"], &["package:legacy-color"], "modified", "declared"),
        ]
    );
}

#[test]
fn a_configured_claim_that_matches_nothing_leaves_the_extractor_s_claims_to_pair_the_copy() {
    // `correspondence: {"package:color": ["package:legacy-color"]}`, from a rename long ago: color 5 leaves, and color 4
    // keeps the plain ID. Its own claim, not the configured one, pairs it with itself.
    let before = graph(
        json!([
            copy("package:color@4", "4.1.2", &["package:color@4.1.2"]),
            copy("package:color@5", "5.0.0", &["package:color@5.0.0"]),
        ]),
        json!([]),
    );
    let after = applied(
        json!([copy(
            "package:color",
            "4.1.2",
            &["package:color@4", "package:color@4.1.2", "package:legacy-color"]
        )]),
        json!({"package:color": ["package:legacy-color"]}),
    );
    assert_eq!(
        summary(&before, &after),
        [
            listed(&["package:color@4"], &["package:color"], "unchanged", "declared"),
            listed(&["package:color@5"], &[], "removed", "none"),
        ]
    );
    assert_eq!(
        summary(&after, &before),
        [
            listed(&["package:color"], &["package:color@4"], "unchanged", "declared"),
            listed(&[], &["package:color@5"], "added", "none"),
        ]
    );
}

#[test]
fn an_extractor_s_claim_never_joins_two_configured_renames_into_an_ambiguous_group() {
    // Configured: x was a, y was b. The extractor's claim from a to y would join all four into one group.
    let before = graph(json!([claim("a", &["y"]), entity("b")]), json!([]));
    let after = applied(json!([claim("x", &["a"]), claim("y", &["b"])]), json!({"x": ["a"], "y": ["b"]}));
    for (before, after) in [(&before, &after), (&after, &before)] {
        let compared = summary(before, after);
        assert_eq!(compared.len(), 2, "{compared:?}");
        assert!(
            compared.iter().all(|(_, _, _, correspondence)| correspondence == "declared"),
            "{compared:?}"
        );
    }
}
