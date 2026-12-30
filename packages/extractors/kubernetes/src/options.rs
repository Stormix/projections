//! The built-in's inputs, read once from the definition ([`options`]) into the typed [`Options`] a composition is built
//! from: the only module that reads `inputs`, so each stage gets its part when it's created, never while it runs.

use anyhow::Result;
use projections_extractor_sdk::{Diagnostic, fail, strings, text};
use serde_json::{Value, json};

/// The definition's inputs as a Starlark script's `pipeline(options, inputs)` receives them (experimental): all of them,
/// the built-in's own and any the script reads for its own settings, untouched.
#[cfg(feature = "scripts")]
pub fn script_inputs(definition: &Value) -> Value {
    match &definition["inputs"] {
        Value::Null => json!({}),
        inputs => inputs.clone(),
    }
}

/// The built-in's inputs: which manifests to read and the namespace of objects that name none. The default reads every
/// `.yaml` and `.yml` file ([`crate::DEFAULT_PATHS`]) without a namespace for objects that name none.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Options {
    /// `inputs.paths`: the globs selecting the manifests to read, at least one; `None` reads [`crate::DEFAULT_PATHS`].
    pub paths: Option<Vec<String>>,
    /// `inputs.exclude`: the globs of files to skip.
    pub exclude: Vec<String>,
    /// `inputs.renderedManifestsPath`: the one committed file of rendered manifests to read instead of `paths`.
    pub rendered_manifests_path: Option<String>,
    /// `inputs.namespace`: the namespace of the objects that name none; else `inputs.helm.namespace`, as Helm installs
    /// what names no namespace into the release's.
    pub namespace: Option<String>,
    /// `inputs.helm`: the chart to render with the user's `helm` (`{chart, values?, releaseName?, namespace?,
    /// helmPath?}`), as [`projections_extractor_kubernetes_rendering::helm_template`] reads it. With it, `paths` is
    /// read only when it is given too.
    pub helm: Option<Value>,
}

/// The input the namespace of objects that name none is.
const NAMESPACE: &str = "inputs.namespace";

/// `value`, the namespace of objects that name none, as `inputs.namespace` must be: a nonempty string without NULs, else
/// the failure an invalid one reports.
fn namespace(value: &Value) -> Result<&str> {
    text(value, NAMESPACE).map_err(|error| {
        invalid(
            "inputs.namespace isn't a namespace: set it to the namespace of the objects that name none",
            &error,
        )
    })
}

/// That `namespace` is what `inputs.namespace` must be, failing as an invalid input does. [`crate::extract`] checks it
/// so too.
pub(crate) fn check_namespace(given: &str) -> Result<()> {
    namespace(&json!(given)).map(|_| ())
}

/// The built-in's inputs, read from the definition, failing as the built-in does on an invalid one.
pub fn options(definition: &Value) -> Result<Options> {
    let inputs = &definition["inputs"];
    let given = |name: &str| inputs.get(name).filter(|value| !value.is_null());
    let helm = given("helm");
    let namespace = match (
        given("namespace"),
        helm.and_then(|helm| helm.get("namespace")).filter(|value| !value.is_null()),
    ) {
        (Some(value), _) => Some(namespace(value)?),
        (None, Some(value)) => Some(
            text(value, "inputs.helm.namespace")
                .map_err(|error| invalid("inputs.helm.namespace isn't a namespace: set it, or leave it out", &error))?,
        ),
        (None, None) => None,
    };
    if let Some(path) = given("renderedManifestsPath") {
        if given("paths").is_some() || given("exclude").is_some() || helm.is_some() {
            return Err(fail(
                "inputs.renderedManifestsPath names the one file to read, so inputs.paths, inputs.exclude and inputs.helm don't apply: remove them",
                None,
            ));
        }
        let path = text(path, "inputs.renderedManifestsPath").map_err(|error| {
            invalid(
                "inputs.renderedManifestsPath isn't a file's path: set it to the rendered manifests' path, relative to the repository's root",
                &error,
            )
        })?;
        return Ok(Options {
            rendered_manifests_path: Some(path.to_owned()),
            namespace: namespace.map(str::to_owned),
            ..Options::default()
        });
    }
    let paths = given("paths")
        .map(|paths| strings(paths, "inputs.paths"))
        .transpose()
        .map_err(|error| invalid_paths(&error))?;
    if paths.as_ref().is_some_and(Vec::is_empty) {
        return Err(invalid_paths(&anyhow::anyhow!("inputs.paths must name at least one glob")));
    }
    let exclude = given("exclude")
        .map(|exclude| strings(exclude, "inputs.exclude"))
        .transpose()
        .map_err(|error| invalid_exclude(&error))?;
    Ok(Options {
        paths,
        exclude: exclude.unwrap_or_default(),
        rendered_manifests_path: None,
        namespace: namespace.map(str::to_owned),
        helm: helm.cloned(),
    })
}

/// The failure of an input that isn't what it must be, for `summary` and `error`.
fn invalid(summary: &str, error: &anyhow::Error) -> anyhow::Error {
    fail(summary, Some(Diagnostic::new(format!("{error:#}"))))
}

/// The failure of an `inputs.paths` that doesn't select manifests, for `error`.
pub(crate) fn invalid_paths(error: &anyhow::Error) -> anyhow::Error {
    invalid(
        "inputs.paths isn't a list of globs: set it to the globs of the manifests to read, such as deploy/**/*.yaml",
        error,
    )
}

/// The failure of an `inputs.exclude` that isn't a list of globs, for `error`.
pub(crate) fn invalid_exclude(error: &anyhow::Error) -> anyhow::Error {
    invalid(
        "inputs.exclude isn't a list of globs: set it to the globs of the files to leave out",
        error,
    )
}
