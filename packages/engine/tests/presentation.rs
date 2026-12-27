//! Presentation data (decision 0074): an extraction's own `presentation`
//! fields, read and normalized, never a change on a matched pair when both
//! sides declare them, still in the digest and still compared by reruns.
//! `api/v0`'s `written` is the field a schema marks.

mod common;

use common::{assessed, declarations_of, varied_between};
use projections_engine::volatility::vary;
use projections_engine::{canonicalize, normalize, validate_comparison};
use serde_json::{Value, json};

fn extraction(entities: Value, presentation: Value) -> Value {
    json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities,
        "relationships": [], "presentation": presentation})
}

fn normalized(entities: Value, presentation: Value) -> Value {
    normalize(&extraction(entities, presentation), "").unwrap()
}

fn rejected(presentation: Value, volatile: Value) -> (String, String) {
    let mut value = extraction(json!([]), presentation);
    value["volatile"] = volatile;
    let failure = normalize(&value, "").unwrap_err();
    (failure[0].code.clone(), failure[0].path.clone())
}

fn service(display: Option<&str>, port: i64) -> Value {
    let mut data = json!({"port": port});
    if let Some(display) = display {
        data["display"] = json!(display);
    }
    json!({"id": "s", "kind": "service", "label": "s", "data": data})
}

fn display() -> Value {
    json!([{"field": "display"}])
}

#[test]
fn declarations_are_validated() {
    for (presentation, volatile, expected) in [
        (json!({}), json!([]), ("invalid-type", "/presentation")),
        (
            json!([{"path": "/data/display"}]),
            json!([]),
            ("unknown-field", "/presentation/0/path"),
        ),
        (json!([{}]), json!([]), ("invalid-type", "/presentation/0/field")),
        (json!([{"field": " "}]), json!([]), ("invalid-type", "/presentation/0/field")),
        (
            json!([{"field": "a", "kinds": []}]),
            json!([]),
            ("invalid-type", "/presentation/0/kinds"),
        ),
        (
            json!([{"field": "a", "collection": "items"}]),
            json!([]),
            ("invalid-type", "/presentation/0/collection"),
        ),
        (
            json!([{"field": "a"}, {"field": "a"}]),
            json!([]),
            ("duplicate-presentation", "/presentation/1"),
        ),
        (
            display(),
            json!([{"path": "/data/display"}]),
            ("presentation-volatile", "/presentation/0/field"),
        ),
    ] {
        let (code, path) = rejected(presentation.clone(), volatile);
        assert_eq!((code.as_str(), path.as_str()), expected, "{presentation}");
    }
}

#[test]
fn declarations_normalize_and_count_in_the_digest() {
    let written = normalized(
        json!([]),
        json!([{"field": "b", "kinds": ["z", "a"]}, {"field": "a", "collection": "relationships"}, {"field": "a"}]),
    );
    assert_eq!(
        written["presentation"],
        json!([
            {"collection": "entities", "field": "a"},
            {"collection": "entities", "field": "b", "kinds": ["a", "z"]},
            {"collection": "relationships", "field": "a"}
        ])
    );
    assert!(normalized(json!([]), json!([])).get("presentation").is_none());
    let plain = normalized(json!([service(Some("S :80"), 80)]), json!([]));
    let declared = normalized(json!([service(Some("S :80"), 80)]), display());
    assert_ne!(canonicalize(&plain).unwrap().1, canonicalize(&declared).unwrap().1);
    // A presentation value is part of the extraction's identity.
    let reworded = normalized(json!([service(Some("S on 80"), 80)]), display());
    assert_ne!(canonicalize(&declared).unwrap().1, canonicalize(&reworded).unwrap().1);
}

#[test]
fn a_declared_field_on_a_matched_pair_is_never_a_change() {
    let both = declarations_of(&normalized(json!([]), display()), &normalized(json!([]), display()));
    let assess = |a: Value, b: Value| assessed(&both, &a, &b);
    assert!(assess(service(Some("S :80"), 80), service(Some("S on 80"), 80)).unchanged());
    assert!(assess(service(None, 80), service(Some("S :80"), 80)).unchanged());
    assert!(assess(service(Some("S :80"), 80), service(None, 80)).unchanged());
    let changed = assess(service(Some("S :80"), 80), service(Some("S :81"), 81));
    assert_eq!(changed.residual, vec!["/data/port"]);
    assert!(changed.varied.is_empty(), "presentation is never variation");
    let relationships = json!([{"field": "display", "collection": "relationships"}]);
    let on_links = declarations_of(&normalized(json!([]), relationships.clone()), &normalized(json!([]), relationships));
    let link = |text: &str| json!({"id": "l", "kind": "calls", "label": "", "data": {"display": text}});
    assert!(varied_between(&on_links, "relationships", &link("a"), &link("b")).is_empty());
}

#[test]
fn a_field_only_one_side_declares_is_data() {
    for (before, after) in [(display(), json!([])), (json!([]), display())] {
        let declarations = declarations_of(&normalized(json!([]), before), &normalized(json!([]), after));
        let assessment = assessed(&declarations, &service(Some("S :80"), 80), &service(Some("S on 80"), 80));
        assert_eq!(assessment.residual, vec!["/data/display"]);
    }
}

#[test]
fn a_declaration_applies_to_its_kinds_and_collection() {
    let scoped = |presentation: Value| {
        let declarations = declarations_of(&normalized(json!([]), presentation.clone()), &normalized(json!([]), presentation));
        assessed(&declarations, &service(Some("S :80"), 80), &service(Some("S on 80"), 80)).unchanged()
    };
    assert!(scoped(json!([{"field": "display", "kinds": ["service"]}])));
    assert!(!scoped(json!([{"field": "display", "kinds": ["queue"]}])));
    assert!(!scoped(json!([{"field": "display", "collection": "relationships"}])));
}

fn changes(before: &Value, after: &Value, changes: Value) -> Option<String> {
    let comparison = json!({"protocolVersion": 0, "changes": changes, "steps": []});
    validate_comparison(before, after, &comparison)
        .err()
        .map(|failure| failure[0].code.clone())
}

#[test]
fn a_comparison_omits_a_presentation_only_pair_and_never_calls_it_modified() {
    let before = normalized(json!([service(Some("S :80"), 80)]), display());
    let after = normalized(json!([service(Some("S on 80"), 80)]), display());
    assert_eq!(changes(&before, &after, json!([])), None);
    let modified = json!([{"id": "s", "collection": "entities", "before": ["s"], "after": ["s"],
        "status": "modified", "correspondence": "exact"}]);
    assert_eq!(changes(&before, &after, modified).as_deref(), Some("inconsistent-status"));
    // Undeclared on one side, the same difference is a change a comparison can't hide.
    let undeclared = normalized(json!([service(Some("S on 80"), 80)]), json!([]));
    assert_eq!(changes(&before, &undeclared, json!([])).as_deref(), Some("hidden-change"));
}

#[test]
fn reruns_must_agree_on_presentation() {
    let first = normalized(json!([service(Some("S :80"), 80)]), display());
    assert!(vary(&first, &first).unwrap().reproducible());
    let reworded = vary(&first, &normalized(json!([service(Some("S on 80"), 80)]), display())).unwrap();
    assert_eq!(
        reworded.beyond.iter().map(|beyond| beyond.path.as_str()).collect::<Vec<_>>(),
        ["/data/display"]
    );
    let undeclared = vary(&first, &normalized(json!([service(Some("S :80"), 80)]), json!([]))).unwrap();
    assert_eq!(
        undeclared.beyond.iter().map(|beyond| beyond.path.as_str()).collect::<Vec<_>>(),
        ["/presentation"]
    );
}

#[test]
fn a_field_the_schema_marks_is_the_schemas_and_never_volatile() {
    let api = |presentation: Value, volatile: Value| {
        let value = json!({"protocolVersion": 0, "schema": "api/v0", "entities": [], "relationships": [],
            "presentation": presentation, "volatile": volatile});
        let failure = normalize(&value, "").unwrap_err();
        (failure[0].code.clone(), failure[0].path.clone())
    };
    assert_eq!(
        api(json!([{"field": "written"}]), json!([])),
        ("presentation-schema-field".to_owned(), "/presentation/0/field".to_owned())
    );
    assert_eq!(
        api(json!([]), json!([{"path": "/data/written"}])),
        ("presentation-volatile".to_owned(), "/volatile".to_owned())
    );
}
