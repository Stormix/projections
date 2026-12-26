//! The core of the `aspire-app-model` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: the resources an Aspire AppHost declares and how they depend on each other, read from its C# source
//! without the .NET SDK.
//!
//! An AppHost is a project (or file-based app) whose source calls `DistributedApplication.CreateBuilder`. Each
//! `builder.Add*("name")` is a resource (a project, container, executable, database, cache, broker, parameter …), each
//! `.WithReference(x)` and `.WaitFor(x)` a relationship, and each AppHost a boundary around its resources. See `model`
//! for how far the source is evaluated.
//!
//! The built-in is [`defaults`], a composition of named stages over an [`AppModel`], each made by its factory:
//! [`hosts`] ([`STAGE_HOSTS`]) finds the AppHosts among the files [`Options`] select and what they read, [`evaluate`]
//! ([`STAGE_EVALUATE`]) evaluates their source with the resource [`Kinds`] it's made with, and [`graph`]
//! ([`STAGE_GRAPH`]) draws them. The definition's inputs are read once, into [`Options`], and a stage gets its part when
//! it's made. A team's conventions are its own: the methods of its own integration packages are kinds the evaluate
//! stage it makes in place of the built-in's names ([`STAGE_EVALUATE`]), and a stage after it changes the resources
//! read. [`run`] runs a composition as an
//! extractor.

mod constants;
mod failure;
mod graph;
mod kinds;
mod lexer;
mod model;
mod msbuild;
mod options;
mod parse;
mod pipeline;
mod scope;

pub use kinds::Kinds;
pub use model::{AppHost, Edge, Resource, Unresolved};
pub use options::{Options, options};
pub use pipeline::{AppModels, Pipeline, STAGE_EVALUATE, STAGE_GRAPH, STAGE_HOSTS, Stage, defaults, evaluate, graph, hosts};
pub use scope::scope;

use anyhow::Result;
use constants::Constants;
use projections_extractor_sdk::{Context, basename, globs, parent};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "aspire-app-model";

/// Build output, never source.
const DEFAULT_EXCLUDES: [&str; 2] = ["**/bin/**", "**/obj/**"];

/// Whether C# source declares an AppHost: it calls `DistributedApplication.CreateBuilder`.
pub fn declares_app_host(source: &str) -> bool {
    model::declares_app_host(source)
}

/// One AppHost, as [`STAGE_HOSTS`] finds it: its app model, the files that declare it with their sources, and the other
/// files of its project whose helper methods its calls are followed into.
#[derive(Debug)]
pub struct Host {
    pub app: AppHost,
    pub sources: Vec<(String, String)>,
    pub helpers: Vec<(String, String)>,
}

/// What the stages read and build: the AppHosts, their resources, then the extraction.
pub struct AppModel<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The AppHosts, by directory, by [`STAGE_HOSTS`]; their resources and relationships by [`STAGE_EVALUATE`].
    pub hosts: Vec<Host>,
    /// The extraction, by [`STAGE_GRAPH`].
    pub extraction: Value,
}

impl<'c> AppModel<'c> {
    /// Nothing read yet, for `cx`.
    pub fn new(cx: &'c Context) -> Self {
        AppModel {
            cx,
            hosts: Vec::new(),
            extraction: Value::Null,
        }
    }

    /// [`STAGE_HOSTS`]: finds the AppHosts among the C# files `include` selects but `exclude` doesn't (skipping test
    /// projects unless `tests`), as [`Options`] give them, and reads each one's project, the constants its names may
    /// be, and its helper files.
    pub fn find_hosts(&mut self, include: &[String], exclude: &[String], tests: bool) -> Result<()> {
        let cx = self.cx;
        let include = globs(Some(&json!(include)), "inputs.include").map_err(|error| options::invalid_globs("include", error))?;
        let mut exclude = globs(Some(&json!(exclude)), "inputs.exclude").map_err(|error| options::invalid_globs("exclude", error))?;
        exclude.extend(globs(Some(&json!(DEFAULT_EXCLUDES)), "default excludes")?);
        let files = cx.files()?;
        let excluded = |file: &str| exclude.iter().any(|glob| glob.is_match(file));
        let sources: Vec<&str> = files
            .iter()
            .map(String::as_str)
            .filter(|file| file.ends_with(".cs"))
            .filter(|file| include.is_empty() || include.iter().any(|glob| glob.is_match(file)))
            .filter(|file| !excluded(file))
            .filter(|file| tests || !msbuild::in_test_directory(file))
            .collect();
        let projects = project_files(files);
        let mut known_tests = BTreeMap::new();
        let mut apps: BTreeMap<String, (AppHost, Vec<(String, String)>)> = BTreeMap::new();
        for file in sources {
            let source = cx.read_source(file).map_err(|error| {
                failure::failing(
                    "A C# file can't be read: fix it, or leave it out with inputs.exclude",
                    Some(file),
                    error,
                )
            })?;
            if !declares_app_host(&source) {
                continue;
            }
            if !tests && msbuild::in_test_project(cx, &projects, file, &mut known_tests) {
                continue;
            }
            let directory = parent(file).to_owned();
            let (app, read) = match apps.get_mut(&directory) {
                Some(entry) => entry,
                None => {
                    let app = app_host(cx, files, &projects, &directory)?;
                    apps.entry(directory.clone()).or_insert((app, Vec::new()))
                }
            };
            app.files.push(file.to_owned());
            project_directives(app, &source);
            read.push((file.to_owned(), source));
        }
        let mut constant_sources: BTreeMap<&str, Option<String>> = BTreeMap::new();
        for (_, (mut app, read)) in apps {
            // The const fields its names may be: its own project's (or a file-based AppHost's own files') and the
            // projects' it references, each only the files that project owns, not a project nested in its directory.
            let own = app.project.as_ref().map(|_| app.directory.as_str());
            let directories: Vec<&str> = own.into_iter().chain(app.references.iter().map(String::as_str)).collect();
            let read_here: Vec<&str> = files
                .iter()
                .map(String::as_str)
                .filter(|file| file.ends_with(".cs") && !excluded(file))
                .filter(|file| {
                    read.iter().any(|(read, _)| read == file) || directories.contains(&msbuild::project_directory(&projects, file))
                })
                .collect();
            for file in &read_here {
                constant_sources
                    .entry(file)
                    .or_insert_with(|| cx.read_source(file).ok().filter(|source| constants::may_declare(source)));
            }
            // The AppHost's own files are compiled with its project's symbols; another project's may define others.
            let own_symbols = app.symbols.clone();
            let own_directory = app.project.as_ref().map(|_| app.directory.clone());
            app.constants = Constants::read_with(
                read_here
                    .iter()
                    .filter_map(|file| Some((*file, constant_sources.get(file)?.as_deref()?))),
                |file| (own_directory.as_deref() == Some(msbuild::project_directory(&projects, file))).then_some(&own_symbols),
            );
            let helpers = helper_sources(cx, files, &projects, &app, &read, &excluded);
            self.hosts.push(Host {
                app,
                sources: read,
                helpers,
            });
        }
        Ok(())
    }

    /// [`STAGE_EVALUATE`]: evaluates each AppHost's files in order, with `kinds`, into its resources, their
    /// relationships and what can't be resolved statically.
    pub fn evaluate(&mut self, kinds: &Kinds) -> Result<()> {
        for host in &mut self.hosts {
            host.app.kinds = kinds.clone();
            for (file, source) in &host.sources {
                model::evaluate_with(&mut host.app, file, source, &host.helpers);
            }
        }
        Ok(())
    }

    /// [`STAGE_GRAPH`]: draws each AppHost as a boundary around its resources and their relationships. A revision without
    /// an AppHost is absent; calls that couldn't be resolved are reported.
    pub fn draw(&mut self) -> Result<()> {
        let hosts: Vec<&AppHost> = self.hosts.iter().map(|host| &host.app).collect();
        let unresolved: usize = hosts.iter().map(|app| app.unresolved.len()).sum();
        if unresolved > 0 {
            self.cx.diagnose(&format!(
                "{unresolved} AppHost calls couldn't be resolved statically; they are listed in metadata.unresolved"
            ));
        }
        let mut extraction = graph::graph(&hosts);
        if hosts.is_empty() {
            self.cx.missing_input("**/*.cs");
            extraction["presence"] = json!("absent");
        } else {
            extraction["presence"] = json!("present");
        }
        self.extraction = extraction;
        Ok(())
    }
}

/// The extraction `compose(options)` builds from the revision `cx` examines, the definition's inputs read into
/// [`Options`] first.
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut model = AppModel::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut model)?;
    }
    Ok(model.extraction)
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

/// The other C# files of an AppHost's project (none for a file-based AppHost, which is one file), whose helper methods
/// its calls are followed into: those that name a builder or resource builder type, as a helper's parameters do.
fn helper_sources(
    cx: &Context,
    files: &[String],
    projects: &BTreeMap<String, Vec<String>>,
    app: &AppHost,
    read: &[(String, String)],
    excluded: &dyn Fn(&str) -> bool,
) -> Vec<(String, String)> {
    if app.project.is_none() {
        return Vec::new();
    }
    let prefix = if app.directory == "." {
        String::new()
    } else {
        format!("{}/", app.directory)
    };
    files
        .iter()
        .filter(|file| file.ends_with(".cs") && file.starts_with(&prefix) && !excluded(file))
        .filter(|file| !read.iter().any(|(read, _)| read == *file))
        // Not a project nested in the AppHost's directory.
        .filter(|file| msbuild::project_directory(projects, file) == app.directory)
        .filter_map(|file| {
            let source = cx.read_source(file).ok()?;
            // Or that declares an enum or extension members, which the catalogs its names come from are.
            let read = ["IDistributedApplicationBuilder", "IResourceBuilder"]
                .iter()
                .any(|word| source.contains(word))
                || declares(&source, "enum", |next| next.is_whitespace())
                || declares(&source, "extension", |next| next == '(' || next == '<');
            read.then(|| (file.clone(), source))
        })
        .collect()
}

/// Whether `source` has the keyword `word` as a word, followed (after any whitespace) by a character `next` accepts.
fn declares(source: &str, word: &str, next: impl Fn(char) -> bool) -> bool {
    source.match_indices(word).any(|(at, _)| {
        let before = source[..at].chars().next_back();
        let rest = &source[at + word.len()..];
        let following = if word == "enum" {
            rest.chars().next()
        } else {
            rest.trim_start().chars().next()
        };
        before.is_none_or(|before| !(before.is_alphanumeric() || before == '_')) && following.is_some_and(&next)
    })
}

/// The project files of `files`: each directory's (`.csproj` files, by directory).
fn project_files(files: &[String]) -> BTreeMap<String, Vec<String>> {
    let mut projects: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for file in files.iter().filter(|file| file.ends_with(".csproj")) {
        projects.entry(parent(file).to_owned()).or_default().push(file.clone());
    }
    projects
}

/// An AppHost in `directory`: its project file, if it has one, and the projects that file references.
fn app_host(cx: &Context, files: &[String], projects: &BTreeMap<String, Vec<String>>, directory: &str) -> Result<AppHost> {
    let project = files
        .iter()
        .find(|file| file.ends_with(".csproj") && parent(file) == directory)
        .cloned();
    let label = match &project {
        Some(project) => basename(project).trim_end_matches(".csproj").to_owned(),
        None if directory == "." => "AppHost".to_owned(),
        None => basename(directory).to_owned(),
    };
    let mut app = AppHost {
        directory: directory.to_owned(),
        label,
        project: project.clone(),
        project_files: projects
            .iter()
            .filter_map(|(directory, found)| match found.as_slice() {
                [one] => Some((directory.clone(), one.clone())),
                _ => None,
            })
            .collect(),
        ..AppHost::default()
    };
    if let Some(project) = project {
        let text = cx
            .read_source(&project)
            .map_err(|error| failure::failing("An AppHost's project file can't be read: fix it", Some(&project), error))?;
        // The symbols its `#if`s read: what the project file, and the `Directory.Build.props` and `.targets` imported
        // around it, define.
        let read = |file: &str| cx.read_source(file).ok();
        let mut texts = msbuild::imported(files, directory, "Directory.Build.props", read);
        texts.push(text.clone());
        texts.extend(msbuild::imported(files, directory, "Directory.Build.targets", read));
        app.symbols = lexer::Symbols::new(msbuild::defined_symbols(texts.iter().map(String::as_str)));
        for (reference, resource) in references(&text) {
            if resource {
                add_project(&mut app, &reference);
            } else {
                add_reference(&mut app, &reference);
            }
        }
    }
    Ok(app)
}

/// The `Include` of each `<ProjectReference>` an AppHost's project file makes a project resource type of.
#[cfg(test)]
pub(crate) fn project_references(project: &str) -> Vec<String> {
    references(project)
        .into_iter()
        .filter_map(|(reference, resource)| resource.then_some(reference))
        .collect()
}

/// The `Include` of each `<ProjectReference>` of a project file, and whether it makes a project resource type of it
/// (it doesn't with `IsAspireProjectResource="false"`).
fn references(project: &str) -> Vec<(String, bool)> {
    let project = msbuild::without_comments(project);
    msbuild::elements(&project, "ProjectReference")
        .into_iter()
        .filter_map(|attributes| {
            let include = msbuild::attribute(attributes, "Include")?;
            Some((include, !attributes.contains("IsAspireProjectResource=\"false\"")))
        })
        .collect()
}

/// The `#:project` directives of a file-based AppHost.
fn project_directives(app: &mut AppHost, source: &str) {
    for line in source.lines() {
        if let Some(path) = line.trim().strip_prefix("#:project") {
            add_project(app, path.trim());
        }
    }
}

/// Records a project an AppHost references without making it a resource, whose constants it may name.
fn add_reference(app: &mut AppHost, reference: &str) {
    let path = app.project_file(&model::join(&app.directory, reference));
    let directory = if path.ends_with("proj") { parent(&path).to_owned() } else { path };
    if !app.references.contains(&directory) {
        app.references.push(directory);
    }
}

/// Records the `Projects.*` class Aspire generates for a referenced project: its file name with `_` for each
/// character a C# identifier can't hold.
fn add_project(app: &mut AppHost, reference: &str) {
    add_reference(app, reference);
    let path = app.project_file(&model::join(&app.directory, reference));
    let file = basename(&path);
    let stem = file.strip_suffix(".csproj").unwrap_or(file);
    let mut class: String = stem
        .chars()
        .map(|character| {
            if character.is_alphanumeric() || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect();
    if class.starts_with(|character: char| character.is_ascii_digit()) {
        class.insert(0, '_');
    }
    app.projects.insert(class, path);
}

#[cfg(test)]
mod tests;
