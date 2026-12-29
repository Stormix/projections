//! The built-in's inputs, read once from the definition ([`options`]) into the typed [`Options`] a composition is built
//! from: the only module that reads `inputs`, so each stage gets its part when it's created, never while it runs.

use anyhow::Result;
use projections_extractor_sdk::{Diagnostic, fail, globs, strings};
use serde_json::Value;

/// The built-in's inputs, the part [`crate::files`] takes. The default reads every `.tf` file.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Options {
    /// `inputs.include`: the globs of the `.tf` files to read; none reads every one.
    pub include: Vec<String>,
    /// `inputs.exclude`: the globs of the `.tf` files to leave out, beside `.terraform` directories.
    pub exclude: Vec<String>,
}

/// The built-in's inputs, read from the definition, failing as the built-in does on an invalid one: each list is
/// checked as its globs are compiled, in the order the files stage compiles them.
pub fn options(definition: &Value) -> Result<Options> {
    let inputs = &definition["inputs"];
    let patterns = |name: &str| -> Result<Vec<String>> {
        let label = format!("inputs.{name}");
        let value = inputs.get(name).filter(|value| !value.is_null());
        globs(value, &label)
            .and_then(|_| value.map_or(Ok(vec![]), |value| strings(value, &label)))
            .map_err(|error| invalid(name, &error))
    };
    Ok(Options {
        include: patterns("include")?,
        exclude: patterns("exclude")?,
    })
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

/// The [`Options`] a script's files stage factory is given (`terraform.files(include = ["infra/**"])`), read and
/// checked as the inputs of the same names are, so the factory fails as the definition would: a `None` is left unset.
#[cfg(feature = "scripts")]
pub(crate) fn stage_options(given: &Value) -> Result<Options> {
    let inputs: serde_json::Map<String, Value> = given
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, value)| !value.is_null())
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    options(&serde_json::json!({ "inputs": inputs }))
}

/// The failure of `inputs.<name>` (`include` or `exclude`) that isn't a list of globs, for `error`.
pub(crate) fn invalid(name: &str, error: &anyhow::Error) -> anyhow::Error {
    let summary = match name {
        "include" => "inputs.include isn't a list of globs: set it to the globs of the .tf files to read",
        _ => "inputs.exclude isn't a list of globs: set it to the globs of the .tf files to leave out",
    };
    fail(summary, Some(Diagnostic::new(format!("{error:#}"))))
}
