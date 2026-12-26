//! The core of the `rust-public-api` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: a Rust crate's public API, from rustdoc's JSON output.
//!
//! Runs the project's own `cargo rustdoc` with a nightly toolchain (rustdoc JSON is unstable) and converts the
//! documented public items into `api/v0` declarations with the contract facts the Cargo SemVer reference's rules
//! inspect. A glob re-export of another crate (`pub use other::*`), and a named one of another crate in the workspace
//! (`pub use sibling::Item`), is expanded from that crate's own rustdoc JSON, as rustdoc's HTML shows it. A
//! pre-generated rustdoc JSON file can be imported instead.
//!
//! The built-in is [`defaults`], a composition of named stages over an [`Api`], each made by its factory, the
//! definition's inputs read once into [`Options`] ([`options`]): [`STAGE_RUSTDOC`] ([`rustdoc_stage`]) reads the
//! crate's rustdoc JSON (and that of the crates its re-exports expand), and [`STAGE_DECLARATIONS`] ([`declarations`])
//! converts it. A team's
//! conventions are stages of its own after it: [`Api::item`] is the rustdoc item an entity is drawn from (its `attrs`,
//! its `deprecation`), and [`Api::retain`] drops declarations with all they contain. [`run`] runs a composition as an
//! extractor.

mod cargo;
mod failure;
mod model;
mod options;
mod pipeline;

pub use model::{Converted, Dependency, FORMAT_VERSIONS, api, convert};
pub use options::{Build, DEFAULT_CARGO, DEFAULT_MANIFEST, Options, options};
pub use pipeline::{Apis, Pipeline, STAGE_DECLARATIONS, STAGE_RUSTDOC, Stage, declarations, defaults, rustdoc_stage};

use cargo::{Cargo, dependencies, read_rustdoc};

use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, Diagnostic, Scratch, fail, parse_json, path, read_json, slashed};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "rust-public-api";

/// The extraction schema.
const SCHEMA: &str = "api/v0";

/// The largest rustdoc JSON document read, which includes paths into std.
pub(crate) const MAX_RUSTDOC_BYTES: usize = 32 * 1024 * 1024;

const MISSING: &str = "The rustup toolchain isn't installed, and this extractor never installs one: install inputs.toolchain \
    with rustup toolchain install, and grant RUSTUP_HOME and CARGO_HOME in execution.environment when rustup isn't in your home directory";
const NIGHTLY: &str = "rustdoc's JSON output requires a nightly toolchain: set inputs.toolchain to an installed nightly, such as \
    nightly-2026-09-17, or import a generated file with inputs.rustdocJson";

/// What the stages read and build: the crate's rustdoc JSON, then its declarations.
pub struct Api<'c> {
    /// The extractor's context: the checkout.
    pub cx: &'c Context,
    /// The extraction a revision without the crate has (no manifest, `rustdocJson` or `package`), by [`STAGE_RUSTDOC`];
    /// later stages do nothing.
    pub absent: Option<Value>,
    /// The crate's rustdoc JSON, the crates' its re-exports expand, what couldn't be documented and the directory span
    /// paths are relative to, by [`STAGE_RUSTDOC`].
    pub documentation: Option<Documentation>,
    /// The rustdoc JSON file the documentation was imported from, if it was, by [`STAGE_RUSTDOC`]: where a problem
    /// converting it is.
    pub imported: Option<String>,
    /// The declarations and the `contains` relationships between them, by [`STAGE_DECLARATIONS`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// The extraction's metadata (its crate, version, rustdoc format and limitations), by [`STAGE_DECLARATIONS`].
    pub metadata: Map<String, Value>,
    /// The rustdoc item each entity is drawn from, by [`STAGE_DECLARATIONS`] ([`Api::item`]).
    pub sources: BTreeMap<String, (usize, String)>,
}

impl<'c> Api<'c> {
    /// Nothing read yet, for `cx`.
    pub fn new(cx: &'c Context) -> Self {
        Api {
            cx,
            absent: None,
            documentation: None,
            imported: None,
            entities: Vec::new(),
            relationships: Vec::new(),
            metadata: Map::new(),
            sources: BTreeMap::new(),
        }
    }

    /// [`STAGE_RUSTDOC`]: imports the rustdoc JSON file `rustdoc_json` names ([`Options::rustdoc_json`]), or runs
    /// `cargo rustdoc` for the package's library as `build` says ([`Options::build`]) and reads its JSON, then that of
    /// each crate its glob re-exports, or named re-exports of a workspace crate, read from. Each is checked as its input
    /// is before anything is read.
    pub fn read_rustdoc(&mut self, rustdoc_json: Option<&str>, build: &Build) -> Result<()> {
        let cx = self.cx;
        let root = cx.root();
        let declared = match rustdoc_json {
            Some(file) => {
                options::check_rustdoc_json(file)?;
                file
            }
            None => {
                options::check_build(build)?;
                build.manifest_path.as_str()
            }
        };
        // A revision without the declared rustdoc JSON or manifest (before it was added) has no API.
        if !cx.subject_exists(declared)? {
            self.absent = Some(projections_extractor_sdk::extraction(
                SCHEMA,
                vec![],
                vec![],
                Some(json!({"ecosystem": "rust"})),
            ));
            return Ok(());
        }
        // Nor does one without the requested package: a crate a change adds or removes.
        if rustdoc_json.is_none()
            && let Some(package) = &build.package
            && !declares_package(cx, package)?
        {
            cx.missing_input(package);
            let mut absent = projections_extractor_sdk::extraction(SCHEMA, vec![], vec![], Some(json!({"ecosystem": "rust"})));
            absent["presence"] = "absent".into();
            self.absent = Some(absent);
            return Ok(());
        }
        self.documentation = Some(match rustdoc_json {
            Some(_) => Documentation {
                document: read_json(root, declared).map_err(|error| {
                    failure::failing(
                        "The rustdoc JSON file doesn't read as JSON: generate it again with rustdoc's JSON output",
                        Some(declared),
                        error,
                    )
                })?,
                dependencies: Vec::new(),
                limitations: BTreeSet::new(),
                base: ".".to_owned(),
            },
            None => rustdoc(cx, build)?,
        });
        self.imported = rustdoc_json.map(str::to_owned);
        Ok(())
    }

    /// [`STAGE_DECLARATIONS`]: converts the rustdoc JSON into the crate's declarations ([`convert`]), with what couldn't
    /// be documented among its limitations.
    pub fn convert(&mut self) -> Result<()> {
        let Some(documentation) = &self.documentation else {
            return Ok(());
        };
        // An imported file is where its problem is.
        let imported = self.imported.as_deref();
        let converted = convert(&documentation.document, &documentation.dependencies, &documentation.base).map_err(|error| {
            failure::failing(
                "The rustdoc JSON isn't rustdoc's output as this extractor reads it: generate it again with rustdoc's JSON output",
                imported,
                error,
            )
        })?;
        let mut extraction = converted.extraction;
        if !documentation.limitations.is_empty() {
            let mut limitations = documentation.limitations.clone();
            for limitation in extraction["metadata"]["limitations"].as_array().into_iter().flatten() {
                limitations.extend(limitation.as_str().map(str::to_owned));
            }
            extraction["metadata"]["limitations"] = json!(limitations);
        }
        self.entities = std::mem::take(extraction["entities"].as_array_mut().context("converted entities")?);
        self.relationships = std::mem::take(extraction["relationships"].as_array_mut().context("converted relationships")?);
        self.metadata = std::mem::take(extraction["metadata"].as_object_mut().context("converted metadata")?);
        self.sources = converted.sources;
        Ok(())
    }

    /// The rustdoc item entity `id` is drawn from, as its document's `index` holds it (its `attrs`, `deprecation`,
    /// `docs` and `inner`), by [`STAGE_DECLARATIONS`].
    pub fn item(&self, id: &str) -> Option<&Value> {
        let documentation = self.documentation.as_ref()?;
        let (document, item) = self.sources.get(id)?;
        let document = match document {
            0 => &documentation.document,
            other => &documentation.dependencies.get(other - 1)?.document,
        };
        document["index"].get(item)
    }

    /// Keeps the declarations `keep` accepts, and drops every other one with all it contains (a module's items, a
    /// type's fields and methods, a trait's items) and the relationships to and from them.
    pub fn retain(&mut self, keep: impl Fn(&Api, &Value) -> bool) {
        let mut dropped: BTreeSet<String> = self
            .entities
            .iter()
            .filter(|entity| !keep(self, entity))
            .filter_map(|entity| entity["id"].as_str().map(str::to_owned))
            .collect();
        loop {
            let contained: Vec<String> = self
                .relationships
                .iter()
                .filter(|relationship| relationship["kind"] == CONTAINS)
                .filter(|relationship| relationship["from"].as_str().is_some_and(|from| dropped.contains(from)))
                .filter_map(|relationship| relationship["to"].as_str().map(str::to_owned))
                .filter(|to| !dropped.contains(to))
                .collect();
            if contained.is_empty() {
                break;
            }
            dropped.extend(contained);
        }
        let kept = |id: &Value| id.as_str().is_none_or(|id| !dropped.contains(id));
        self.entities.retain(|entity| kept(&entity["id"]));
        self.relationships
            .retain(|relationship| kept(&relationship["from"]) && kept(&relationship["to"]));
        self.sources.retain(|id, _| !dropped.contains(id));
    }

    /// The extraction: absent for a revision without the crate, else the declarations.
    pub fn extraction(self) -> Value {
        if let Some(absent) = self.absent {
            return absent;
        }
        projections_extractor_sdk::extraction(SCHEMA, self.entities, self.relationships, Some(Value::Object(self.metadata)))
    }
}

/// The relationship from a module, type or trait to the declarations it holds.
const CONTAINS: &str = "contains";

/// The extraction `compose(options)` builds from the revision `cx` examines, the definition's inputs read into
/// [`Options`] first: the built-in's, for [`defaults`].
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
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`; an extension's is
/// `run(|options| defaults(options)…)` with stages of its own.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

/// A crate's rustdoc JSON, the JSON of the crates its re-exports read from
/// that are expanded, what couldn't be documented, and the directory (relative to the root)
/// rustdoc's span paths are relative to.
pub struct Documentation {
    pub document: Value,
    pub dependencies: Vec<model::Dependency>,
    pub limitations: BTreeSet<String>,
    pub base: String,
}

/// Whether a `Cargo.toml` in the revision names package `name` in its `[package]` table.
fn declares_package(cx: &Context, name: &str) -> Result<bool> {
    for file in cx.files()?.iter().filter(|file| file.rsplit('/').next() == Some("Cargo.toml")) {
        let manifest = cx
            .read_source(file)
            .map_err(|error| failure::failing("A Cargo.toml can't be read: save it as UTF-8, at most 32 MiB", Some(file), error))?;
        if package_name(&manifest).as_deref() == Some(name) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The `[package] name` a manifest declares, read line by line.
fn package_name(manifest: &str) -> Option<String> {
    let mut section = "";
    for line in manifest.lines().map(|line| line.split('#').next().unwrap_or_default().trim()) {
        if line.starts_with('[') {
            section = line;
        } else if section == "[package]"
            && let Some((key, value)) = line.split_once('=')
            && key.trim() == "name"
        {
            return Some(value.trim().trim_matches(['"', '\'']).to_owned());
        }
    }
    None
}

/// Runs `cargo rustdoc` for the package's library and reads its JSON output,
/// then that of each crate its glob re-exports, or named re-exports of a
/// workspace crate, read from. The base is the
/// workspace root's directory relative to the root: Cargo runs rustdoc there,
/// so its span paths are relative to it, even when `manifestPath` is a
/// member's manifest. It runs as `build` says ([`Options::build`], checked as its inputs are), after the trust it
/// requires.
pub fn rustdoc(cx: &Context, build: &Build) -> Result<Documentation> {
    cx.require_trust()?;
    options::check_build(build)?;
    let root = cx.root();
    let manifest_input = build.manifest_path.as_str();
    let manifest = path(root, manifest_input, false, false).map_err(|error| options::invalid("manifestPath", &error))?;
    let scratch = Scratch::temporary("rustdoc")?;
    let mut switches = Vec::new();
    for (on, flag) in [
        (build.all_features, "--all-features"),
        (build.no_default_features, "--no-default-features"),
    ] {
        if on {
            switches.push(flag.to_owned());
        }
    }
    // rustup never installs a toolchain mid-extraction: concurrent extractions would each download it into
    // whatever rustup home they find, and could leave it half installed.
    let mut overrides = BTreeMap::from([("RUSTUP_AUTO_INSTALL".to_owned(), "0".to_owned())]);
    if let Some(toolchain) = &build.toolchain {
        overrides.insert("RUSTUP_TOOLCHAIN".to_owned(), toolchain.clone());
    }
    // Each list in Cargo's encoded form, which keeps a flag with spaces whole; it takes the place of `RUSTFLAGS` (or
    // `RUSTDOCFLAGS`) and `build.rustflags`, as docs.rs's `rustc-args` and `rustdoc-args` do.
    for (flags, variable) in [
        (&build.rustflags, "CARGO_ENCODED_RUSTFLAGS"),
        (&build.rustdocflags, "CARGO_ENCODED_RUSTDOCFLAGS"),
    ] {
        if let Some(flags) = flags {
            overrides.insert(variable.to_owned(), flags.join("\u{1f}"));
        }
    }
    let cargo = Cargo {
        cx,
        root,
        program: build.cargo_path.clone(),
        manifest: manifest.to_string_lossy().into_owned(),
        package: build.package.clone(),
        features: build.features.clone(),
        switches,
        target: scratch.0.clone(),
        overrides,
    };
    cargo.rustdoc(cargo.package.as_deref(), cargo.selection(false)).map_err(|error| {
        let detail = format!("{error:#}");
        if detail.contains("is not installed") && detail.contains("toolchain") {
            failure::failing(MISSING, None, error)
        } else if detail.contains("only accepted on the nightly") || detail.contains("unstable-options") {
            failure::failing(NIGHTLY, None, error)
        } else {
            error
        }
    })?;
    let documents: Vec<_> = fs::read_dir(scratch.0.join("doc"))
        .context("`cargo rustdoc` wrote no documentation")
        .map_err(|error| {
            failure::failing(
                "cargo rustdoc wrote no documentation: check that the package has a library, and select it with inputs.package",
                None,
                error,
            )
        })?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|file| file.extension().is_some_and(|extension| extension == "json"))
        .collect();
    let [document] = documents.as_slice() else {
        return Err(fail(
            "cargo rustdoc documented more than one library: select one with inputs.package",
            Some(Diagnostic::new(format!(
                "`cargo rustdoc` wrote {} JSON documents; select one library with `inputs.package`",
                documents.len()
            ))),
        ));
    };
    let document = read_rustdoc(document)?;
    let argv = vec![
        cargo.program.clone(),
        "metadata".into(),
        "--no-deps".into(),
        "--format-version".into(),
        "1".into(),
        "--manifest-path".into(),
        cargo.manifest.clone(),
    ];
    let metadata =
        parse_json(&cargo.run(argv, Some("Documenting the crate's public API"))?).context("`cargo metadata` wrote invalid JSON")?;
    let workspace = metadata["workspace_root"]
        .as_str()
        .context("`cargo metadata` names no workspace root")?;
    let base = within(root, Path::new(workspace))
        .or_else(|| Path::new(manifest_input).parent().map(slashed).filter(|parent| !parent.is_empty()))
        .unwrap_or_else(|| ".".into());
    let (dependencies, limitations) = dependencies(&cargo, &document, &metadata)?;
    Ok(Documentation {
        document,
        dependencies,
        limitations,
        base,
    })
}

/// `directory` relative to `root` (`.` for the root itself), when it is inside it.
fn within(root: &Path, directory: &Path) -> Option<String> {
    let relative = match directory.strip_prefix(root) {
        Ok(relative) => relative.to_path_buf(),
        Err(_) => directory
            .canonicalize()
            .ok()?
            .strip_prefix(root.canonicalize().ok()?)
            .ok()?
            .to_path_buf(),
    };
    let relative = slashed(&relative);
    Some(if relative.is_empty() { ".".into() } else { relative })
}

#[cfg(test)]
mod tests;
