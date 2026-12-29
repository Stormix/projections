//! Starlark scripts that compose a built-in extractor's pipeline, evaluated in the CLI: **experimental**, and offered
//! first by `openapi-spec` (decision 0100). A script is a local extractor in a language the CLI runs itself, so a team
//! customizes a bundled built-in with no toolchain, build or process of its own:
//!
//! ```python
//! load("@projections/openapi", "openapi")
//! load("@projections/sdk/extractor", "stage")
//!
//! def pipeline(options, inputs):
//!     return openapi.defaults(options).after(openapi.OPERATIONS, stage("acme/internal", drop_internal))
//!
//! def drop_internal(context):
//!     for declaration in context.declarations(kind = "operation"):
//!         if context.object(declaration["id"]).get("x-internal") == True:
//!             context.remove(declaration["id"])
//! ```
//!
//! This crate is what every extractor that offers scripts shares: the evaluator, configured so a script reads no
//! files, network, clock, randomness or environment, and loads only bundled modules ([`compose`]); `stage` and the
//! pipeline's `before`, `after`, `replace` and `without`, which the SDK's own pipeline checks; one execution budget for
//! the whole run ([`Runtime`]); and failures at the script's line and column ([`failure`]). Each extractor owns its
//! module ([`Binding`]): its stage names and factories, and the context handle its stages get, whose methods keep the
//! extractor's invariants.

mod constants;
mod convert;
mod failure;
mod script;
mod values;

pub use constants::{DERIVED, EVIDENCE_KIND, MAX_CALL_DEPTH, MAX_TICKS, SDK_MODULE};
pub use convert::{fields_to_starlark, item_to_starlark, literal_to_starlark, parsed, to_data, to_json, to_starlark};
pub use failure::{Code, failure, located};
pub use script::{Binding, Composed, Runtime, Script, compose};
pub use values::{BuiltinStage, builtin_stage, new_pipeline, stage_name};
// What a binding writes its module and handle with.
pub use starlark;
