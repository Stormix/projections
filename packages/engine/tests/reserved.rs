//! The Engine reads reserved forms literally: a key an SDK's writer escaped
//! (`~exactNumber`) is the key a volatile path, spread or basis names, spelled
//! as an RFC 6901 pointer spells `~` (`~0exactNumber`).

use projections_engine::normalize;
use projections_engine::volatility::vary;
use serde_json::{Value, json};

fn extraction(data: Value, volatile: Value) -> Value {
    json!({"protocolVersion": 0, "schema": "graph/v0", "entities": [{"id": "a", "kind": "test", "label": "a", "data": data}],
        "relationships": [], "volatile": volatile})
}

#[test]
fn a_volatile_path_names_an_escaped_key_as_written() {
    let run = |path: &str, value: f64| {
        extraction(
            json!({"value": {"~exactNumber": value}}),
            json!([{"path": path, "tolerance": {"absolute": 50}}]),
        )
    };
    let written = "/data/value/~0exactNumber";
    let variation = vary(&run(written, 100.0), &run(written, 120.0)).unwrap();
    assert_eq!(variation.within.len(), 1, "{variation:?}");
    // The key the extractor meant before its writer escaped it isn't there.
    let logical = "/data/value/exactNumber";
    let variation = vary(&run(logical, 100.0), &run(logical, 120.0)).unwrap();
    assert!(variation.within.is_empty(), "{variation:?}");
    assert_eq!(variation.beyond[0].reason, "Not declared volatile", "{variation:?}");
}

#[test]
fn an_escaped_basis_part_is_not_a_part_name() {
    let declaration = json!([{"path": "/data/summary", "generated": true, "basis": "/data/summaryBasis"}]);
    let escaped = extraction(
        json!({"summary": "Sums", "summaryBasis": {"~exactNumber": "sha256:x"}}),
        declaration,
    );
    let failure = normalize(&escaped, "").unwrap_err();
    assert!(failure[0].path.ends_with("/summaryBasis/~0exactNumber"), "{failure:?}");
}
