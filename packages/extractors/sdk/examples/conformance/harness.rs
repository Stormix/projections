//! The extension conformance harness's families: `preservation` and `well-formed`.

use anyhow::Result;
use projections_extractor_sdk::testing;
use serde_json::{Value, json};

/// A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time).
pub fn preservation(case: &Value) -> Result<Value> {
    let mut runs = 0;
    let composition = testing::compose(
        || Ok(case["builtIn"].clone()),
        || {
            runs += 1;
            Ok(match case.get("again") {
                Some(again) if runs > 1 => again.clone(),
                _ => case["extended"].clone(),
            })
        },
    )?;
    Ok(json!({"added": composition.added}))
}

/// A well-formed case: the harness over one extraction, as the built-in's and the extension's alike.
pub fn well_formed(case: &Value) -> Result<Value> {
    let extraction = &case["extraction"];
    testing::compose(|| Ok(extraction.clone()), || Ok(extraction.clone()))?;
    Ok(json!({"wellFormed": true}))
}
