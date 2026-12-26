//! Running a composition: the bean model of the application a definition selects, drawn by stages into the extraction.

use crate::container::Container;
use crate::failure::failing;
use crate::helper::analyze;
use crate::model::Model;
use crate::options::{self, Application, Options};
use crate::pipeline::Pipeline;
use anyhow::Result;
use projections_extractor_sdk::{Context, exported, read_json, text};
use serde_json::{Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "spring-di";

/// The schema every extraction has.
pub const SCHEMA: &str = "architecture/v0";

/// The vocabulary every extraction declares, defined in `docs/models/dependency-injection-model.md`.
pub const VOCABULARY: &str = "dependency-injection/v0";

/// The extraction `pipeline` draws of `model`: the built-in's, for [`crate::defaults`]. Each item needs an ID and a
/// kind.
pub fn compose(model: Model, pipeline: &Pipeline) -> Result<Value> {
    pipeline.check()?;
    let mut container = Container::new(model);
    for stage in &pipeline.0 {
        stage.run(&mut container)?;
    }
    exported(container.extraction(), SCHEMA)
}

/// The extraction `compose(options)` makes of the application the definition `cx` runs selects, declaring
/// [`VOCABULARY`], the definition's inputs read into [`Options`] first (after the trust running the application
/// requires). A pre-exported snapshot ([`Options::snapshot`]) is the extraction as it is, without the stages. A revision
/// without the declared snapshot or project (before it was added) has no beans.
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    // The main method, the build and every bean's construction are repository code.
    options::require_trust(cx)?;
    let options = options::options(cx.definition())?;
    let pipeline = compose(&options);
    pipeline.check()?;
    let mut extraction = extraction(cx, &options, &pipeline)?;
    extraction["vocabularies"] = json!([VOCABULARY]);
    Ok(extraction)
}

fn extraction(cx: &Context, options: &Options, pipeline: &Pipeline) -> Result<Value> {
    let absent = || Ok(projections_extractor_sdk::extraction(SCHEMA, vec![], vec![], None));
    if let Some(snapshot) = &options.snapshot {
        text(&json!(snapshot), "inputs.snapshot").map_err(|error| failing(options::SNAPSHOT, None, error))?;
        if !cx.subject_exists(snapshot)? {
            return absent();
        }
        return read_json(cx.root(), snapshot)
            .and_then(|value| exported(value, SCHEMA))
            .map_err(|error| {
                failing(
                    "The bean snapshot can't be read: fix the file inputs.snapshot names, or export it again",
                    Some(snapshot),
                    error,
                )
            });
    }
    let Some(application) = Application::read(cx, options)? else {
        return absent();
    };
    let model = analyze(cx, &application)?;
    self::compose(model, pipeline)
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`; an extension's is
/// `run(|options| defaults(options)…)` with stages of its own.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
