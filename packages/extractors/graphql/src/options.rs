//! The built-in's inputs, read once from the definition ([`options`]) into the typed [`Options`] a composition is built
//! from: the only module that reads `inputs`, so each stage gets its part when it's created, never while it runs.

use crate::failure::failing;
use anyhow::{Result, anyhow};
use projections_extractor_sdk::strings;
use serde_json::Value;

/// The built-in's inputs: the globs selecting the files to read (`inputs.paths`) and those to skip (`inputs.exclude`).
/// They select the files [`crate::collect`] reads; none of the stages takes a part of them. The default reads every
/// file [`crate::DEFAULT_PATHS`] selects.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Options {
    /// `inputs.paths`, at least one glob; `None` reads [`crate::DEFAULT_PATHS`].
    pub paths: Option<Vec<String>>,
    pub exclude: Vec<String>,
}

/// The built-in's inputs, read from the definition, failing as the built-in does on an invalid one.
pub fn options(definition: &Value) -> Result<Options> {
    let inputs = &definition["inputs"];
    let given = |name: &str| inputs.get(name).filter(|value| !value.is_null());
    let paths = given("paths")
        .map(|paths| strings(paths, "inputs.paths"))
        .transpose()
        .map_err(|error| invalid("inputs.paths", error))?;
    if paths.as_ref().is_some_and(Vec::is_empty) {
        return Err(invalid("inputs.paths", anyhow!("inputs.paths must name at least one glob")));
    }
    let exclude = given("exclude")
        .map(|exclude| strings(exclude, "inputs.exclude"))
        .transpose()
        .map_err(|error| invalid("inputs.exclude", error))?
        .unwrap_or_default();
    Ok(Options { paths, exclude })
}

/// The definition's inputs as a Starlark script's `pipeline(options, inputs)` receives them (experimental): all of them,
/// the built-in's own and any the script reads for its own settings, untouched.
#[cfg(feature = "scripts")]
pub(crate) fn script_inputs(definition: &Value) -> Value {
    match &definition["inputs"] {
        Value::Null => serde_json::json!({}),
        inputs => inputs.clone(),
    }
}

/// The failure of the input `label` that isn't a list of path patterns, for `error`.
pub(crate) fn invalid(label: &str, error: anyhow::Error) -> anyhow::Error {
    failing(
        &format!("{label} isn't a list of path patterns: set it to an array of globs, such as \"schema/**/*.graphql\""),
        None,
        error,
    )
}
