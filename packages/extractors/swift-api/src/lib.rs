//! The core of the `swift-public-api` built-in, public so a team composes its own API conventions on top of it rather
//! than fork it: the public declarations of a Swift package's modules, with their contract facts, from the compiler's
//! symbol graphs. It runs the project's own `swift package dump-symbol-graph` (with trust), which builds the package and
//! writes one symbol graph per module, or imports graphs generated elsewhere (by `swift build -emit-symbol-graph`,
//! `xcodebuild` or `swift-symbolgraph-extract`).
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory:
//! [`graphs_stage`] ([`STAGE_GRAPHS`]) reads or dumps the symbol graphs and chooses the modules ([`Options`]), [`reexports`]
//! ([`STAGE_REEXPORTS`]) leaves out what they re-export from outside the package, and [`declarations`]
//! ([`STAGE_DECLARATIONS`]) converts their public symbols into `api/v0` declarations. A team's conventions are stages of its own: one before [`STAGE_DECLARATIONS`] can leave symbols out of
//! the API (its underscored or `@_spi` declarations, say) or mark them; one after it can annotate the declarations.
//! [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_swift_api::{STAGE_DECLARATIONS, Stage, declared_name, defaults, retain_symbols};
//!
//! fn main() -> std::process::ExitCode {
//!     // Declarations whose names start with an underscore are the package's own, though public.
//!     let underscored = Stage::new("underscored", |database| {
//!         retain_symbols(&mut database.graphs, |symbol| !declared_name(symbol).starts_with('_'));
//!         Ok(())
//!     });
//!     projections_extractor_swift_api::run(|options| defaults(options).before(STAGE_DECLARATIONS, [underscored]))
//! }
//! ```

mod build;
mod locations;
mod mangled;
mod model;
mod options;
mod pipeline;
mod punycode;
mod reexported;

pub use mangled::declaring_module;
pub use model::{Sources, api};
pub use options::{Graphs, Options, options};
pub use pipeline::{
    Databases, Pipeline, STAGE_DECLARATIONS, STAGE_GRAPHS, STAGE_REEXPORTS, Stage, declarations, defaults, graphs_stage, reexports,
};
pub use reexported::leave_out_reexported;

use anyhow::{Context as _, Result, anyhow, bail};
use projections_extractor_sdk::{
    Context, Diagnostic, Failure, Scratch, ToolCommand, canonical, fail, parse_json, path, read_file, slashed,
};
use projections_extractor_swift_support::failure::{UNREAD_DUMP, failing};
use projections_extractor_swift_support::manifest::dump;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "swift-public-api";

/// The largest symbol graph read.
const MAX_GRAPH_BYTES: usize = 32 * 1024 * 1024;

/// What stages share: the revision they read, its symbol graphs, the modules to read and where their sources are, and
/// the entities, relationships and metadata they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The symbol graphs, one per module (and per extended module), by [`STAGE_GRAPHS`].
    pub graphs: Vec<Value>,
    /// The modules whose declarations are the API, by [`STAGE_GRAPHS`].
    pub modules: BTreeSet<String>,
    /// Where the package's source files are, for evidence, by [`STAGE_GRAPHS`].
    pub sources: Sources,
    /// The package's directory, relative to the repository (`inputs.packagePath`; `"."` for its root), by
    /// [`STAGE_GRAPHS`]: the project's files outside it are none of the package's.
    pub package: String,
    /// The extraction's entities and relationships, by [`STAGE_DECLARATIONS`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its ecosystem.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            graphs: vec![],
            modules: BTreeSet::new(),
            sources: Sources::default(),
            package: ".".to_owned(),
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// The graphs stage: the symbol graphs `graphs` imports, or those `swift package dump-symbol-graph` writes for the
    /// package in `package` (with trust), and the modules to read: `modules`, else the imported graphs' modules or the
    /// package's library products' targets ([`Options`], each checked as its input is). A revision without the package
    /// or the graphs has none.
    pub fn read_graphs(&mut self, package: &str, graphs: &Graphs, modules: Option<&[String]>) -> Result<()> {
        options::check(package, graphs, modules)?;
        // As the project's files are written (`./package/` is `package`), so it is compared with them.
        let package = normalized_package(package);
        let package = package.as_str();
        let (cx, root) = (self.cx, self.cx.root());
        let (imported, declared) = match graphs {
            Graphs::Imported(path) => (true, path.as_str()),
            Graphs::Dumped { .. } => (false, package),
        };
        let manifest = if package == "." {
            "Package.swift".to_owned()
        } else {
            format!("{}/Package.swift", package.trim_end_matches('/'))
        };
        // A revision without the package or the graphs (before they were added) has no API.
        if !cx.subject_exists(if imported { declared } else { manifest.as_str() })? {
            return Ok(());
        }
        let requested = modules.map(|modules| modules.iter().cloned().collect::<BTreeSet<_>>());
        let (graphs, modules, absolute) = if imported {
            let graphs = revision_graphs(cx, declared)?;
            let modules = requested.unwrap_or_else(|| {
                graphs
                    .iter()
                    .filter_map(|graph| graph["module"]["name"].as_str().map(str::to_owned))
                    .collect()
            });
            (graphs, modules, None)
        } else {
            let directory = path(root, package, false, false)
                .and_then(|directory| Ok(canonical(&directory)?))
                .map_err(|error| failing(options::PACKAGE_PATH, None, error))?;
            let Graphs::Dumped { swift, scratch } = graphs else {
                unreachable!("imported graphs are read above")
            };
            let (graphs, libraries) = dumped(cx, swift, scratch.as_deref(), &directory, &manifest, requested.as_ref())?;
            (graphs, requested.unwrap_or(libraries), Some(slashed(&directory)))
        };
        let base = if imported { "." } else { package };
        (self.graphs, self.modules) = (graphs, modules);
        self.sources = Sources {
            absolute,
            base: base.to_owned(),
        };
        self.package = package.to_owned();
        Ok(())
    }

    /// The re-exports stage: leaves out of the graphs the declarations the package's modules re-export from outside the
    /// package ([`leave_out_reexported`]), and declares each module they re-export from outside it as a `re-export` of
    /// the module that re-exports it. The package's modules are every graph's when they were dumped here, since
    /// SwiftPM writes none for dependencies. Imported graphs can hold its dependencies' too, so the package's are then
    /// the modules read and those that declare something in the package's files (the project's under its directory,
    /// never another package's beside it). Graphs imported without the package's sources (no Swift file but manifests
    /// under its directory) can't tell, so every graph's module is the package's
    /// and every location is in it; with its sources, a module that declares nothing there (a facade of re-exports
    /// alone) is still the package's only when it was read.
    pub fn separate_reexports(&mut self) -> Result<()> {
        if self.graphs.is_empty() {
            return Ok(());
        }
        // The package's own files: another package of the repository (a dependency beside it) is none of its.
        let directory = self.package.trim_end_matches('/');
        let files: BTreeSet<&str> = self
            .cx
            .files()?
            .iter()
            .map(String::as_str)
            .filter(|file| matches!(directory, "" | ".") || file.strip_prefix(directory).is_some_and(|rest| rest.starts_with('/')))
            .collect();
        let sources = &self.sources;
        let in_files = |uri: &str| project_file(uri, sources, &files);
        let graphed: BTreeSet<String> = self
            .graphs
            .iter()
            .filter_map(|graph| graph["module"]["name"].as_str().map(str::to_owned))
            .collect();
        // The modules that declare something the compiler located in the project's files, whichever graph holds it (a
        // module whose own graph wasn't imported included).
        let mut sourced = BTreeSet::new();
        for symbol in self
            .graphs
            .iter()
            .flat_map(|graph| graph["symbols"].as_array().into_iter().flatten())
        {
            if symbol["location"]["uri"].as_str().is_some_and(&in_files) {
                sourced.extend(declaring_module(symbol));
            }
        }
        let without_sources = !files.iter().any(|file| swift_source(file));
        let (package, anywhere) = if sources.absolute.is_some() {
            (graphed, false)
        } else if without_sources {
            (graphed, true)
        } else {
            (self.modules.union(&sourced).cloned().collect(), false)
        };
        let reexported = leave_out_reexported(&mut self.graphs, &package, |uri| anywhere || in_files(uri));
        for (module, sources) in reexported.iter().filter(|(module, _)| self.modules.contains(*module)) {
            for source in sources {
                let id = format!("swift:{module}/import {source}");
                self.entities.push(json!({
                    "id": id,
                    "kind": "re-export",
                    "label": source,
                    "data": {
                        "signature": format!("@_exported import {source}"),
                        "contract": {"declaration": "re-export", "term": "re-export", "visibility": "public", "source": source},
                    },
                    "confidence": "authoritative",
                }));
                self.relationships
                    .push(projections_extractor_sdk::relationship("contains", &format!("swift:{module}"), &id));
            }
        }
        Ok(())
    }

    /// The declarations stage: each module's public symbols as declarations, with their contract facts.
    pub fn declare(&mut self) -> Result<()> {
        let extraction = api(&self.graphs, &self.modules, &self.sources)?;
        for (key, items) in [("entities", &mut self.entities), ("relationships", &mut self.relationships)] {
            items.extend(extraction[key].as_array().into_iter().flatten().cloned());
        }
        Ok(())
    }
}

/// The relationships whose source can't be part of the API without their target: a member and its type, an extension
/// and the type it extends, a requirement and its protocol, a default implementation and the requirement it implements.
const DEPENDENT: [&str; 5] = [
    "memberOf",
    "extensionTo",
    "requirementOf",
    "optionalRequirementOf",
    "defaultImplementationOf",
];

/// A symbol's or a relationship end's precise identifier.
fn usr(value: &Value) -> Option<&str> {
    value.as_str().or_else(|| value["identifier"]["precise"].as_str())
}

/// Leaves out of `graphs` the symbols `keep` rejects, in any graph, and what can't be part of the API without them:
/// their members, extensions and requirements, and the default implementations of a rejected requirement (which would
/// otherwise stand in its place). Every relationship from or to one left out is dropped, in every graph. A stage before
/// [`STAGE_DECLARATIONS`] leaves symbols out of the API with it.
pub fn retain_symbols(graphs: &mut [Value], mut keep: impl FnMut(&Value) -> bool) {
    let mut removed: BTreeSet<String> = graphs
        .iter()
        .flat_map(|graph| graph["symbols"].as_array().into_iter().flatten())
        .filter(|symbol| !keep(symbol))
        .filter_map(|symbol| usr(symbol).map(str::to_owned))
        .collect();
    loop {
        let dependents: Vec<String> = graphs
            .iter()
            .flat_map(|graph| graph["relationships"].as_array().into_iter().flatten())
            .filter(|relationship| relationship["kind"].as_str().is_some_and(|kind| DEPENDENT.contains(&kind)))
            .filter(|relationship| usr(&relationship["target"]).is_some_and(|target| removed.contains(target)))
            .filter_map(|relationship| usr(&relationship["source"]).map(str::to_owned))
            .filter(|source| !removed.contains(source))
            .collect();
        if dependents.is_empty() {
            break;
        }
        removed.extend(dependents);
    }
    for graph in graphs {
        if let Some(symbols) = graph["symbols"].as_array_mut() {
            symbols.retain(|symbol| usr(symbol).is_none_or(|id| !removed.contains(id)));
        }
        if let Some(relationships) = graph["relationships"].as_array_mut() {
            relationships.retain(|relationship| {
                ["source", "target"]
                    .iter()
                    .all(|end| usr(&relationship[*end]).is_none_or(|id| !removed.contains(id)))
            });
        }
    }
}

/// The name a symbol declares, its path's last component: `_Storage` for `Box._Storage`. A symbol's title can be
/// qualified, so a convention about names reads this.
pub fn declared_name(symbol: &Value) -> &str {
    symbol["pathComponents"]
        .as_array()
        .and_then(|path| path.last())
        .and_then(Value::as_str)
        .unwrap_or_default()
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
    let mut metadata = database.metadata;
    metadata.insert("ecosystem".into(), json!("swift"));
    Ok(projections_extractor_sdk::extraction(
        "api/v0",
        database.entities,
        database.relationships,
        Some(Value::Object(metadata)),
    ))
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

/// Runs `swift package dump-symbol-graph` for the package in `directory` and
/// reads every graph it wrote, with the targets of the package's library
/// products (from `swift package dump-package` of its project-relative `manifest_path`). A run that fails after writing
/// the graphs of every module the extraction reads (`requested`, else the library
/// targets) still counts, with the failure as a warning: on Linux SwiftPM can't
/// emit graphs for the test modules it synthesizes, and exits 1 for that alone.
fn dumped(
    cx: &Context,
    swift: &str,
    scratch: Option<&str>,
    directory: &Path,
    manifest_path: &str,
    requested: Option<&BTreeSet<String>>,
) -> Result<(Vec<Value>, BTreeSet<String>)> {
    cx.require_trust().map_err(|error| {
        failing(
            "Building the package's symbol graphs runs the project's code, so it needs trust: review the projection, then pass --trust",
            None,
            error,
        )
    })?;
    let mut private = None;
    let scratch = match scratch {
        Some(scratch) => path(directory, scratch, false, true).map_err(|error| failing(options::SCRATCH_PATH, None, error))?,
        None => private.insert(Scratch::temporary("symbolgraph")?).0.clone(),
    };
    let package = |command: &[&str]| -> ToolCommand<'_> {
        let resolved = directory.join("Package.resolved").is_file().then_some("--force-resolved-versions");
        cx.tool(swift)
            .args(["package", "--package-path"])
            .arg(directory.to_string_lossy())
            .arg("--scratch-path")
            .arg(scratch.to_string_lossy())
            .args(resolved)
            .args(command.iter().copied())
            .dir(directory)
    };
    let manifest = dump::read(
        &package(&["dump-package"])
            .purpose("Evaluating the Swift package's manifest")
            .run_json()?,
    )
    .context("Not the `swift package dump-package` output this extractor reads")
    .map_err(|error| failing(UNREAD_DUMP, Some(manifest_path), error))?;
    let libraries: BTreeSet<String> = manifest
        .products
        .iter()
        .filter(|product| product.kind == "library")
        .flat_map(|product| product.targets.iter().cloned())
        .collect();
    let dumped = package(&[
        "dump-symbol-graph",
        "--skip-synthesized-members",
        "--minimum-access-level",
        "public",
        "--skip-inherited-docs",
    ])
    .purpose("Building the package's symbol graphs")
    .run()
    .map(|output| output.stdout);
    // A failed build is reported by its compiler errors, which the end of what SwiftPM said can leave out.
    let root = slashed(cx.root());
    // Only a private build directory is fresh, so only its graphs are this run's.
    let (output, failure) = match dumped {
        Ok(output) => (output, None),
        Err(error) if private.is_some() => match error.chain().find_map(|cause| cause.downcast_ref::<Failure>()) {
            Some(failure) => (String::from_utf8_lossy(&failure.stdout).into_owned(), Some(error)),
            None => return Err(error),
        },
        Err(error) => return Err(build::failed(cx, &root, error)),
    };
    let written = output
        .lines()
        .find_map(|line| line.trim().strip_prefix("Files written to "))
        .map(PathBuf::from);
    let read = written
        .or_else(|| find(&scratch))
        .ok_or_else(|| anyhow!("`swift package dump-symbol-graph` wrote no symbol graphs"))
        .and_then(|folder| graphs(&folder));
    let Some(failure) = failure else {
        let graphs = read.map_err(|error| {
            failing(
                "swift package dump-symbol-graph wrote no symbol graphs this extractor reads: check that swift build builds the package, or import symbol graphs with inputs.symbolGraphPath",
                None,
                error,
            )
        })?;
        return Ok((graphs, libraries));
    };
    let Ok(graphs) = read else {
        return Err(build::failed(cx, &root, failure));
    };
    let written: BTreeSet<&str> = graphs.iter().filter_map(|graph| graph["module"]["name"].as_str()).collect();
    let wanted = requested.unwrap_or(&libraries);
    if wanted.is_empty() || !wanted.iter().all(|module| written.contains(module.as_str())) {
        return Err(build::failed(cx, &root, failure));
    }
    cx.diagnose(&format!(
        "warning: `swift package dump-symbol-graph` failed but wrote the symbol graphs of {}: {failure:#}",
        wanted.iter().cloned().collect::<Vec<_>>().join(", ")
    ));
    Ok((graphs, libraries))
}

/// `package` (`inputs.packagePath`) as the project's files are written: no `.` or empty segment, and `"."` for the root.
fn normalized_package(package: &str) -> String {
    let segments: Vec<&str> = package.split('/').filter(|segment| !matches!(*segment, "" | ".")).collect();
    if segments.is_empty() { ".".to_owned() } else { segments.join("/") }
}

/// Whether a project file is Swift source: a `.swift` file other than a package manifest (`Package.swift`, or a
/// version-specific `Package@swift-5.9.swift`).
fn swift_source(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    name.ends_with(".swift") && name != "Package.swift" && !name.starts_with("Package@swift")
}

/// Whether a symbol graph location's `uri` is one of the project's `files`: the package's directory as the compiler saw
/// it, when it was dumped here, else any directory, for graphs generated elsewhere.
fn project_file(uri: &str, sources: &Sources, files: &BTreeSet<&str>) -> bool {
    let Some(path) = locations::uri_path(uri) else {
        return false;
    };
    let Some(absolute) = sources.absolute.as_deref() else {
        return path.match_indices('/').any(|(at, _)| files.contains(&path[at + 1..]));
    };
    let Some(relative) = path.strip_prefix(absolute).and_then(|relative| relative.strip_prefix('/')) else {
        return false;
    };
    if sources.base.is_empty() || sources.base == "." {
        files.contains(relative)
    } else {
        files.contains(format!("{}/{relative}", sources.base.trim_end_matches('/')).as_str())
    }
}

/// The `symbolgraph` folder under a build directory.
fn find(scratch: &Path) -> Option<PathBuf> {
    fs::read_dir(scratch)
        .ok()?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path().join("symbolgraph"))
        .find(|folder| folder.is_dir())
}

/// The `*.symbols.json` files directly in the revision's `folder`, read through
/// the revision's files: an ignored or untracked graph beside them is not
/// part of the revision, so it never changes the API.
fn revision_graphs(cx: &Context, folder: &str) -> Result<Vec<Value>> {
    let prefix = format!("{}/", folder.trim_end_matches('/'));
    let files: Vec<&String> = cx
        .files()?
        .iter()
        .filter(|file| file.ends_with(".symbols.json") && file.strip_prefix(&prefix).is_some_and(|name| !name.contains('/')))
        .collect();
    if files.is_empty() {
        return Err(fail(
            "inputs.symbolGraphPath holds no symbol graphs: generate the *.symbols.json files there, or set it to the directory that holds them",
            Some(Diagnostic::new(format!(
                "{folder} holds no *.symbols.json symbol graphs in the revision"
            ))),
        ));
    }
    files
        .into_iter()
        .map(|file| {
            let bytes = cx.read_bytes(file, MAX_GRAPH_BYTES)?;
            String::from_utf8(bytes)
                .context("Not UTF-8")
                .and_then(|text| parse_json(&text).context("Not a symbol graph"))
                .map_err(|error| {
                    failing(
                        "An imported symbol graph doesn't parse: generate the symbol graphs again",
                        Some(file),
                        error,
                    )
                })
        })
        .collect()
}

/// Every `*.symbols.json` the compiler wrote in `folder`, in name order.
fn graphs(folder: &Path) -> Result<Vec<Value>> {
    let mut files: Vec<PathBuf> = fs::read_dir(folder)
        .with_context(|| format!("Cannot read symbol graphs in {}", folder.display()))?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|file| file.to_string_lossy().ends_with(".symbols.json"))
        .collect();
    files.sort();
    if files.is_empty() {
        bail!("{} holds no *.symbols.json symbol graphs", folder.display());
    }
    files
        .iter()
        .map(|file| {
            let text = String::from_utf8(read_file(file, MAX_GRAPH_BYTES)?).context("A symbol graph isn't UTF-8")?;
            parse_json(&text).with_context(|| format!("{} isn't a symbol graph", file.display()))
        })
        .collect()
}
