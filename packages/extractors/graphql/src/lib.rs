//! The core of the `graphql-schema` built-in, public so a team composes its own schema conventions on top of it rather
//! than fork it: the schema committed GraphQL SDL files define, read statically as `api/v0` declarations.
//!
//! Each named type is a declaration whose signature is its definition's first line (`type User implements Node`),
//! each of its fields, input fields and enum values a member it contains (`posts(first: Int = 10): [Post!]!`), each
//! directive definition a declaration too, and the root operation types the `schema` declaration. The schema is read
//! from every file the definition selects, as GraphQL reads one schema from them: `extend type` folds into the type it
//! extends. Nothing runs and nothing is fetched: only the files at the examined revision are read. Each declaration's
//! contract facts are what the `api-compatibility` comparator's GraphQL rules classify changes by, so a removed field
//! or a new required argument shows as breaking.
//!
//! The built-in is [`defaults`], a composition of named stages over an [`Api`], each made by its factory: [`schema`]
//! ([`STAGE_SCHEMA`]), [`types`] ([`STAGE_TYPES`]) and [`directives`] ([`STAGE_DIRECTIVES`]). The definition's inputs
//! are read once, into [`Options`], which select the files; none of the stages takes a setting. A team's conventions
//! are stages of its own: each [`Declaration`] keeps the directives applied
//! to it and its description, so a stage reads what the convention keeps there (an `@internal` directive, an owner),
//! and adds an attribute ([`Declaration::attribute`]) or removes the declaration ([`Api::remove`]). [`run`] runs a
//! composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_graphql::{STAGE_DIRECTIVES, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // Fields and types marked `@internal` aren't part of the published schema.
//!     let internal = Stage::new("internal", |api| {
//!         let hidden: Vec<String> = api
//!             .declarations
//!             .iter()
//!             .filter(|declaration| declaration.directive("internal").is_some())
//!             .map(|declaration| declaration.id().to_owned())
//!             .collect();
//!         for id in hidden {
//!             api.remove(&id);
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_graphql::run(|options| defaults(options).after(STAGE_DIRECTIVES, [internal]))
//! }
//! ```

mod api;
mod constants;
mod declarations;
mod failure;
mod lexer;
mod options;
mod parser;
mod print;
mod schema;
#[cfg(feature = "scripts")]
pub mod script;
mod syntax;
mod values;

pub use api::{Api, Declaration, Pipeline, STAGE_DIRECTIVES, STAGE_SCHEMA, STAGE_TYPES, Stage, defaults, directives, schema, types};
pub use constants::MAX_NESTING;
pub use declarations::{
    DEFAULT_DEPRECATION, SCHEMA_ID, deprecation, directive_attributes, directive_id, directive_signature, enum_value, evidence, field,
    input_field, member_id, type_id, type_signature,
};
pub use lexer::{Lexed, Token, lex};
pub use options::{Options, options};
pub use parser::parse;
pub use print::{argument_list_text, arguments_text, directive_text, input_value_text, type_text, value_text};
pub use schema::{DEFAULT_ROOTS, OPERATIONS, Schema};
pub use syntax::{
    ConstValue, Definition, Directive, DirectiveDefinition, Document, EnumValue, Field, InputValue, Location, SchemaDefinition,
    TypeDefinition, TypeKind, TypeRef,
};

use anyhow::Result;
use projections_extractor_sdk::{Context, extraction, globs, without_bom};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "graphql-schema";

/// The ecosystem its extractions declare (`metadata.ecosystem`), which selects the `api-compatibility` comparator's
/// GraphQL rules.
pub const ECOSYSTEM: &str = "graphql";

/// The files read when `inputs.paths` names none.
pub const DEFAULT_PATHS: [&str; 3] = ["**/*.graphql", "**/*.graphqls", "**/*.gql"];

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 3] = [
    "Only SDL is read: an introspection result (schema.json) isn't, and a schema built in code shows only once it is printed and committed.",
    "Built-in scalars and directives (Int, String, @deprecated, @include) aren't declarations unless the files define them.",
    "Operations and fragments in the files are skipped: they use the schema rather than define it.",
];

/// One file's text, as read: its path and its source.
pub struct Source {
    pub file: String,
    pub text: String,
}

/// Whether the GraphQL text `source` of `file` defines or extends part of a schema, rather than holding only
/// operations and fragments, or failing to parse.
pub fn declares_schema(file: &str, source: &str) -> bool {
    parse(file, without_bom(source)).is_ok_and(|document| document.declares_schema())
}

/// The `api/v0` extraction `pipeline` make of the schema `sources` define together, and what reading them left out.
/// A file that doesn't parse fails the extraction, naming it and the line. Files with only operations and fragments
/// are skipped.
pub fn extract(sources: &[Source], pipeline: Pipeline) -> Result<(Value, Vec<String>)> {
    pipeline.check()?;
    let mut documents = vec![];
    let mut skipped = vec![];
    for source in sources {
        let document = parse(&source.file, without_bom(&source.text))?;
        if document.declares_schema() {
            documents.push(document);
        } else {
            skipped.push(source.file.clone());
        }
    }
    let schema = Schema::new(&documents);
    let mut notes = schema.notes.clone();
    if !skipped.is_empty() {
        let noun = if skipped.len() == 1 { "file" } else { "files" };
        notes.push(format!(
            "Skipped {} {noun} without schema definitions (only operations or fragments): {}",
            skipped.len(),
            skipped.join(", ")
        ));
    }
    let mut api = Api {
        schema,
        declarations: vec![],
        relationships: vec![],
        metadata: Map::new(),
    };
    for stage in &pipeline.0 {
        stage.run(&mut api)?;
    }
    let mut metadata = api.metadata;
    let files: Vec<&str> = documents.iter().map(|document| document.file.as_str()).collect();
    metadata.insert("files".into(), json!(files));
    metadata.insert("ecosystem".into(), json!(ECOSYSTEM));
    metadata.insert("limitations".into(), json!(LIMITATIONS));
    let entities = api.declarations.into_iter().map(|declaration| declaration.entity).collect();
    Ok((
        extraction("api/v0", entities, api.relationships, Some(Value::Object(metadata))),
        notes,
    ))
}

/// The files `options` select at the revision `cx` examines, read.
fn sources(cx: &Context, options: &Options) -> Result<Vec<Source>> {
    let files = cx.files()?;
    let include = match &options.paths {
        Some(paths) => {
            for pattern in paths {
                let matches = cx.subject_matches(pattern, files).map_err(|error| {
                    failure::failing(
                        "inputs.paths names files outside the projection: name files in its project and scope",
                        None,
                        error,
                    )
                })?;
                // A declared one the revision lacks is a missing input even when another is there.
                if !matches {
                    cx.missing_input(pattern);
                }
            }
            globs(Some(&json!(paths)), "inputs.paths").map_err(|error| crate::options::invalid("inputs.paths", error))?
        }
        None => {
            cx.subject_matches_any(&DEFAULT_PATHS, files)?;
            globs(Some(&json!(DEFAULT_PATHS)), "inputs.paths")?
        }
    };
    let exclude =
        globs(Some(&json!(options.exclude)), "inputs.exclude").map_err(|error| crate::options::invalid("inputs.exclude", error))?;
    let mut sources = vec![];
    for file in files {
        if include.iter().any(|glob| glob.is_match(file)) && !exclude.iter().any(|glob| glob.is_match(file)) {
            sources.push(Source {
                file: file.clone(),
                text: cx.read_source(file).map_err(|error| {
                    failure::failing(
                        "A GraphQL file can't be read: leave it out with inputs.exclude, or make it a regular text file",
                        Some(file),
                        error,
                    )
                })?,
            });
        }
    }
    Ok(sources)
}

/// The extraction `compose(options)` makes of the schema the files the definition selects define, at the revision
/// `cx` examines: absent, without declarations, when the revision has none of them. What reading them left out is
/// reported as diagnostics.
pub fn collect(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let options = options(cx.definition())?;
    let pipeline = compose(&options);
    pipeline.check()?;
    let (extraction, notes) = extract(&sources(cx, &options)?, pipeline)?;
    for note in notes {
        cx.diagnose(&note);
    }
    Ok(extraction)
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout (see
/// [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| collect(cx, compose))
}

#[cfg(test)]
mod tests;
