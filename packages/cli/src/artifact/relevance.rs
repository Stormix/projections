//! A definition's project globs: `relevance`, soft hints naming the files whose changes may change what it shows, which a
//! sweep samples by; and `configuration`, the files that shape what its extractor produces without being what it
//! describes, whose digests each extraction records. Neither changes extractions.

use anyhow::{Context, Result, ensure};
use serde_json::Value;

use super::text;

/// The most globs a definition's `relevance` lists.
const MAX_RELEVANCE: usize = 100;
/// The most globs a definition's `configuration` lists.
const MAX_CONFIGURATION: usize = 32;
/// The longest glob either lists, in characters, as their schemas count them.
const MAX_GLOB_LENGTH: usize = 1_024;

/// `relevance`: 1–100 distinct globs relative to the project, in their declared order, naming the files whose changes
/// may change what the projection shows. Leading `../` segments reach beyond a nested project; no other `.` or `..`
/// segments.
pub fn relevance_hints(value: &Value) -> Result<Value> {
    project_globs(value, "relevance", MAX_RELEVANCE)
}

/// `configuration`: 1–32 distinct globs relative to the project, in their declared order, naming the repository files
/// that configure what the extractor produces, such as an OpenRewrite recipe. Shaped like `relevance`.
pub fn configuration_globs(value: &Value) -> Result<Value> {
    project_globs(value, "configuration", MAX_CONFIGURATION)
}

/// Copies a definition's project glob fields, `relevance` and `configuration`, into its normalized `result`, each
/// checked.
pub fn project_glob_fields(definition: &Value, result: &mut Value) -> Result<()> {
    for (field, globs) in [
        ("relevance", relevance_hints as fn(&Value) -> Result<Value>),
        ("configuration", configuration_globs),
    ] {
        if let Some(value) = definition.get(field) {
            result[field] = globs(value)?;
        }
    }
    Ok(())
}

/// `field`: 1 to `max` distinct globs relative to the project.
fn project_globs(value: &Value, field: &str, max: usize) -> Result<Value> {
    let globs = value.as_array().with_context(|| format!("{field} must be an array of globs"))?;
    ensure!((1..=max).contains(&globs.len()), "{field} lists 1-{max} globs");
    let mut seen = std::collections::BTreeSet::new();
    for glob in globs {
        let glob = text(glob, &format!("{field}[]"))?;
        let mut parts = glob.split('/').skip_while(|part| *part == "..").peekable();
        ensure!(
            glob.chars().count() <= MAX_GLOB_LENGTH
                && !glob.starts_with('/')
                && !glob.contains(['\\', '\0'])
                && parts.peek().is_some()
                && parts.all(|part| !part.is_empty() && part != "." && part != ".."),
            "{field} holds globs relative to the project (leading `../` leaves it): {glob}"
        );
        projections_extractor_sdk::runner_globs::glob(glob).with_context(|| format!("{field} has an invalid glob {glob}"))?;
        ensure!(seen.insert(glob), "{field} lists {glob} twice");
    }
    Ok(value.clone())
}

#[cfg(test)]
mod tests {
    use super::{configuration_globs, relevance_hints};
    use serde_json::json;

    #[test]
    fn a_glob_is_bounded_in_characters_as_its_schema_is() {
        let unicode = format!("{}*.json", "設定/".repeat(180));
        assert!(unicode.len() > 1_024 && unicode.chars().count() <= 1_024);
        assert!(configuration_globs(&json!([unicode])).is_ok());
        assert!(configuration_globs(&json!(["a".repeat(1_025)])).is_err());
    }

    #[test]
    fn a_definition_declares_no_glob_whose_alternatives_nest_too_deep() {
        let nested = |depth: usize| json!([format!("{}x{}", "{a,".repeat(depth), "}".repeat(depth))]);
        let deepest = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH);
        let past = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH + 1);
        let fields: [fn(&serde_json::Value) -> anyhow::Result<serde_json::Value>; 4] = [
            relevance_hints,
            configuration_globs,
            crate::artifact::definition::build_outputs,
            crate::artifact::scope,
        ];
        for field in fields {
            assert!(field(&deepest).is_ok());
            assert!(field(&past).is_err());
        }
    }
}
