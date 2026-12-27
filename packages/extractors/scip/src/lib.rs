//! The core of the `scip-file-references` built-in, public so a team composes its own conventions on top of it rather
//! than fork it: cross-file definition references from a SCIP index, produced at each revision by the project's own
//! SCIP indexer or read from an existing index file.
//!
//! The model is SCIP's own, read with the official bindings ([`Index`], [`Document`], [`Occurrence`], [`SymbolRole`]):
//! [`run_indexer`] runs the project's indexer, [`symbol_key`] is a symbol's identity without its package version, and
//! [`document_root`] finds the directory a committed index's paths are relative to.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory: [`index`]
//! ([`STAGE_INDEX`]) reads or produces the index ([`Options`]), [`documents`] ([`STAGE_DOCUMENTS`]) keeps the documents
//! the revision has, [`definitions`] ([`STAGE_DEFINITIONS`]) finds where each symbol is defined, [`references`]
//! ([`STAGE_REFERENCES`]) connects each file to the files whose definitions it refers to, and [`graph`]
//! ([`STAGE_GRAPH`]) draws the files and their connections. A team's conventions are stages of its own: one after [`STAGE_DOCUMENTS`] can
//! leave out its generated files; one after [`STAGE_GRAPH`] can group the files into its components. [`run`] runs a
//! composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_scip::{STAGE_DOCUMENTS, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // Files under `__generated__/` are the team's codegen output, not code anyone reviews.
//!     let generated = Stage::new("generated", |database| {
//!         database.documents.retain(|file, _| !file.contains("/__generated__/"));
//!         Ok(())
//!     });
//!     projections_extractor_scip::run(|options| defaults(options).after(STAGE_DOCUMENTS, [generated]))
//! }
//! ```

mod constants;
mod failure;
mod options;
mod pipeline;

pub use constants::{DOCUMENT_SAMPLE, MAX_EVIDENCE, MAX_INDEX_BYTES, MAX_SYMBOLS};
pub use options::{Options, Source, options};
pub use pipeline::{
    Databases, Pipeline, STAGE_DEFINITIONS, STAGE_DOCUMENTS, STAGE_GRAPH, STAGE_INDEX, STAGE_REFERENCES, Stage, defaults, definitions,
    documents, graph, index, references,
};
pub use scip::types::{Document, Index, Occurrence, SymbolRole};

use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, Diagnostic, Scratch, extraction, fail, path, percent, read_beneath, read_file, repository_path};
use protobuf::Message;
use scip::symbol::{SymbolFormatOptions, format_symbol_with, is_local_symbol, parse_symbol};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "scip-file-references";

/// The schema every extraction has.
pub const SCHEMA: &str = "graph/v0";

/// The argv token replaced with a private index path outside the revision.
pub const OUTPUT: &str = "{output}";
/// Where SCIP indexers write when not told otherwise.
pub const DEFAULT_INDEX: &str = "index.scip";

/// What the extraction always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 2] = [
    "Only cross-file references to definitions in indexed repository files are modeled; source positions are evidence, not identity.",
    "Symbols are SCIP symbol strings without their package version; each relationship lists at most 50, in sorted order, and counts all of them in symbolCount.",
];

/// Of `candidates` (directories, `""` for the root), the first that a committed index's document paths are relative
/// to: every one of its first documents that `listed` would hold, joined to it, is among `files`. `None` when the
/// index isn't valid, has no such documents, or no candidate holds them.
pub fn document_root<'a>(bytes: &[u8], candidates: &[&'a str], files: &BTreeSet<&str>, listed: impl Fn(&str) -> bool) -> Option<&'a str> {
    let index = Index::parse_from_bytes(bytes).ok()?;
    let documents: Vec<String> = index
        .documents
        .iter()
        .filter_map(|document| repository_path(&document.relative_path).ok())
        .filter(|relative| !relative.is_empty())
        .take(DOCUMENT_SAMPLE)
        .collect();
    let join = |prefix: &str, relative: &str| {
        if prefix.is_empty() {
            relative.to_owned()
        } else {
            format!("{prefix}/{relative}")
        }
    };
    candidates.iter().copied().find(|prefix| {
        let shown: Vec<String> = documents
            .iter()
            .map(|relative| join(prefix, relative))
            .filter(|file| listed(file))
            .collect();
        !shown.is_empty() && shown.iter().all(|file| files.contains(file.as_str()))
    })
}

/// Runs the indexer `argv` ([`Source::Indexer`], checked as `inputs.indexer` is) in the revision, in the
/// repository-relative directory `prefix`, with the checkout's installed packages linked in, and returns the index it
/// wrote. It needs trust.
pub fn run_indexer(root: &Path, files: &[String], prefix: &str, argv: &[String], cx: &Context) -> Result<Vec<u8>> {
    options::check_indexer(argv)?;
    let argv = argv.to_vec();
    let directory = if prefix.is_empty() {
        root.to_path_buf()
    } else {
        path(root, prefix, false, false)?
    };
    if !directory.is_dir() {
        return Err(fail(
            "inputs.root isn't a directory at this revision: set it to the directory the indexer runs in",
            Some(Diagnostic::new("inputs.root must be a directory in the revision").at(prefix, None)),
        ));
    }
    let scratch;
    let (argv, output): (Vec<String>, PathBuf) = if argv.iter().any(|a| a.contains(OUTPUT)) {
        scratch = Scratch::temporary("scip")?;
        let output = scratch.0.join(DEFAULT_INDEX);
        let text = output.to_str().context("Temporary index path is not UTF-8")?;
        (argv.iter().map(|a| a.replace(OUTPUT, text)).collect(), output)
    } else {
        let output = directory.join(DEFAULT_INDEX);
        if fs::symlink_metadata(&output).is_ok() {
            return Err(fail(
                format!(
                    "The revision already has an index where the indexer writes: read it with inputs.index, or pass {OUTPUT} in inputs.indexer"
                ),
                Some(
                    Diagnostic::new(format!("The revision already contains {DEFAULT_INDEX} where the indexer writes"))
                        .at(failure::within(prefix, DEFAULT_INDEX), None),
                ),
            ));
        }
        (argv, output)
    };
    cx.require_trust().map_err(|error| {
        failure::failing(
            "Running the project's SCIP indexer needs trust: review the projection, then pass --trust",
            None,
            error,
        )
    })?;
    let links = Links::new(root, &cx.checkout()?, files)?;
    let (indexer, args) = argv.split_first().context("inputs.indexer must be a nonempty argv")?;
    let ran = cx
        .tool(indexer)
        .args(args.iter().cloned())
        .dir(&directory)
        .purpose("Running the SCIP indexer")
        .run();
    drop(links);
    ran.map_err(failure::indexer)?;
    let bytes = read_file(&output, MAX_INDEX_BYTES)
        .with_context(|| format!("The SCIP indexer did not write an index to {}", output.display()))
        .map_err(|error| {
            failure::failing(
                &format!("The SCIP indexer wrote no index to read: pass {OUTPUT} in inputs.indexer where it takes its output's path"),
                None,
                error,
            )
        });
    if output.starts_with(&directory) {
        let _ = fs::remove_file(&output);
    }
    bytes
}

/// The checkout's installed `node_modules` directories, linked into a
/// materialized revision while its indexer runs and removed afterward.
///
/// Revisions are materialized without ignored files, so the packages the project
/// installed exist only in the repository checkout. Linking them at the same
/// relative paths lets an indexer resolve external types as it would in the
/// checkout, as the Node helper resolves the project's own packages there.
struct Links(Vec<PathBuf>);

impl Links {
    fn new(root: &Path, checkout: &Path, files: &[String]) -> Result<Self> {
        let mut links = Self(vec![]);
        let checkout = projections_extractor_sdk::canonical(checkout).context("Cannot resolve the repository checkout")?;
        if checkout == root {
            return Ok(links);
        }
        let mut directories = BTreeSet::from([String::new()]);
        for file in files {
            let mut parent = file.as_str();
            while let Some((directory, _)) = parent.rsplit_once('/') {
                if !directories.insert(directory.to_owned()) {
                    break;
                }
                parent = directory;
            }
        }
        for directory in directories {
            if directory.split('/').any(|segment| segment == "node_modules") {
                continue;
            }
            let installed = checkout.join(&directory).join("node_modules");
            let link = root.join(&directory).join("node_modules");
            if !fs::metadata(&installed).is_ok_and(|m| m.is_dir())
                || fs::symlink_metadata(&link).is_ok()
                || !fs::symlink_metadata(root.join(&directory)).is_ok_and(|m| m.is_dir())
            {
                continue;
            }
            symlink(&installed, &link).with_context(|| format!("Cannot link installed packages at {}", link.display()))?;
            links.0.push(link);
        }
        Ok(links)
    }
}

impl Drop for Links {
    fn drop(&mut self) {
        for link in &self.0 {
            let _ = fs::remove_file(link).or_else(|_| fs::remove_dir(link));
        }
    }
}

#[cfg(unix)]
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(windows)]
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_dir(target, link)
}

/// A symbol's identity without its package version, so a version bump alone
/// doesn't change which symbols a file refers to.
pub fn symbol_key(symbol: &str) -> String {
    match parse_symbol(symbol) {
        Ok(parsed) => format_symbol_with(
            parsed,
            SymbolFormatOptions {
                include_scheme: true,
                include_package_manager: true,
                include_package_name: true,
                include_package_version: false,
                include_descriptor: true,
            },
        ),
        Err(_) => symbol.to_owned(),
    }
}

/// The references from one file to the definitions in another.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Connection {
    /// Each reference: its line, its column and its symbol.
    pub references: BTreeSet<(i32, i32, String)>,
    /// The symbols referred to, by [`symbol_key`].
    pub symbols: BTreeSet<String>,
    /// The first [`MAX_EVIDENCE`] references' locations, as evidence.
    pub evidence: Vec<Value>,
}

/// A file's entity ID.
pub fn file_id(file: &str) -> String {
    format!("file:{}", percent(file))
}

/// The ID of the `references` relationship from the file `from` to the file `to`.
pub fn reference_id(from: &str, to: &str) -> String {
    format!("references:{}:{}", percent(from), percent(to))
}

/// What stages share: the revision they read, the index and its documents, where each symbol is defined, the
/// connections between files, and the entities, relationships and metadata they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The root ([`Options::root`]), repository-relative (empty for the repository's root), by [`STAGE_INDEX`] and
    /// [`STAGE_DOCUMENTS`]: where the indexer runs and the documents' paths start.
    pub prefix: String,
    /// The index, by [`STAGE_INDEX`]; [`STAGE_DOCUMENTS`] takes its documents.
    pub index: Index,
    /// Where the index came from, the extraction's `metadata.index`: its path, or `indexer`.
    pub source: String,
    /// Whether an indexer produced the index at this revision, so its documents may name files the revision doesn't
    /// have (generated or ignored), rather than being stale.
    pub generated: bool,
    /// Whether the index is present at the revision, by [`STAGE_INDEX`]: `false` when the declared index or root isn't.
    pub present: bool,
    /// Each document's occurrences, by its repository-relative file, by [`STAGE_DOCUMENTS`].
    pub documents: BTreeMap<String, Vec<Occurrence>>,
    /// The documents of files the revision doesn't have, left out, by [`STAGE_DOCUMENTS`].
    pub excluded: BTreeSet<String>,
    /// The files that define each symbol, by [`STAGE_DEFINITIONS`].
    pub definitions: BTreeMap<String, BTreeSet<String>>,
    /// The connections between files, by (from, to), by [`STAGE_REFERENCES`].
    pub connections: BTreeMap<(String, String), Connection>,
    /// How many references name symbols no indexed file defines, by [`STAGE_REFERENCES`].
    pub external_references: u64,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its source, index, tool, references, excluded documents and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            prefix: String::new(),
            index: Index::default(),
            source: String::new(),
            generated: false,
            present: true,
            documents: BTreeMap::new(),
            excluded: BTreeSet::new(),
            definitions: BTreeMap::new(),
            connections: BTreeMap::new(),
            external_references: 0,
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The index stage: the index `source` names, or the one its indexer writes (with trust) in `root` ([`Options`],
    /// each checked and normalized as its input is). No source fails, as a definition that names none does.
    pub fn read_index(&mut self, root: &str, source: Option<&Source>) -> Result<()> {
        self.prefix = options::index_root(root)?;
        let Some(source) = source else {
            return Err(options::no_source());
        };
        options::check_source(source)?;
        let (cx, root, files) = (self.cx, self.cx.root(), self.cx.files()?);
        let bytes = match source {
            Source::Index(index) => {
                self.source = index.to_owned();
                // A revision without the declared index (before it was added) references nothing.
                if !cx.subject_exists(index)? {
                    self.present = false;
                    return Ok(());
                }
                // Read from the repository's root, so a link in the project's own directories is refused too.
                path(root, index, false, false)
                    .and_then(|_| {
                        let repository = cx.repository_root().unwrap_or(root);
                        read_beneath(repository, &cx.repository_path(index)?, MAX_INDEX_BYTES)
                    })
                    .map_err(|error| {
                        failure::failing(
                            "The SCIP index can't be read: fix it, or set inputs.index to another",
                            Some(index),
                            error,
                        )
                    })?
            }
            Source::Indexer(argv) => {
                (self.source, self.generated) = ("indexer".into(), true);
                if !self.prefix.is_empty() && !cx.subject_exists(&self.prefix)? {
                    self.present = false;
                    return Ok(());
                }
                run_indexer(root, files, &self.prefix, argv, cx)?
            }
        };
        self.index = Index::parse_from_bytes(&bytes).context("Invalid SCIP index").map_err(|error| {
            failure::failing(
                "The SCIP index doesn't parse: generate it again with the project's SCIP indexer",
                self.index_path(),
                error,
            )
        })?;
        Ok(())
    }

    /// The committed index's path, where a failure in it is located: `None` for an indexer's.
    fn index_path(&self) -> Option<&str> {
        (!self.generated).then_some(self.source.as_str())
    }

    /// The failure of an index whose documents don't match the revision, for `summary` and the first error's `message`.
    fn stale(&self, summary: &str, message: String) -> anyhow::Error {
        let mut first = Diagnostic::new(message);
        if let Some(index) = self.index_path() {
            first = first.at(index, None);
        }
        fail(summary, Some(first))
    }

    /// The documents stage: each document's occurrences, by the file it is of, its path relative to `root`
    /// ([`Options::root`], checked and normalized as `inputs.root` is). A committed index naming a file the revision
    /// doesn't have is stale and fails; an indexer's is left out.
    pub fn read_documents(&mut self, root: &str) -> Result<()> {
        self.prefix = options::index_root(root)?;
        let files: BTreeSet<_> = self.cx.files()?.iter().map(String::as_str).collect();
        for document in std::mem::take(&mut self.index.documents) {
            let relative = repository_path(&document.relative_path)
                .with_context(|| format!("SCIP document path {:?}", document.relative_path))
                .map_err(|error| {
                    self.stale(
                        "The SCIP index names a file outside the repository: generate it again from the project's directory",
                        format!("{error:#}"),
                    )
                })?;
            if relative.is_empty() {
                return Err(self.stale(
                    "The SCIP index has a document without a path: generate it again with the project's SCIP indexer",
                    "SCIP document has an empty path".to_owned(),
                ));
            }
            let file = if self.prefix.is_empty() {
                relative
            } else {
                format!("{}/{relative}", self.prefix)
            };
            if !files.contains(file.as_str()) {
                // A fresh index of this revision can include generated or ignored
                // files; a supplied index naming a missing file is stale.
                if !self.generated {
                    return Err(self.stale(
                        "The SCIP index names files this revision doesn't have: generate it again for this revision",
                        format!("SCIP document {file} is absent from the revision"),
                    ));
                }
                self.excluded.insert(file);
                continue;
            }
            self.documents.entry(file).or_default().extend(document.occurrences);
        }
        Ok(())
    }

    /// The definitions stage: the files that define each symbol that isn't local.
    pub fn find_definitions(&mut self) -> Result<()> {
        for (file, occurrences) in &self.documents {
            for occurrence in occurrences {
                if occurrence.symbol_roles & SymbolRole::Definition as i32 != 0
                    && !occurrence.symbol.is_empty()
                    && !is_local_symbol(&occurrence.symbol)
                {
                    self.definitions.entry(occurrence.symbol.clone()).or_default().insert(file.clone());
                }
            }
        }
        Ok(())
    }

    /// The references stage: each file's references to the definitions in other files, and how many name symbols no
    /// indexed file defines.
    pub fn find_references(&mut self) -> Result<()> {
        let definition_roles = SymbolRole::Definition as i32 | SymbolRole::ForwardDefinition as i32;
        for (from, occurrences) in &self.documents {
            for occurrence in occurrences {
                if occurrence.symbol_roles & definition_roles != 0 || occurrence.symbol.is_empty() || is_local_symbol(&occurrence.symbol) {
                    continue;
                }
                let range = &occurrence.range;
                if !(matches!(range.len(), 3 | 4) && range.iter().all(|n| *n >= 0)) {
                    return Err(self.stale(
                        "The SCIP index has an occurrence without a valid range: generate it again with the project's SCIP indexer",
                        format!("SCIP occurrence in {from} has an invalid range {range:?}"),
                    ));
                }
                let Some(targets) = self.definitions.get(&occurrence.symbol) else {
                    self.external_references += 1;
                    continue;
                };
                for to in targets.iter().filter(|to| *to != from) {
                    let connection = self.connections.entry((from.clone(), to.clone())).or_default();
                    let reference = (range[0], range[1], occurrence.symbol.clone());
                    if connection.references.insert(reference) {
                        connection.symbols.insert(symbol_key(&occurrence.symbol));
                        if connection.evidence.len() < MAX_EVIDENCE {
                            connection.evidence.push(json!({"kind":"scip-reference","source":from,
                                "location":{"line":range[0]+1,"column":range[1]+1}}));
                        }
                    }
                }
            }
        }
        Ok(())
    }

    /// The graph stage: each connected file, and its references to each other file.
    pub fn draw(&mut self) -> Result<()> {
        let participating: BTreeSet<&String> = self.connections.keys().flat_map(|(a, b)| [a, b]).collect();
        self.entities.extend(participating.into_iter().map(|file| {
            json!({"id":file_id(file),"kind":"file","label":file,
                "confidence":"derived","evidence":[{"kind":"scip-document","source":file}]})
        }));
        self.relationships.extend(self.connections.iter().map(|((from, to), c)| {
            json!({
                "id":reference_id(from, to),"kind":"references",
                "from":file_id(from),"to":file_id(to),
                "data":{"references":c.references.len(),"symbolCount":c.symbols.len(),
                    "symbols":c.symbols.iter().take(MAX_SYMBOLS).collect::<Vec<_>>()},
                "confidence":"derived","evidence":c.evidence,
            })
        }));
        Ok(())
    }

    /// The extraction: the entities, the relationships and the metadata.
    fn extraction(self) -> Value {
        let tool = self
            .index
            .metadata
            .tool_info
            .as_ref()
            .map(|tool| json!({"name":tool.name,"version":tool.version}));
        let mut metadata = json!({
            "source":"SCIP definition and reference occurrences","index":self.source,"tool":tool,
            "externalReferences":self.external_references,"excludedDocuments":self.excluded.len(),
            "limitations":LIMITATIONS,
        });
        if let Some(metadata) = metadata.as_object_mut() {
            metadata.extend(self.metadata);
        }
        let mut extraction = extraction(SCHEMA, self.entities, self.relationships, Some(metadata));
        if self.present {
            // Present: an indexer run at the repository's root checks no anchor.
            extraction["presence"] = json!("present");
        }
        extraction
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    Ok(database.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
