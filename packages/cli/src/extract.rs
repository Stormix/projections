//! `projections __extract <id>`: one built-in extractor, run as its own process.
//!
//! The runner starts built-in extractors exactly as it starts custom ones: as a
//! supervised process that reads the public extractor request on stdin and writes
//! one extraction on stdout, with diagnostics on stderr. This entrypoint is that
//! process for the extractors compiled into this executable, written with the
//! public extractor SDK as any Rust extractor would be.

use projections_extractor_sdk::{ComparisonRequest, Context};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// Where this executable's helpers are: an explicit directory, or the embedded
/// set unpacked into the cache under an explicit or the default per-user base.
pub struct Helpers {
    pub directory: Option<PathBuf>,
    pub cache: Option<PathBuf>,
}

/// Runs the built-in extractor `id` on the request read from stdin, composed by the Starlark script at `script` when
/// there is one (experimental): the definition's `extractor.script`, which the runner resolved in the definition's
/// revision.
pub fn main(id: &str, helpers: Helpers, script: Option<PathBuf>) -> ExitCode {
    let context = Context::read(id).map(|cx| {
        cx.with_helpers(move || match &helpers.directory {
            Some(directory) => Ok(Some(directory.clone())),
            None => crate::assets::collector_directory_in(helpers.cache.as_deref()),
        })
        .with_comparisons(compare)
    });
    // A built-in shares only the failures it reports with `fail`, in its own words; any other error is said in the
    // SDK's (.decisions/0034-failure-summaries-are-the-sdks-words.md).
    projections_extractor_sdk::serve(context, |cx| match &script {
        Some(script) => collect_script(id, cx, script),
        None => projections_extractor_catalog::collect(id, cx),
    })
}

/// Runs the built-in extractor `id` with the pipeline the script at `path` composes. Its errors and evidence name it as
/// the definition does.
fn collect_script(id: &str, cx: &Context, path: &Path) -> anyhow::Result<serde_json::Value> {
    let named = cx.definition()["extractor"]["script"]
        .as_str()
        .map_or_else(|| path.to_string_lossy().into_owned(), str::to_owned);
    let source = std::fs::read_to_string(path).map_err(|error| {
        projections_extractor_sdk::fail(
            format!("The extractor script {named} can't be read: make it a UTF-8 text file"),
            Some(projections_extractor_sdk::Diagnostic::new(error.to_string()).at(named.clone(), None)),
        )
    })?;
    let script = projections_extractor_catalog::Script { path: named, source };
    projections_extractor_catalog::collect_script(id, cx, &script)
}

/// Compares for a built-in extractor exactly as for a projection: the default
/// comparator module or a comparator file, run in the comparator runtime's
/// sandbox and validated by the Engine. Comparator files are data, so this runs
/// no repository code.
fn compare(request: &ComparisonRequest<'_>) -> anyhow::Result<serde_json::Value> {
    match request.file {
        Some((path, rules)) => crate::artifact::run_custom_comparator(path, rules, request.before, request.after, request.options)
            .map(|(comparison, _)| comparison),
        None => crate::artifact::default_comparison(request.before, request.after, request.options),
    }
}
