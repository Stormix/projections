//! Go request flows: the one test the extractor's end-to-end cases (packages/extractors/go-request-flows/tests/cases,
//! which `npm run tools -- test extractor-cases` runs) can't express, because it edits the extractions before it compares
//! them, as a team's own pass would.

use serde_json::{Value, json};

use crate::common::{Scratch, collect, compare, copy, definition, fixtures, items, selected, tool};

fn enabled() -> bool {
    selected(&["PROJECTIONS_NATIVE_ECOSYSTEMS", "PROJECTIONS_NATIVE_GO"])
}

/// The extraction of the fixture module at `module` (below `tests/fixtures`), copied with the stand-in modules its
/// `go.mod` replaces the router and client libraries with, so it loads offline.
fn extract(module: &str) -> Value {
    let scratch = Scratch::new();
    copy(&fixtures("go-request-flows"), &scratch.0.join("fixtures"), &[]);
    let root = scratch.0.join("fixtures").join(module);
    let inputs = json!({"goPath": tool("PROJECTIONS_GO", "go")});
    let execution = json!({"timeoutMs": 300000, "environment": ["HOME", "GOCACHE", "GOMODCACHE"], "network": false});
    collect(&root, &definition("go-request-flows", inputs, execution), true).unwrap()
}

fn find<'a>(extraction: &'a Value, collection: &str, id: &str) -> Option<&'a Value> {
    items(extraction, collection).iter().find(|item| item["id"] == id)
}

/// A shared helper gains a write: the comparison shows the helper and one relationship, not a path per route.
#[test]
fn native_go_request_flows_a_shared_helpers_new_write_is_one_changed_relationship() {
    if !enabled() {
        return;
    }
    let mut before = extract("shared/before");
    let mut after = extract("shared/after");
    let audit = "func:(*example.com/notes/notes.Handler).audit";
    // A custom pass can track line counts as volatile without hiding the implementation edit.
    for (extraction, lines) in [(&mut before, 3), (&mut after, 4)] {
        extraction["volatile"] = json!([{"kinds": ["function"], "path": "/data/lines"}]);
        let helper = extraction["entities"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|entity| entity["id"] == audit)
            .unwrap();
        helper["data"]["lines"] = json!(lines);
    }
    // Three routes reach the helper, which is drawn once, called from each handler.
    for handler in ["create", "update", "remove"] {
        let id = format!("calls:func:(*example.com/notes/notes.Handler).{handler}->{audit}");
        assert!(find(&before, "relationships", &id).is_some(), "{id}");
    }
    let comparison = compare(&before, &after);
    let changes: Vec<(String, String, Vec<Value>)> = comparison["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|change| {
            (
                change["collection"].as_str().unwrap().to_owned(),
                change["status"].as_str().unwrap().to_owned(),
                change["after"].as_array().unwrap().clone(),
            )
        })
        .collect();
    assert_eq!(
        changes,
        [
            ("entities".to_owned(), "modified".to_owned(), vec![json!(audit)]),
            (
                "relationships".to_owned(),
                "added".to_owned(),
                vec![json!(format!("writes:{audit}->sink:database:sql-database"))]
            )
        ]
    );
    // What the routes reach is derived, so it moves with that one relationship.
    for route in ["POST /notes", "PUT /notes/{id}", "DELETE /notes/{id}"] {
        assert_eq!(
            after["metadata"]["reaches"][format!("route:{route}")],
            json!(["SQL database"]),
            "{route}"
        );
    }
}
