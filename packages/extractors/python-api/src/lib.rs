//! The library `python-public-api` is built from: a Python package's public API, read statically.
//!
//! Finds the packages a project publishes from its `pyproject.toml` ([`layout`]), reads their modules through the
//! Context ([`modules`](mod@modules)) and has the shipped helper (`helper/python_public_api.py`) parse them with the standard
//! library's `ast` module, in an isolated interpreter that imports nothing of the project. No code of the examined
//! repository runs. Each step is a named [`Stage`] over an [`Api`], made by its factory: [`packages`]
//! ([`STAGE_PACKAGES`]), [`modules`](fn@modules) ([`STAGE_MODULES`]) and [`parse`] ([`STAGE_PARSE`]). [`defaults`] composes the
//! built-in from them, each given its part of [`Options`], the definition's inputs read once; a team puts its own
//! stages before or after them ([`Pipeline`]).

pub mod constants;
mod failure;
pub mod interpreter;
pub mod layout;
pub mod modules;
mod options;
mod pipeline;
pub mod requires;

pub use layout::Package;
pub use options::{Options, options};
pub use pipeline::{Apis, Pipeline, STAGE_MODULES, STAGE_PACKAGES, STAGE_PARSE, Stage, defaults, modules, packages, parse};

use anyhow::{Context as _, Result, ensure};
use constants::*;
use projections_extractor_sdk::{Context, Diagnostic, extraction, fail, parse_json};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::process::ExitCode;

/// The extractor the built-in is, which names its failures.
pub const EXTRACTOR: &str = "python-public-api";

/// One module the helper parses, with its source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Module {
    /// Its dotted import name: `acme.client.session`.
    pub name: String,
    /// Its file, relative to the project.
    pub path: String,
    /// Whether it is a package's `__init__`, whose relative imports start from the package itself.
    pub package: bool,
    /// Its source, as the revision holds it.
    pub source: String,
}

/// What the stages read and build: the packages, their modules, then the declarations.
pub struct Api<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The project's directory, relative to the repository ([`Options::root`]), by [`STAGE_PACKAGES`]; empty for its root.
    pub root: String,
    /// The import names [`Options::packages`] names, by [`STAGE_PACKAGES`]; empty to find them from the manifest.
    pub names: Vec<String>,
    /// The project's `pyproject.toml`, parsed, by [`STAGE_PACKAGES`], when the revision has one.
    pub manifest: Option<Value>,
    /// The packages read, by [`STAGE_PACKAGES`].
    pub packages: Vec<Package>,
    /// Whether the revision has no API: it lacks the manifest, or every package [`Options::packages`] names. Later stages
    /// do nothing, and the extraction is absent.
    pub absent: bool,
    /// Every package's modules, sorted by package then name, by [`STAGE_MODULES`].
    pub modules: Vec<Module>,
    /// The public declarations and the `contains` relationships between them, by [`STAGE_PARSE`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its ecosystem, analysis and packages.
    pub metadata: Map<String, Value>,
}

impl<'c> Api<'c> {
    /// Nothing read yet, for `cx`.
    pub fn new(cx: &'c Context) -> Self {
        Api {
            cx,
            root: String::new(),
            names: Vec::new(),
            manifest: None,
            packages: Vec::new(),
            absent: false,
            modules: Vec::new(),
            entities: Vec::new(),
            relationships: Vec::new(),
            metadata: Map::new(),
        }
    }

    /// [`STAGE_PACKAGES`]: reads the manifest in `root`, normalized as `inputs.root` is, and finds the packages
    /// ([`layout::locate`]): those `names` names, else those the manifest publishes ([`Options::root`],
    /// [`Options::packages`]).
    pub fn find_packages(&mut self, root: &str, names: &[String]) -> Result<()> {
        let cx = self.cx;
        self.root = options::project_root(root)?;
        options::check_packages(names)?;
        self.names = names.to_vec();
        let manifest_path = join(&self.root, PYPROJECT);
        let files = cx.files()?;
        let manifest_exists = if self.names.is_empty() {
            // The manifest is the subject: a revision without it (before the project was added) has no API.
            cx.subject_exists(&manifest_path)?
        } else {
            cx.exists(&manifest_path)?
        };
        if manifest_exists {
            let text = cx.read_source(&manifest_path).map_err(|error| {
                failure::failing(
                    "A pyproject.toml can't be read: save it as UTF-8, at most 32 MiB",
                    Some(&manifest_path),
                    error,
                )
            })?;
            let manifest = layout::manifest(&text)
                .map_err(|error| failure::toml("A pyproject.toml doesn't parse as TOML: fix it", &manifest_path, &text, error))?;
            self.manifest = Some(manifest);
        }
        if self.names.is_empty() && self.manifest.is_none() {
            self.absent = true;
            return Ok(());
        }
        self.packages = layout::locate(self.manifest.as_ref(), &self.names, &self.root, files);
        if self.names.is_empty() {
            if self.packages.is_empty() {
                return Err(fail(
                    "The project publishes no package this extractor finds: name the import packages in inputs.packages",
                    Some(
                        Diagnostic::new("No package is named after the project in src/ or beside it, and no build backend lists one")
                            .at(manifest_path, None),
                    ),
                ));
            }
        } else {
            for name in &self.names {
                let found = self.packages.iter().find(|package| &package.name == name);
                let anchor = found.map_or_else(
                    || join(&join(&self.root, SOURCE_DIRECTORY), &name.replace('.', "/")),
                    |package| package.path.clone(),
                );
                cx.subject_found(&anchor, found.is_some());
                // A declared one the revision lacks is a missing input even when another is there.
                if found.is_none() {
                    cx.missing_input(&anchor);
                }
            }
            self.absent = self.packages.is_empty();
        }
        Ok(())
    }

    /// [`STAGE_MODULES`]: lists each package's modules ([`modules::modules`]) and reads their sources.
    pub fn read_modules(&mut self) -> Result<()> {
        if self.absent {
            return Ok(());
        }
        let files = self.cx.files()?;
        for package in &self.packages {
            for module in modules::modules(package, files) {
                let source = self.cx.read_source(&module.path).map_err(|error| {
                    failure::failing(
                        "A module can't be read: save it as UTF-8, at most 32 MiB",
                        Some(&module.path),
                        error,
                    )
                })?;
                self.modules.push(Module {
                    name: module.name,
                    path: module.path,
                    package: module.package,
                    source,
                });
            }
        }
        Ok(())
    }

    /// [`STAGE_PARSE`]: has the helper parse [`Api::modules`] into the public declarations of [`Api::packages`].
    /// A module it can't parse fails the extraction, naming its line, and the Python the project requires when the
    /// interpreter is older; what it reads only partly (a computed `__all__`) is a warning. `python` names the
    /// interpreter ([`Options::python`]); without one, the first default launcher that runs the helper does.
    pub fn parse(&mut self, python: Option<&str>) -> Result<()> {
        if let Some(python) = python {
            options::check_python(python)?;
        }
        if self.absent {
            return Ok(());
        }
        let cx = self.cx;
        let modules: Vec<Value> = self
            .modules
            .iter()
            .map(|module| json!({"name": module.name, "path": module.path, "package": module.package, "source": module.source}))
            .collect();
        let packages: Vec<&str> = self.packages.iter().map(|package| package.name.as_str()).collect();
        let mut request = json!({"packages": packages, "modules": modules});
        let excluded = self.excluded()?;
        if !excluded.is_empty() {
            request["excluded"] = json!(excluded);
        }
        let model = run_helper(cx, &request, python)?;
        if let Some(error) = model.get("error") {
            let message = error["message"].as_str().unwrap_or("The Python helper failed");
            let (summary, message) = match self.too_old(error) {
                Some(unmet) => (
                    "The Python that parses the sources is older than the project requires: set inputs.python to a newer one",
                    format!("{message}. {unmet}"),
                ),
                None => (
                    "A module doesn't parse as Python: fix its syntax, or set inputs.python to the Python the project targets",
                    message.to_owned(),
                ),
            };
            let mut first = Diagnostic::new(message);
            if let Some(path) = error["path"].as_str() {
                first = first.at(path, error["line"].as_u64());
            }
            return Err(fail(summary, Some(first)));
        }
        for warning in model["warnings"].as_array().into_iter().flatten() {
            let mut diagnostic = Diagnostic::new(warning["message"].as_str().unwrap_or_default());
            if let Some(path) = warning["path"].as_str() {
                diagnostic = diagnostic.at(path, warning["line"].as_u64());
            }
            cx.warn(diagnostic);
        }
        self.entities = projections_extractor_sdk::array(&model["entities"], "entities")?.clone();
        self.relationships = projections_extractor_sdk::array(&model["relationships"], "relationships")?.clone();
        Ok(())
    }

    /// The modules of [`Api::packages`] a stage left out of [`Api::modules`]: nothing bound from them is API, so the
    /// helper writes no declaration for a name another module imports from one, rather than a re-export of it.
    pub fn excluded(&self) -> Result<Vec<String>> {
        let read: BTreeSet<&str> = self.modules.iter().map(|module| module.name.as_str()).collect();
        let files = self.cx.files()?;
        let mut excluded = Vec::new();
        for package in &self.packages {
            for module in modules::modules(package, files) {
                if !read.contains(module.name.as_str()) {
                    excluded.push(module.name);
                }
            }
        }
        Ok(excluded)
    }

    /// Keeps the declarations `keep` accepts, and drops every other one with all it contains (a class's members, a
    /// module's declarations) and the relationships to and from them.
    pub fn retain(&mut self, keep: impl Fn(&Value) -> bool) {
        let mut dropped: BTreeSet<String> = self
            .entities
            .iter()
            .filter(|entity| !keep(entity))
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
    }

    /// Why the helper's parse `error` is the interpreter being older than the project requires ([`requires::unmet`]):
    /// the helper reports the interpreter and its version with a module it can't parse.
    fn too_old(&self, error: &Value) -> Option<String> {
        let (interpreter, version) = (error["python"]["executable"].as_str()?, error["python"]["version"].as_str()?);
        let files = self.cx.files().ok()?;
        let read = |file: &str| {
            files
                .binary_search_by(|listed| listed.as_str().cmp(file))
                .ok()
                .and_then(|_| self.cx.read_source(file).ok())
        };
        requires::unmet(&requires::declared(self.manifest.as_ref(), &self.root, read)?, interpreter, version)
    }

    /// The extraction: absent for a revision without the API, else the declarations, each with its signature, and
    /// the packages read.
    pub fn extraction(self) -> Result<Value> {
        if self.absent {
            return Ok(extraction(SCHEMA, vec![], vec![], Some(json!({"ecosystem": ECOSYSTEM}))));
        }
        ensure!(
            self.entities.iter().all(|entity| entity["data"]["signature"].is_string()),
            "Every Python API declaration must have `data.signature`"
        );
        let found: Vec<Value> = self
            .packages
            .iter()
            .map(|package| json!({"name": package.name, "path": package.path, "foundBy": package.found_by}))
            .collect();
        let mut metadata = self.metadata;
        metadata.insert("ecosystem".to_owned(), json!(ECOSYSTEM));
        metadata.insert("analysis".to_owned(), json!(ANALYSIS));
        metadata.insert("packages".to_owned(), json!(found));
        let mut extraction = extraction(SCHEMA, self.entities, self.relationships, Some(Value::Object(metadata)));
        extraction["presence"] = json!("present");
        Ok(extraction)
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
    api.extraction()
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

/// Runs the helper on `request` from the helper's own directory, never the repository's: isolated and without `site`
/// ([`PYTHON_OPTIONS`]), the interpreter imports only its standard library. `python` ([`Options::python`]) names the
/// interpreter; without it, the first of [`DEFAULT_LAUNCHERS`] that runs the helper does ([`runs_python`]).
fn run_helper(cx: &Context, request: &Value, python: Option<&str>) -> Result<Value> {
    let helper = cx.helper(
        INSTALLED_HELPER,
        Path::new(env!("CARGO_MANIFEST_DIR")).join(HELPER_DIRECTORY).join(HELPER_FILE),
    )?;
    if !helper.is_file() {
        return Err(fail(
            "The Python helper that ships with Projections is missing: reinstall Projections",
            Some(Diagnostic::new(format!(
                "{EXTRACTOR} requires the Python helper shipped with Projections ({}); this distribution is incomplete",
                helper.display()
            ))),
        ));
    }
    let stdin = serde_json::to_string(request)?;
    let directory = helper.parent().map(Path::to_path_buf).unwrap_or_default();
    let path = cx.environment(&cx.granted()?).get("PATH").cloned();
    let repositories = repositories(cx);
    let run = |launcher: &[&str], purpose: Option<&str>| -> Result<String> {
        let interpreter = interpreter::resolve(launcher[0], path.as_deref(), &repositories);
        // A launcher of the defaults that can't run is one reason in the failure below.
        let interpreter = match purpose {
            Some(_) => interpreter.map_err(|error| {
                failure::failing(
                    "The Python inputs.python names can't run here: name one on PATH or by its absolute path, outside the repository",
                    None,
                    error,
                )
            })?,
            None => interpreter?,
        };
        let output = cx
            .tool(interpreter.to_string_lossy())
            .args(launcher[1..].iter().copied())
            .args(PYTHON_OPTIONS)
            .arg(helper.to_string_lossy())
            .dir(&directory)
            .stdin(stdin.as_str())
            .skip_trust_check()
            .purpose(purpose.unwrap_or_default())
            .run()?;
        Ok(output.stdout)
    };
    let output = match python {
        Some(python) => run(&[python], Some("Parsing the package's Python sources"))?,
        None => {
            let mut failures = Vec::new();
            let mut output = None;
            for launcher in DEFAULT_LAUNCHERS {
                // A launcher's failure is one reason in the message below, which already says what was being done.
                match run(launcher, None) {
                    Ok(written) if runs_python(&written) => {
                        output = Some(written);
                        break;
                    }
                    Ok(_) => failures.push(format!("{} wrote no JSON", launcher.join(" "))),
                    Err(error) => failures.push(format!("{error:#}")),
                }
            }
            match output {
                Some(output) => output,
                None => {
                    return Err(fail(
                        "No Python 3.9 or newer ran the parser: install Python 3, or set inputs.python to one",
                        Some(Diagnostic::new(format!(
                            "{EXTRACTOR} parses the sources with Python 3.9 or newer, but none of {} ran it ({}); install Python 3 or name it in inputs.python",
                            DEFAULT_LAUNCHERS.map(|launcher| launcher.join(" ")).join(", "),
                            failures.join("; ")
                        ))),
                    ));
                }
            }
        }
    };
    parse_json(&output).context("The Python helper did not write JSON")
}

/// Whether a launcher ran the helper: it wrote the helper's JSON. Anything else (Windows' Microsoft Store alias for
/// `python3`, which only prints where to install Python, or a Python 2 `python`, which can't parse the helper) didn't.
fn runs_python(output: &str) -> bool {
    output.trim_start().starts_with('{')
}

/// The directories holding the examined repository, canonical: its root and the working checkout, where there are
/// any on disk. No interpreter inside them runs ([`interpreter::resolve`]).
fn repositories(cx: &Context) -> Vec<std::path::PathBuf> {
    ["root", "checkout"]
        .iter()
        .filter_map(|key| cx.request()["repository"][*key].as_str())
        .filter_map(|directory| Path::new(directory).canonicalize().ok())
        .collect()
}

/// `relative` inside `directory`, both relative to the project; empty means the project itself.
fn join(directory: &str, relative: &str) -> String {
    if directory.is_empty() {
        relative.to_owned()
    } else {
        format!("{directory}/{relative}")
    }
}
