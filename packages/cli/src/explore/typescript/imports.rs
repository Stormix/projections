//! What a TypeScript proposal's packages import, and whether it is there to read: the repository's own packages whose
//! entry points aren't committed, so every revision needs them built ([`needed`], the build need rule that
//! `typescript-public-api` and `nestjs-di` proposals share), and entry points that export nothing.

use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::rc::Rc;

use super::entries::{self, Export};
pub(in crate::explore) use super::reader::Reader;
use super::runtime::{Runtime, native_toolchain};
use super::source_text::specifiers;
use super::tsconfig;
use crate::explore::constants::MAX_MANIFEST_BYTES;

/// A package of the repository: its directory, its public subpaths (patterns too), whether its manifest has an
/// `exports` map, and the files `types`, `typings` and `main` name, project-relative.
pub(super) struct Workspace {
    pub(super) directory: String,
    exports: Vec<Export>,
    mapped: bool,
    legacy: Vec<String>,
    /// The toolchain building its native code needs, when its build compiles any (`native_toolchain`).
    native: Option<&'static str>,
    /// Its entry points as Node loads them.
    pub(super) runtime: Runtime,
}

impl Workspace {
    /// The files an import of `subpath` (`.`, `./feature`) of this package reaches, as the compiler resolves it:
    /// through its `exports` map when it has one (a pattern's `*` filled in), else `types`, `typings` and `main` for
    /// the package itself and the path under its directory for a deeper one. Empty when that can't be told.
    pub(super) fn targets(&self, subpath: &str) -> Vec<String> {
        if !self.mapped && subpath != "." {
            let Some(path) = tsconfig::join(&self.directory, subpath) else {
                return Vec::new();
            };
            return ["", ".ts", ".tsx", ".d.ts", "/index.ts", "/index.d.ts"]
                .iter()
                .map(|suffix| format!("{path}{suffix}"))
                .collect();
        }
        let exact: Vec<String> = self
            .exports
            .iter()
            .filter(|export| export.subpath == subpath && !export.wildcard())
            .flat_map(|export| export.targets.clone())
            .collect();
        if !exact.is_empty() || (!self.mapped && subpath == ".") {
            return exact.into_iter().chain(self.legacy.iter().cloned()).collect();
        }
        self.exports
            .iter()
            .filter_map(|export| {
                let (before, after) = export.subpath.split_once('*')?;
                let star = subpath.strip_prefix(before)?.strip_suffix(after)?;
                Some(export.targets.iter().map(move |target| target.replace('*', star)))
            })
            .flatten()
            .collect()
    }

    /// The files its entry points name, project-relative: its exports' targets (a pattern's with its `*`), those
    /// `types`, `typings` and `main` name, then those Node loads ([`Runtime::entry_points`]).
    pub(super) fn entry_points(&self) -> impl Iterator<Item = String> {
        self.exports
            .iter()
            .flat_map(|export| &export.targets)
            .chain(&self.legacy)
            .cloned()
            .chain(self.runtime.entry_points())
    }
}

/// Directories of samples, examples and test fixtures: the packages in them are demonstrations, often named after the
/// package they demonstrate, and never what the repository's own packages import.
const DEMONSTRATIONS: [&str; 7] = ["sample", "samples", "example", "examples", "fixture", "fixtures", "__fixtures__"];

/// The repository's packages by name, outside samples, examples and fixtures. Discovery runs untrusted, so a manifest
/// past [`MAX_MANIFEST_BYTES`], a link or anything but a regular file is never read ([`crate::explore::files::whole`]).
pub(super) fn workspace_packages(project: &Path, manifests: &[&String]) -> BTreeMap<String, Workspace> {
    read_workspace(manifests, |manifest| {
        let text = crate::explore::files::whole(project, manifest, MAX_MANIFEST_BYTES)?;
        Some(projections_extractor_sdk::without_bom(&text).to_owned())
    })
}

/// The repository's packages by name, as [`workspace_packages`] finds them, their manifests' text from `read`.
pub(super) fn read_workspace(manifests: &[&String], read: impl Fn(&str) -> Option<String>) -> BTreeMap<String, Workspace> {
    manifests
        .iter()
        .filter(|manifest| !manifest.split('/').any(|directory| DEMONSTRATIONS.contains(&directory)))
        .filter_map(|manifest| workspace(manifest, &read(manifest)?))
        .collect()
}

/// The package whose manifest, at `manifest`, is `text`, and its name.
fn workspace(manifest: &str, text: &str) -> Option<(String, Workspace)> {
    let value: Value = serde_json::from_str(text).ok()?;
    let name = value["name"].as_str()?.to_owned();
    let directory = manifest
        .strip_suffix("package.json")
        .unwrap_or_default()
        .trim_end_matches('/')
        .to_owned();
    let (exports, _) = entries::exports(text.as_bytes(), &directory);
    let legacy = ["types", "typings", "main"]
        .iter()
        .filter_map(|field| tsconfig::join(&directory, value[*field].as_str()?))
        .collect();
    let mapped = value.get("exports").is_some();
    let native = native_toolchain(&value);
    let runtime = Runtime::read(text.as_bytes(), &directory);
    Some((
        name,
        Workspace {
            directory,
            exports,
            mapped,
            legacy,
            native,
            runtime,
        },
    ))
}

/// What one of a package's sources imports: the files its relative imports reach, its imports of the package itself
/// by name (`@acme/core/feature` in `@acme/core`), and its other bare specifiers (`@acme/server`, `@models/value`,
/// `react`), among them the repository's other packages ([`needed`]) and a tsconfig's local `paths` aliases.
#[derive(Debug, Default)]
pub(super) struct Imports {
    pub relative: Vec<String>,
    pub own: Vec<Own>,
    pub bare: Vec<String>,
}

/// An import of the package by its own name, and the committed file its manifest leads it to, if any: usually none,
/// since that is build output, so it resolves only where a tsconfig's `compilerOptions.paths` maps it to sources.
#[derive(Debug, Default)]
pub(super) struct Own {
    pub specifier: String,
    pub committed: Option<String>,
}

/// The imports of a package's TypeScript sources, each read when first asked for: a proposal's program is what its
/// entry points reach ([`super::choice::program`]), so a source is read only when it is in one, however many other
/// files the package has. Files outside the package, an installed package's (under [`INSTALLED`]) and those that
/// aren't TypeScript sources import nothing.
pub(super) struct Graph<'a> {
    project: &'a Path,
    /// The committed files, every one Git lists: those in directories detection skips by name (`src/vendor`) are the
    /// compiler's as much as any.
    listed: &'a BTreeSet<&'a str>,
    directory: &'a str,
    own: Option<(String, Workspace)>,
    read: RefCell<BTreeMap<String, Rc<Imports>>>,
}

impl<'a> Graph<'a> {
    pub(super) fn new(project: &'a Path, listed: &'a BTreeSet<&'a str>, directory: &'a str) -> Self {
        Self {
            project,
            listed,
            directory,
            own: tsconfig::join(directory, "package.json")
                .and_then(|manifest| workspace(&manifest, &super::json_text(&project.join(&manifest))?)),
            read: RefCell::default(),
        }
    }

    /// What `file` imports.
    pub(super) fn imports(&self, file: &str) -> Rc<Imports> {
        if let Some(imports) = self.read.borrow().get(file) {
            return Rc::clone(imports);
        }
        let imports = Rc::new(self.read_imports(file).unwrap_or_default());
        self.read.borrow_mut().insert(file.to_owned(), Rc::clone(&imports));
        imports
    }

    fn read_imports(&self, file: &str) -> Option<Imports> {
        let own = self.directory.is_empty() || file.starts_with(&format!("{}/", self.directory));
        if !own || !tsconfig::source(file) || file.split('/').any(|part| part == INSTALLED) {
            return None;
        }
        let text = std::fs::read_to_string(self.project.join(file)).ok()?;
        let mut imports = Imports::default();
        for specifier in specifiers(&text) {
            if specifier.starts_with('.') {
                imports
                    .relative
                    .extend(tsconfig::join(tsconfig::parent(file), &specifier).and_then(|path| {
                        tsconfig::module_files(&path)
                            .into_iter()
                            .find(|file| self.listed.contains(file.as_str()))
                    }));
                continue;
            }
            let (imported, subpath) = split(&specifier);
            match &self.own {
                Some((name, package)) if imported == name => {
                    let committed = package
                        .targets(&subpath)
                        .iter()
                        .flat_map(|target| std::iter::once(target.clone()).chain(entries::discoverable(target)))
                        .find(|file| self.listed.contains(file.as_str()));
                    imports.own.push(Own { specifier, committed });
                }
                _ => imports.bare.push(specifier),
            }
        }
        Some(imports)
    }
}

/// Source files of a program read for their imports at most ([`super::choice::program`]).
pub(super) const MOST_READ: usize = 2_000;

/// The directory installed packages are in, whose sources are none of the package's own.
const INSTALLED: &str = "node_modules";

/// A bare specifier's package name and subpath: `@acme/core/feature` is `@acme/core` and `./feature`.
pub(super) fn split(specifier: &str) -> (&str, String) {
    let segments = if specifier.starts_with('@') { 2 } else { 1 };
    let end = specifier
        .match_indices('/')
        .nth(segments - 1)
        .map_or(specifier.len(), |(index, _)| index);
    let rest = &specifier[end..];
    (&specifier[..end], if rest.is_empty() { ".".to_owned() } else { format!(".{rest}") })
}

/// Each of the packages a package read with `tsconfig` [`needed`] built first, as a need.
pub(super) fn unbuilt(needed: Vec<Need>, tsconfig: Option<&str>) -> Vec<Value> {
    build_needs(needed, Some(tsconfig.unwrap_or("its tsconfig")))
}

/// Each of the packages code Node runs as it is, without a compiler's `paths`, [`needed`] built first, as a need.
pub(super) fn unbuilt_for_node(needed: Vec<Need>) -> Vec<Value> {
    build_needs(needed, None)
}

/// Each of the packages [`needed`] built first, as a need, which offers mapping it to its sources with
/// `compilerOptions.paths` in `tsconfig` when what reads them follows one.
fn build_needs(needed: Vec<Need>, tsconfig: Option<&str>) -> Vec<Value> {
    needed
        .into_iter()
        .map(|need| {
            let built = if need.local { ", built only in this working tree" } else { "" };
            let native = need
                .native
                .map(|toolchain| format!("; its build compiles native code, which needs {toolchain}"))
                .unwrap_or_default();
            let Need {
                name,
                directory,
                target,
                entry,
                ..
            } = need;
            let package = if directory.is_empty() { "it" } else { directory.as_str() };
            let message = match entry {
                Some(entry) => super::types_entries::message(&entry, &name, &target, &format!("{built}{native}"), package),
                None => {
                    let mapped = tsconfig
                        .map(|tsconfig| format!(", or map {name} to its sources with compilerOptions.paths in {tsconfig}"))
                        .unwrap_or_default();
                    format!(
                        "its sources import {name}, a package of this repository whose entry point isn't committed ({target} is build output{built}{native}): every revision a sweep or comparison reads needs {package} built first, so declare a prepare step that builds it in {}, which runs in each revision's workspace (with --trust){mapped}",
                        environment_file()
                    )
                }
            };
            json!({"kind": "build", "message": message})
        })
        .collect()
}

/// A package of the repository a package needs built first: its name and directory, the first file an import of it
/// (or a `compilerOptions.types` entry naming it) reaches, and whether the working tree has that built.
#[derive(Debug)]
pub(super) struct Need {
    name: String,
    directory: String,
    target: String,
    local: bool,
    /// The toolchain building it needs, when it compiles native code.
    native: Option<&'static str>,
    /// The `compilerOptions.types` entry that reaches it, when no import does.
    entry: Option<TypesEntry>,
}

/// A `compilerOptions.types` entry and the tsconfig that sets it.
#[derive(Clone, Debug)]
pub(super) struct TypesEntry {
    pub tsconfig: String,
    pub entry: String,
}

impl Need {
    /// The package's name.
    pub(super) fn name(&self) -> &str {
        &self.name
    }
}

/// What makes a package needed built: the first file reached, whether the working tree has it built, and the
/// `compilerOptions.types` entry that reaches it, if that's what does.
pub(super) struct Reached {
    pub target: String,
    pub local: bool,
    pub entry: Option<TypesEntry>,
}

/// How [`needed`] reads a package: its `reader`, and the `exports` conditions the command running it adds (`node
/// --conditions=development`), none for another.
#[derive(Clone, Copy)]
pub(super) struct Reading<'a> {
    pub(super) reader: Reader,
    pub(super) conditions: &'a [String],
}

impl From<Reader> for Reading<'static> {
    fn from(reader: Reader) -> Self {
        Reading { reader, conditions: &[] }
    }
}

/// The build need rule: which of the repository's packages (`workspace`) a package (its manifest `manifest`), read by
/// `reader` with `config`, needs built before the `imported` specifiers of its program ([`super::choice::program`], or
/// what the NestJS loader loads) resolve: each it depends on whose entry point, for one of them, isn't there at every
/// revision because none of the files that import reaches, as `reader` resolves it, is committed (among `listed`: build
/// output, though it may be built in the working tree). For the compiler, so is each a `compilerOptions.types` entry of
/// `config` reaches that way ([`super::types_entries`]). None is needed for an import that `config`'s
/// `compilerOptions.paths` map to a committed file (its sources), nor, for the compiler, for a package whose project
/// `config` references (which the extractor reads from its sources), nor for one a declared prepare step builds in each
/// revision's workspace.
pub(super) fn needed(
    project: &Path,
    listed: &BTreeSet<&str>,
    workspace: &BTreeMap<String, Workspace>,
    manifest: &Value,
    config: &tsconfig::Tsconfig,
    imported: &[String],
    reading: Reading<'_>,
) -> Vec<Need> {
    let Reading { reader, conditions } = reading;
    let referenced = |package: &Workspace| {
        reader.reads_referenced_sources()
            && config
                .references
                .iter()
                .any(|reference| package.directory.is_empty() || reference.starts_with(&format!("{}/", package.directory)))
    };
    let dependencies: BTreeMap<&str, &Workspace> = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
        .iter()
        .filter_map(|field| manifest[*field].as_object())
        .flat_map(|dependencies| dependencies.keys())
        .filter(|name| manifest["name"].as_str() != Some(name.as_str()))
        .filter_map(|name| Some((name.as_str(), workspace.get(name)?)))
        .filter(|(_, package)| !referenced(package))
        .collect();
    if dependencies.is_empty() {
        return Vec::new();
    }
    // Each import's first target, and whether the working tree has it built.
    let mut needed: BTreeMap<&str, Reached> = BTreeMap::new();
    for specifier in imported {
        let (name, subpath) = split(specifier);
        let Some((name, package)) = dependencies.get_key_value(name) else {
            continue;
        };
        let mapped = || {
            config
                .mapped(specifier)
                .iter()
                .any(|file| listed.contains(file.as_str()) && reader.accepts_mapped(file))
        };
        if needed.contains_key(name) || mapped() {
            continue;
        }
        let (targets, reached) = reader.reached_under(package, &subpath, conditions);
        // Built in the working tree only, it is still missing at every other revision a sweep or comparison reads.
        if let Some(first) = targets
            .first()
            .filter(|_| !reached.iter().any(|file| listed.contains(file.as_str())))
        {
            let local = reached.iter().any(|file| project.join(file).is_file());
            needed.insert(
                name,
                Reached {
                    target: first.clone(),
                    local,
                    entry: None,
                },
            );
        }
    }
    super::types_entries::unbuilt(project, listed, &dependencies, config, reader)
        .into_iter()
        .for_each(|(name, reached)| {
            needed.entry(name).or_insert(reached);
        });
    if needed.is_empty() {
        return Vec::new();
    }
    let steps = super::prepare::steps(project);
    needed
        .into_iter()
        // A declared prepare step that builds the package builds it in each revision's workspace.
        .filter(|(name, _)| {
            !steps
                .iter()
                .any(|step| super::prepare::builds(step, name, &dependencies[name].directory))
        })
        .map(|(name, Reached { target, local, entry })| Need {
            name: name.to_owned(),
            directory: dependencies[name].directory.clone(),
            target,
            local,
            native: dependencies[name].native,
            entry,
        })
        .collect()
}

/// The project's environment file, where prepare steps are declared.
pub(super) fn environment_file() -> String {
    format!("{}/{}", crate::project::directories()[0], crate::environment::FILE)
}

/// A line comment or block comment.
static COMMENTS: std::sync::LazyLock<Option<regex::Regex>> = std::sync::LazyLock::new(|| regex::Regex::new(r"(?s)/\*.*?\*/|//[^\n]*").ok());
/// `export {}`, which only makes a file a module.
static EMPTY_EXPORT: std::sync::LazyLock<Option<regex::Regex>> =
    std::sync::LazyLock::new(|| regex::Regex::new(r"export\s*\{\s*\}\s*;?").ok());

/// Whether the source `file` exports nothing but says it is a module: `export {}` and comments alone.
pub(super) fn placeholder_module(project: &Path, file: &str) -> bool {
    let (Some(comments), Some(empty)) = (COMMENTS.as_ref(), EMPTY_EXPORT.as_ref()) else {
        return false;
    };
    let Ok(text) = std::fs::read_to_string(project.join(file)) else {
        return false;
    };
    let code = comments.replace_all(&text, "");
    empty.is_match(&code) && empty.replace_all(&code, "").trim().is_empty()
}
