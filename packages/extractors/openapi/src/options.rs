//! The built-in's inputs, read once from the definition ([`options`]) into the typed [`Options`] a composition is built
//! from: the only module that reads `inputs`, so each stage gets its part when it's created, never while it runs.

use crate::failure::failing;
use anyhow::{Result, anyhow};
use projections_extractor_sdk::{input, strings, text};
use serde_json::{Value, json};

/// The built-in's inputs: the document (`inputs.document`) and the `x-` extensions to keep (`inputs.extensions`), the
/// part [`crate::extensions`] takes. The default names no document and keeps no extension.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Options {
    pub document: String,
    pub extensions: Vec<String>,
}

/// The built-in's inputs, read from the definition, failing as the built-in does on an invalid one.
pub fn options(definition: &Value) -> Result<Options> {
    Ok(Options {
        document: input(definition, "document", None)
            .map_err(|error| {
                failing(
                    "inputs.document doesn't name a file in the repository: set it to the OpenAPI or Swagger document's path",
                    None,
                    error,
                )
            })?
            .to_owned(),
        extensions: extensions(definition)?,
    })
}

/// The definition's inputs as a Starlark script's `pipeline(options, inputs)` receives them (experimental): all of them,
/// the built-in's own and any the script reads for its own settings, untouched.
#[cfg(feature = "scripts")]
pub fn script_inputs(definition: &Value) -> Value {
    match &definition["inputs"] {
        Value::Null => json!({}),
        inputs => inputs.clone(),
    }
}

/// `inputs.extensions`: the `x-` extensions to keep, each a name (`x-permission`) or a prefix ending in `*` (`x-acme-*`).
fn extensions(definition: &Value) -> Result<Vec<String>> {
    let Some(value) = definition["inputs"].get("extensions").filter(|value| !value.is_null()) else {
        return Ok(vec![]);
    };
    let names = strings(value, "inputs.extensions").map_err(invalid_extensions)?;
    check_extensions(&names)?;
    Ok(names)
}

/// That `names` are what `inputs.extensions` must name: each a nonempty string without NULs, then each an `x-`
/// extension. The extensions stage checks them so too.
pub(crate) fn check_extensions(names: &[String]) -> Result<()> {
    for name in names {
        text(&json!(name), "inputs.extensions").map_err(invalid_extensions)?;
    }
    for name in names {
        if !name.starts_with("x-") {
            return Err(invalid_extensions(anyhow!(
                "inputs.extensions names x- extensions, each exact or a prefix ending in *; {name:?} doesn't start with x-"
            )));
        }
    }
    Ok(())
}

/// The failure of an `inputs.extensions` that isn't a list of `x-` extensions, for `error`.
fn invalid_extensions(error: anyhow::Error) -> anyhow::Error {
    failing(
        "inputs.extensions isn't a list of x- extensions: name each in full, or by a prefix ending in *, such as x-acme-*",
        None,
        error,
    )
}
