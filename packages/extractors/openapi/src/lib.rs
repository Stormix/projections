//! The core of the `openapi-spec` built-in, public so a team composes its own API conventions on top of it rather than
//! fork it: the HTTP API a committed OpenAPI 3.x or Swagger 2.0 document describes, read statically as `api/v0`
//! declarations.
//!
//! Each operation is a declaration whose signature reads like a function's (its parameters and request body, then its
//! responses), each named schema a type and each of its properties a member, and each shared parameter, request body
//! and response a declaration too. Schemas and shared components a document references by `$ref` read as their names,
//! so a change to one shows once, on it. Nothing runs and nothing is fetched: only the document itself, at the examined
//! revision, is read.
//!
//! The built-in is [`defaults`], a composition of named stages over an [`Api`], each made by its factory:
//! [`extensions`] ([`STAGE_EXTENSIONS`], keeping the `x-` extensions `inputs.extensions` names), then [`operations`],
//! [`shared`], [`schemas`] and [`security`] ([`STAGE_OPERATIONS`], [`STAGE_SHARED`], [`STAGE_SCHEMAS`] and
//! [`STAGE_SECURITY`]), which read the document's declarations. The definition's inputs are read once, into
//! [`Options`], and a stage gets its part when it's made. A team's conventions are stages of its own: each
//! [`Declaration`] keeps the object of the document it was read from, so a stage reads what the convention keeps there
//! (an `x-internal` flag, an `x-audience`), and adds an attribute ([`Declaration::attribute`]) or removes the
//! declaration ([`Api::remove`]). [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_openapi::{STAGE_SECURITY, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // Operations marked `x-internal: true` aren't part of the published API.
//!     let internal = Stage::new("internal", |api| {
//!         let hidden: Vec<String> = api
//!             .declarations
//!             .iter()
//!             .filter(|declaration| declaration.object.is_some_and(|object| object["x-internal"] == true))
//!             .map(|declaration| declaration.id().to_owned())
//!             .collect();
//!         for id in hidden {
//!             api.remove(&id);
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_openapi::run(|options| defaults(options).after(STAGE_SECURITY, [internal]))
//! }
//! ```

mod api;
mod attributes;
mod document;
mod failure;
mod headers;
mod inline;
mod media;
mod messages;
mod operations;
mod options;
mod schemas;
#[cfg(feature = "scripts")]
pub mod script;
mod security;
mod shared;
mod text;
mod types;

pub use api::{
    Api, Apis, Declaration, Pipeline, STAGE_EXTENSIONS, STAGE_OPERATIONS, STAGE_SCHEMAS, STAGE_SECURITY, STAGE_SHARED, Stage, defaults,
    extensions, operations, schemas, security, shared,
};
pub use document::{Document, Shared, Specification};
// How the built-in writes what it reads, for an extension's own declarations to read alike.
pub use messages::{parameter_text, request_body_text, response_text};
pub use options::{Options, options};
pub use schemas::{own_properties, schema_id};
pub use types::{member, type_of};

use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic, KeyLines, extraction, fail, parse_yaml, without_bom};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "openapi-spec";

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 4] = [
    "Only the document itself is read: a $ref to another file reads as the name it points at, and isn't followed.",
    "Documentation (summaries, descriptions, examples) and extensions (x-*) other than those inputs.extensions names are left out, so changes to them don't show.",
    "Callbacks, links, servers and parameter serialization (style, explode) aren't described.",
    "Schemas, shared parameters, request bodies and responses read as their names where the document references them. An operation's own parameters, and the properties of an object its body or a response declares in place, are members it contains; other inline schemas are written out.",
];

/// The document's text as JSON: `.json` files are JSON, `.yaml` and `.yml`
/// The summary of a document that doesn't parse.
const UNPARSED: &str = "The API document doesn't parse as JSON or YAML: fix its syntax";

/// YAML, and anything else whichever its first character says.
pub fn parse(path: &str, source: &str) -> Result<Value> {
    let source = without_bom(source);
    if is_json(path, source) {
        projections_extractor_sdk::numbers::parse(source).map_err(|error| {
            let mut first = Diagnostic::new(format!("Not valid JSON: {error}"));
            first = match error.line() {
                0 => first.at(path, None),
                line => first.at(path, Some(line as u64)).column(error.column() as u64),
            };
            fail(UNPARSED, Some(first))
        })
    } else {
        parse_yaml(source, path).map_err(|error| failure::failing(UNPARSED, Some(path), error))
    }
}

fn is_json(path: &str, source: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".json") || !(lower.ends_with(".yaml") || lower.ends_with(".yml")) && source.trim_start().starts_with('{')
}

/// The `api/v0` extraction of the document `root`, read from `path`, and what
/// reading it left out, keeping the `x-` extensions `extensions` names (see `extensions`).
/// Its evidence has no lines: [`extract_source`] reads them from the document's text.
pub fn extract(root: &Value, path: &str, extensions: &[String]) -> Result<(Value, Vec<String>)> {
    draw(root, path, KeyLines::default(), defaults(&keeping(path, extensions)))
}

/// The `api/v0` extraction of the document whose text is `source`, read from `path`, as [`extract`] gives it, with
/// each declaration's evidence at the line of the key that declares it: an operation's method under its path, a
/// schema's, property's, shared component's or security scheme's name.
pub fn extract_source(path: &str, source: &str, extensions: &[String]) -> Result<(Value, Vec<String>)> {
    extract_with(path, source, defaults(&keeping(path, extensions)))
}

/// The options of the document at `path`, keeping the `x-` extensions `extensions` names.
fn keeping(path: &str, extensions: &[String]) -> Options {
    Options {
        document: path.to_owned(),
        extensions: extensions.to_vec(),
    }
}

/// The extraction `pipeline` make of the document whose text is `source`, read from `path`, and what reading it left
/// out, with each declaration's evidence at the line of the key that declares it.
pub fn extract_with(path: &str, source: &str, pipeline: Pipeline) -> Result<(Value, Vec<String>)> {
    pipeline.check()?;
    let root = parse(path, source)?;
    let source = without_bom(source);
    let lines = if is_json(path, source) {
        KeyLines::json(source)
    } else {
        KeyLines::yaml(source)
    };
    draw(&root, path, lines, pipeline)
}

/// The extraction `pipeline` make of the document `root`, read from `path`, whose text writes its keys at `lines`.
fn draw(root: &Value, path: &str, lines: KeyLines, pipeline: Pipeline) -> Result<(Value, Vec<String>)> {
    let mut api = Api {
        document: Document::new(root, path)?.with_lines(lines),
        source: path.to_owned(),
        declarations: vec![],
        relationships: vec![],
        metadata: Map::new(),
    };
    for stage in &pipeline.0 {
        stage.run(&mut api)?;
    }
    let info = |key: &str| root.pointer(&format!("/info/{key}")).cloned().unwrap_or(Value::Null);
    let specification = match api.document.specification {
        Specification::OpenApi3 => "OpenAPI",
        Specification::Swagger2 => "Swagger",
    };
    let mut metadata = api.metadata;
    metadata.insert("document".into(), json!(path));
    metadata.insert("specification".into(), json!(specification));
    metadata.insert("specificationVersion".into(), json!(api.document.version));
    metadata.insert("title".into(), info("title"));
    metadata.insert("version".into(), info("version"));
    metadata.insert("limitations".into(), json!(LIMITATIONS));
    let entities = api.declarations.into_iter().map(|declaration| declaration.entity).collect();
    let notes = api.document.notes();
    Ok((
        extraction("api/v0", entities, api.relationships, Some(Value::Object(metadata))),
        notes,
    ))
}

/// The extraction `compose(options)` makes of the document the definition names, at the revision `cx` examines: absent,
/// without declarations, when the revision doesn't have it. What reading it left out is reported as diagnostics.
pub fn collect(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let options = options(cx.definition())?;
    let pipeline = compose(&options);
    pipeline.check()?;
    let path = options.document.as_str();
    // A revision before the document was added (or after it was removed) has no API.
    let exists = cx.subject_exists(path).map_err(|error| {
        failure::failing(
            "inputs.document is outside the projection: name a file in its project and scope",
            None,
            error,
        )
    })?;
    if !exists {
        let metadata = json!({"document": path, "limitations": LIMITATIONS});
        return Ok(extraction("api/v0", vec![], vec![], Some(metadata)));
    }
    let source = cx.read_source(path).map_err(|error| {
        failure::failing(
            "The API document can't be read: make it a regular text file, or set inputs.document to another",
            Some(path),
            error,
        )
    })?;
    let (extraction, notes) = extract_with(path, &source, pipeline)?;
    for note in notes {
        cx.diagnose(&note);
    }
    Ok(extraction)
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| collect(cx, compose))
}

/// An ID segment for a name: `%` and spaces percent-encoded, since a space
/// separates a schema from its properties in their IDs.
pub fn id_part(name: &str) -> String {
    name.replace('%', "%25").replace(' ', "%20")
}

#[cfg(test)]
mod tests;
