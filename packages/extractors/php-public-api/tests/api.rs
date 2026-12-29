//! What php-public-api declares, and the api renderer's PHP scenario, which is this extractor's output for the
//! `ledgerkit` package's two releases, as the runner normalizes them.

use projections_extractor_php_public_api::{collect, programs, requires_trust};
use projections_extractor_sdk::{normalize_extraction, testing};
use serde_json::json;
use std::path::Path;

mod common;

#[test]
fn the_api_renderer_scenario_is_this_extractors_output() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/ledgerkit");
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/api/fixtures");
    for (revision, name) in [("v1", "php-before.json"), ("v2", "php-after.json")] {
        let cx = common::context(&projections_extractor_sdk::canonical(&fixtures.join(revision)).unwrap(), json!({}));
        let extraction = normalize_extraction(&testing::extract(&cx, collect).unwrap()).unwrap();
        testing::golden(&renderer.join(name), &extraction);
    }
}

#[test]
fn it_runs_the_machines_php_and_needs_no_trust() {
    let named: Vec<String> = programs(&json!({})).into_iter().map(|program| program.program).collect();
    assert_eq!(named, ["php"]);
    assert!(!requires_trust(&json!({"root": "packages/kit"})));
}
