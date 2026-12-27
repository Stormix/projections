//! A pre-exported snapshot's exact numbers ("Exact numbers" in the extractions contract) are written as the snapshot's
//! writer wrote them, never escaped as real objects; a real object escaped there stays escaped once. No `dotnet` runs.

use projections_extractor_efcore_schema::collect;
use projections_extractor_sdk::testing;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

#[test]
fn a_snapshots_exact_numbers_are_written_as_it_wrote_them() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/efcore-schema-snapshot")
        .join(std::process::id().to_string());
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/schema.json");
    let mut snapshot: Value = serde_json::from_str(&fs::read_to_string(fixture).unwrap()).unwrap();
    let entity = snapshot["entities"].as_array_mut().unwrap().first_mut().unwrap();
    let id = entity["id"].clone();
    entity["data"]["limit"] = json!({"exactNumber": "9223372036854775807"});
    entity["data"]["note"] = json!({"~exactNumber": "12"});
    fs::write(root.join("schema.json"), serde_json::to_vec(&snapshot).unwrap()).unwrap();
    let definition = json!({"id": "schema", "extractor": "efcore-schema", "inputs": {"snapshot": "schema.json"}});
    let extraction = testing::extract(&testing::context(&root, definition), collect).unwrap();
    let read = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap();
    assert_eq!(read["data"]["limit"], json!({"exactNumber": "9223372036854775807"}));
    assert_eq!(read["data"]["note"], json!({"~exactNumber": "12"}));
    fs::remove_dir_all(&root).unwrap();
}
