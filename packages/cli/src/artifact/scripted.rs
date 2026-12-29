//! A definition's `extractor` that composes a built-in with a Starlark script (experimental).

use anyhow::Result;
use serde_json::{Value, json};

use super::FieldError;
use super::definition::sources;
use super::values::{fields, repository_path, text};

/// Where Starlark scripts that compose a built-in are documented (experimental).
pub const SCRIPT_DOCS: &str = concat!(crate::docs_base!(), "docs/guides/starlark-scripts.md");

/// The definition `value`'s normalized `extractor`: [`normalized`] when it composes a built-in with a script (it names
/// one or the other), else what `other` makes of the definition.
pub(super) fn normalized_or(value: &Value, other: fn(&Value) -> Result<Value>) -> Result<Value> {
    let extractor = &value["extractor"];
    if extractor.get("script").is_some() || extractor.get("builtin").is_some() {
        normalized(extractor)
    } else {
        other(value)
    }
}

/// The script among a definition's sources, when `components` includes its extractor: it's the extractor's code, so
/// the definition digest covers it and a definition from another revision brings it.
pub(super) fn script_source<'a>(definition: &'a Value, components: &[&str]) -> Option<&'a Value> {
    if components.contains(&"extractor") {
        definition["extractor"].get("script")
    } else {
        None
    }
}

/// A definition's `extractor` that composes a built-in with a Starlark script (experimental): `builtin`, which must offer
/// scripts, and `script`, a path in the project, with any other `sources` it declares.
pub(super) fn normalized(extractor: &Value) -> Result<Value> {
    fields(extractor, &["builtin", "script", "sources"], "extractor")?;
    let builtin = text(&extractor["builtin"], "extractor.builtin")?;
    if crate::extractors::script_module(builtin).is_none() {
        let offering: Vec<&str> = crate::extractors::scripted().collect();
        return Err(FieldError {
            pointer: "/extractor/builtin".to_owned(),
            message: format!(
                "`{builtin}` doesn't offer Starlark scripts (an experiment); these do: {}. Name one, or write a custom extractor. See {SCRIPT_DOCS}",
                offering.join(", ")
            ),
        }
        .into());
    }
    let script = repository_path(&extractor["script"], "extractor.script")?;
    let mut normalized = json!({"builtin": builtin, "script": script});
    sources(extractor, &mut normalized, "extractor")?;
    Ok(normalized)
}
