//! The core of the `php-public-api` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: a PHP package's public API, read statically.
//!
//! Finds the package's sources from its `composer.json` `autoload` ([`composer`]), splits each into tokens and reads
//! its declarations without running PHP, and writes the public ones as `api/v0`. No PHP is needed and no code of the
//! examined repository runs.
//!
//! The built-in is [`defaults`], a composition of named stages over an [`Api`], each made by its factory: [`manifest`]
//! ([`STAGE_MANIFEST`]) reads `composer.json` in [`Options::root`] and the sources it autoloads, [`parse`]
//! ([`STAGE_PARSE`]) reads each source's declarations ([`Declaration`]), and [`declarations`] ([`STAGE_DECLARATIONS`])
//! writes the public ones in [`Options::namespaces`]. The definition's inputs are read once, into [`Options`], and a
//! stage gets its part when it's made. A team's conventions are stages of its own between them: a
//! declaration's doc comment tags and attributes are in its [`Declared`], and [`Api::retain`] leaves out the ones a
//! team's markers say aren't API. [`run`] runs a composition as an extractor.

pub mod composer;
pub mod constants;
mod emit;
mod lex;
mod options;
mod parse;
mod pipeline;
mod print;

pub use options::{Options, options};
pub use parse::{
    Callable, Case, ClassKind, ClassLike, Constant, Declaration, Declared, Doc, Function, Item, Member, Method, Modifiers,
    NamespaceConstant, Parameter, Property, Visibility,
};
pub use pipeline::{Apis, Pipeline, STAGE_DECLARATIONS, STAGE_MANIFEST, STAGE_PARSE, Stage, declarations, defaults, manifest, parse};

use anyhow::Result;
use constants::*;
use projections_extractor_sdk::{Context, Diagnostic, extraction, fail};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "php-public-api";

/// One source file's declarations, as [`STAGE_PARSE`] reads them.
#[derive(Clone, Debug)]
pub struct Parsed {
    /// The file, relative to the project.
    pub path: String,
    /// Its declarations, in source order, each with the namespace it is in.
    pub declarations: Vec<Declaration>,
}

/// What the stages read and build: the package's manifest and sources, their declarations, then the API.
pub struct Api<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The package's directory, relative to the repository ([`Options::root`]), by [`STAGE_MANIFEST`]; empty for its root.
    pub root: String,
    /// Whether the revision lacks `composer.json` (before the package was added): later stages do nothing, and the
    /// extraction is absent.
    pub absent: bool,
    /// The parsed `composer.json`, by [`STAGE_MANIFEST`].
    pub manifest: Value,
    /// The PHP files the package autoloads, in path order, by [`STAGE_MANIFEST`].
    pub sources: Vec<composer::Source>,
    /// Each readable source's declarations, by [`STAGE_PARSE`].
    pub parsed: Vec<Parsed>,
    /// The sources that can't be read, each `{source, line, reason}`, by [`STAGE_PARSE`].
    pub unresolved: Vec<Value>,
    /// The public declarations and the `contains` relationships between them, by [`STAGE_DECLARATIONS`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// The extraction's metadata, by [`STAGE_DECLARATIONS`].
    pub metadata: Map<String, Value>,
}

impl<'c> Api<'c> {
    /// Nothing read yet, for `cx`.
    pub fn new(cx: &'c Context) -> Self {
        Api {
            cx,
            root: String::new(),
            absent: false,
            manifest: Value::Null,
            sources: Vec::new(),
            parsed: Vec::new(),
            unresolved: Vec::new(),
            entities: Vec::new(),
            relationships: Vec::new(),
            metadata: Map::new(),
        }
    }

    /// [`STAGE_MANIFEST`]: reads `composer.json` in `root` ([`Options::root`]), normalized as `inputs.root` is, and the
    /// sources its `autoload` names. A manifest without an `autoload` fails: there is no API to read.
    pub fn read_manifest(&mut self, root: &str) -> Result<()> {
        let cx = self.cx;
        self.root = options::package_root(root)?;
        let manifest_path = composer::join(&self.root, COMPOSER_JSON);
        // The manifest is the subject: a revision without it (before the package was added) has no API.
        if !cx.subject_exists(&manifest_path)? {
            self.absent = true;
            return Ok(());
        }
        let source = cx.read_source(&manifest_path).map_err(|error| {
            fail(
                "The package's manifest can't be read: save it as UTF-8, at most 32 MiB",
                Some(Diagnostic::new(format!("{error:#}")).at(&manifest_path, None)),
            )
        })?;
        self.manifest = composer::manifest(&source).map_err(|error| {
            let line = error
                .chain()
                .find_map(|cause| cause.downcast_ref::<serde_json::Error>())
                .map(|error| error.line() as u64)
                .filter(|line| *line > 0);
            fail(
                "The package's manifest doesn't parse as a JSON object: fix it",
                Some(Diagnostic::new(format!("{error:#}")).at(&manifest_path, line)),
            )
        })?;
        let files = cx.files()?;
        self.sources = composer::sources(&self.manifest, &self.root, files);
        if composer::autoload(&self.manifest, "autoload").is_empty() {
            return Err(fail(
                "The package's manifest names no autoloaded sources, so there is no API to read: add an autoload section, or set inputs.root to the package's directory",
                Some(Diagnostic::new("no autoload (psr-4, psr-0, classmap or files) names the package's sources").at(&manifest_path, None)),
            ));
        }
        Ok(())
    }

    /// [`STAGE_PARSE`]: reads each source's declarations. A source that can't be read or parsed is left out with a
    /// warning, and listed in `metadata.unresolved`.
    pub fn parse(&mut self) -> Result<()> {
        if self.absent {
            return Ok(());
        }
        let cx = self.cx;
        for source in &self.sources {
            // PHP reads source as bytes: text that isn't UTF-8, in a comment or a string, doesn't stop it.
            let read = cx.read_bytes(&source.path, MAX_SOURCE_BYTES);
            let text = read.map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
            match text.and_then(|text| parse::declarations(&lex::tokens(&text)?)) {
                Ok(declarations) => self.parsed.push(Parsed {
                    path: source.path.clone(),
                    declarations,
                }),
                Err(error) => {
                    let message = error.to_string();
                    let line = message
                        .strip_prefix("line ")
                        .and_then(|rest| rest.split(':').next())
                        .and_then(|line| line.parse::<u64>().ok());
                    let reason = message.split_once(": ").map_or(message.as_str(), |(_, reason)| reason).to_owned();
                    cx.warn(
                        Diagnostic::new(format!("{} can't be read, so its declarations are left out: {reason}", source.path))
                            .at(&source.path, line),
                    );
                    self.unresolved.push(json!({"source": source.path, "line": line, "reason": reason}));
                }
            }
        }
        Ok(())
    }

    /// Keeps the declarations `keep` accepts: each namespace's classes, functions and constants, and each class's
    /// members, by what they declare (their name, line, doc comment tags and attributes). A class left out takes its
    /// members with it.
    pub fn retain(&mut self, keep: impl Fn(&Declared) -> bool) {
        for parsed in &mut self.parsed {
            parsed.declarations.retain(|declaration| keep(declared(&declaration.item)));
            for declaration in &mut parsed.declarations {
                if let Item::Class(class) = &mut declaration.item {
                    class.members.retain(|member| keep(member_declared(member)));
                }
            }
        }
    }

    /// [`STAGE_DECLARATIONS`]: writes the public declarations in `namespaces` (every one when it names none), the protected members of the
    /// classes that can be extended, as `api/v0`, leaving out `@internal` ones. A declaration declared again is
    /// warned of; the first, by path, is shown.
    pub fn declare(&mut self, namespaces: &[String]) -> Result<()> {
        options::check_namespaces(namespaces)?;
        if self.absent {
            return Ok(());
        }
        let mut api = emit::Api::default();
        for parsed in &self.parsed {
            api.declarations(&parsed.path, &parsed.declarations, namespaces);
        }
        for (path, line, id) in &api.duplicates {
            let message = format!("{id} is declared again; the first declaration, by path, is shown");
            self.cx.warn(Diagnostic::new(message).at(path, Some(*line as u64)));
        }
        let (entities, relationships) = api.build();
        let roots = composer::source_roots(&self.manifest, &self.root);
        let mut metadata = json!({
            "ecosystem": ECOSYSTEM,
            "analysis": ANALYSIS,
            "sources": roots,
            "files": self.sources.len(),
        });
        if let Some(name) = self.manifest["name"].as_str() {
            metadata["package"] = json!(name);
        }
        if !self.unresolved.is_empty() {
            metadata["unresolved"] = json!(self.unresolved);
        }
        self.entities = entities;
        self.relationships = relationships;
        self.metadata = metadata.as_object().cloned().unwrap_or_default();
        Ok(())
    }

    /// The extraction: absent for a revision without the package, else its public API.
    pub fn extraction(self) -> Value {
        if self.absent {
            return extraction(SCHEMA, vec![], vec![], Some(json!({"ecosystem": ECOSYSTEM})));
        }
        let mut extraction = extraction(SCHEMA, self.entities, self.relationships, Some(Value::Object(self.metadata)));
        extraction["presence"] = json!("present");
        extraction
    }
}

/// What a namespace item declares.
fn declared(item: &Item) -> &Declared {
    match item {
        Item::Class(class) => &class.declared,
        Item::Function(function) => &function.declared,
        Item::Constant(constant) => &constant.declared,
    }
}

/// What a class member declares.
fn member_declared(member: &Member) -> &Declared {
    match member {
        Member::Method(method) => &method.declared,
        Member::Property(property) => &property.declared,
        Member::Constant(constant) => &constant.declared,
        Member::Case(case) => &case.declared,
    }
}

/// The extraction `compose(options)` builds from the revision `cx` examines, the definition's inputs read into
/// [`Options`] first.
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut api = Api::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut api)?;
    }
    Ok(api.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

/// Whether `name` is a PHP identifier: a letter or underscore, then letters, digits and underscores.
fn is_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_alphabetic() || c == '_') && chars.all(|c| c.is_alphanumeric() || c == '_')
}

#[cfg(test)]
mod tests;
