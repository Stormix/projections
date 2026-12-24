//! What the extractor's own code, run from a copy of the definition's own files, may load through the `node_modules`
//! lent to that copy, read from its source without running it: where the packages its Node modules import resolve
//! (those its command runs, those they import by path, and code its command evaluates or preloads), and those they
//! depend on, and whether it may run an executable through a lent `.bin`. A module the extractor loads from
//! `request.repository.root` resolves its imports where it is, in the examined revision, never through the copy, so
//! it isn't read.

use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};

use serde_json::Value;

use crate::runtime::{constants::MOST_SCANNED_OWN_FILES, lending::Via, scope::within};

use command::{NodeOption, PACKAGE_RUNNERS, node_options, node_program, runs_executables, unread_command};
use installed::dependencies;

mod command;
mod installed;

/// The extensions of the sources Node loads as modules, directly or through a TypeScript loader (`tsx`).
const NODE_SOURCES: [&str; 8] = [".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"];

/// Declaration files, which name types and are never loaded.
const DECLARATIONS: [&str; 3] = [".d.ts", ".d.mts", ".d.cts"];

/// The TypeScript source a TypeScript loader also resolves an import of a JavaScript file to (`./model.js` to
/// `./model.ts`).
const TYPESCRIPT_FOR: [(&str, &str); 4] = [(".js", ".ts"), (".js", ".tsx"), (".mjs", ".mts"), (".cjs", ".cts")];

/// The directory installed packages are in: a path through it loads a lent package without importing it by name.
const INSTALLED: &str = "node_modules";

/// A package runner's name (`npx`, `yarn strapi`) or a `.bin` directory, as a word: how a string a program passes to
/// a shell or another program (`execSync('cd x && npx tool')`), or other code, runs a package's executable.
static RUNS_EXECUTABLES: LazyLock<Option<regex::Regex>> =
    LazyLock::new(|| regex::Regex::new(&format!(r"\b(?:{})\b|(?:^|[^\w.])\.bin\b", PACKAGE_RUNNERS.join("|"))).ok());

/// Node run as a command in a string a program passes to a shell or another program (`spawn('node', …)`,
/// `execSync('node -e …')`): what it loads isn't read.
static RUNS_NODE: LazyLock<Option<regex::Regex>> = LazyLock::new(|| regex::Regex::new(r"\bnode(?:\.exe)?(?:\s|$)").ok());

/// Node, a package runner or installed packages, named in a program that isn't Node's (a Python extractor): it may
/// run Node, whose loads aren't read.
static MENTIONS_NODE: LazyLock<Option<regex::Regex>> =
    LazyLock::new(|| regex::Regex::new(&format!(r"\b(?:node|{})\b|{INSTALLED}", PACKAGE_RUNNERS.join("|"))).ok());

/// What the extractor's own code may load through the lent `node_modules` ([`read`]).
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Loaded {
    /// Where the packages its Node modules import, and those they depend on, are, as Node finds them: repository-relative
    /// (`packages/core` for a workspace package's source, whether the working tree's or the copy's).
    packages: BTreeSet<String>,
    /// Whether it may run an executable through a lent `.bin`: its command or its code names a package runner or
    /// `.bin`.
    executables: bool,
}

impl Loaded {
    /// Whether a lent workspace package whose source is at `path` (repository-relative), which may load the working
    /// tree's source `how` ([`Via`]), is one this code loads: one it imports, or one a package it imports depends on.
    pub(super) fn loads(&self, how: Via, path: &str) -> bool {
        match how {
            Via::Unheld | Via::Installed => self.packages.contains(path),
            Via::Executable => self.executables,
        }
    }
}

/// What the extractor of `definition`, its own code `code` ([`super::extractor_code`]), may load through the
/// `node_modules` lent to the copy at `copy` of the repository at `repository`, which holds `files`
/// (repository-relative) and runs it in `project` (the project's directory, repository-relative). Its modules are
/// those of its own code and those they import by path; a program with no Node module of its own (a Python extractor)
/// may run any of the copy's, as may a module that imports a file URL or a path that can't be resolved. `None` when
/// that can't be told from its source ([`unread_command`], [`Reading::source`]): a module imports or requires one it
/// computes (`import(name)`), resolves one another way (`require.resolve`), runs Node itself, or reaches an
/// installed package by path; the command runs a shell, or a path through `node_modules`; a program that isn't Node's
/// names Node; a module can't be read; or there are more modules or manifests than are read.
pub(super) fn read(repository: &Path, copy: &Path, files: &[String], project: &str, definition: &Value, code: &[String]) -> Option<Loaded> {
    let command: Vec<&str> = definition["extractor"]["command"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if unread_command(&command) {
        return None;
    }
    let mut reading = Reading {
        copy,
        listed: files.iter().map(String::as_str).collect(),
        modules: files.iter().filter(|file| node_source(file)).cloned().collect(),
        widened: false,
        read: BTreeSet::new(),
        pending: files
            .iter()
            .filter(|file| node_source(file) && within(code, file))
            .cloned()
            .collect(),
        imported: Vec::new(),
        executables: command.iter().any(|argument| runs_executables(argument)),
        unread: false,
    };
    let options = node_options(&command);
    if reading.pending.is_empty() && options.is_empty() {
        reading.any_module();
    }
    for option in options {
        match option {
            NodeOption::Code(text) => reading.source(project, text)?,
            NodeOption::Preload(specifier) => reading.specifier(project, specifier),
        }
    }
    while let Some(file) = reading.pending.pop() {
        if !reading.read.insert(file.clone()) {
            continue;
        }
        if reading.read.len() > MOST_SCANNED_OWN_FILES {
            return None;
        }
        let bytes = fs::read(copy.join(&file)).ok()?;
        reading.source(parent(&file), &String::from_utf8_lossy(&bytes))?;
    }
    if reading.unread {
        return None;
    }
    // The extractor's other code (a Python program) may run a package's executable too, and when its program isn't
    // Node's, Node.
    let node_program = command.first().is_some_and(|program| node_program(program));
    for file in files.iter().filter(|file| !node_source(file) && within(code, file)) {
        let Ok(bytes) = fs::read(copy.join(file)) else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        if !node_program && matches(&MENTIONS_NODE, &text) {
            return None;
        }
        reading.executables |= matches(&RUNS_EXECUTABLES, &text);
    }
    let roots: Vec<PathBuf> = [repository, copy].iter().filter_map(|root| fs::canonicalize(root).ok()).collect();
    let packages = dependencies(reading.imported)?
        .iter()
        .filter_map(|package| {
            let relative = roots.iter().find_map(|root| package.strip_prefix(root).ok())?;
            Some(relative.to_string_lossy().replace('\\', "/"))
        })
        .collect();
    Some(Loaded {
        packages,
        executables: reading.executables,
    })
}

/// The extractor's modules being read: the copy's modules (repository-relative), whether all of them are to be read,
/// those read and those to read, and the packages they import by name, each with the directory it is imported from.
struct Reading<'a> {
    copy: &'a Path,
    listed: BTreeSet<&'a str>,
    modules: Vec<String>,
    widened: bool,
    read: BTreeSet<String>,
    pending: Vec<String>,
    imported: Vec<(PathBuf, String)>,
    executables: bool,
    /// Whether a module imports one by a path through `node_modules`, which loads an installed package by path.
    unread: bool,
}

impl Reading<'_> {
    /// Reads `text`, a module (or code the command runs) in `directory` (repository-relative). `None` when what it
    /// loads can't be read from it: it imports a module it computes, resolves one another way, runs Node, or imports a
    /// file URL and names `node_modules`.
    fn source(&mut self, directory: &str, text: &str) -> Option<()> {
        let strings = crate::explore::string_contents(text);
        self.executables |= matches(&RUNS_EXECUTABLES, &strings);
        if crate::explore::computed_imports(text) || crate::explore::other_resolution(text) || matches(&RUNS_NODE, &strings) {
            return None;
        }
        if crate::explore::file_url_imports(text) {
            if strings.contains(INSTALLED) {
                return None;
            }
            self.any_module();
        }
        for specifier in crate::explore::specifiers(text) {
            self.specifier(directory, &specifier);
        }
        Some(())
    }

    /// Notes what code in `directory` imports with `specifier`: a module of the copy, by path, to read, the targets of
    /// a package import (`#internal`), or a package.
    fn specifier(&mut self, directory: &str, specifier: &str) {
        if specifier.starts_with('.') {
            self.module(directory, specifier);
        } else if specifier.starts_with('#') {
            self.package_import(directory);
        } else if let Some(name) = package(specifier) {
            self.imported.push((self.copy.join(directory), name));
        }
    }

    /// Reads the copy's module that `specifier`, relative to `directory`, resolves to, as Node or a TypeScript loader
    /// tries it: the file, with a source's extension, its directory's index, or the TypeScript source for a JavaScript
    /// one. Any module may be what it is when it resolves to none of those (a directory's `main`).
    fn module(&mut self, directory: &str, specifier: &str) {
        let Some(path) = joined(directory, specifier) else {
            return;
        };
        if path.split('/').any(|part| part == INSTALLED) {
            self.unread = true;
            return;
        }
        let extended = NODE_SOURCES.iter().map(|extension| format!("{path}{extension}"));
        let indexes = NODE_SOURCES.iter().map(|extension| format!("{path}/index{extension}"));
        let typescript = TYPESCRIPT_FOR
            .iter()
            .filter_map(|(javascript, typescript)| Some(format!("{}{typescript}", path.strip_suffix(javascript)?)));
        let found = std::iter::once(path.clone())
            .chain(extended)
            .chain(indexes)
            .chain(typescript)
            .find(|candidate| self.listed.contains(candidate.as_str()));
        match found {
            Some(module) => self.pending.push(module),
            None => self.any_module(),
        }
    }

    /// Notes what a package import (`#internal`) in `directory` may be: every target of the `imports` of the
    /// nearest manifest in the copy, a package or a module; any module when there is none, or a target is a pattern.
    fn package_import(&mut self, directory: &str) {
        let mut at = Some(directory);
        let manifest = std::iter::from_fn(|| {
            let here = at?;
            at = (!here.is_empty()).then(|| parent(here));
            Some(here)
        })
        .find(|here| self.listed.contains(joined(here, "package.json").unwrap_or_default().as_str()));
        let imports = manifest.and_then(|here| {
            let bytes = fs::read(self.copy.join(here).join("package.json")).ok()?;
            Some((here, serde_json::from_slice::<Value>(&bytes).ok()?["imports"].clone()))
        });
        let Some((here, imports)) = imports.filter(|(_, imports)| imports.is_object()) else {
            self.any_module();
            return;
        };
        let mut targets = Vec::new();
        strings(&imports, &mut targets);
        for target in targets {
            if target.contains('*') && target.starts_with('.') {
                self.any_module();
            } else if target.starts_with('.') {
                self.module(here, &target);
            } else if let Some(name) = package(&target) {
                self.imported.push((self.copy.join(here), name));
            }
        }
    }

    /// Reads every module of the copy: what code loads can't be told more narrowly.
    fn any_module(&mut self) {
        if !self.widened {
            self.widened = true;
            self.pending.extend(self.modules.iter().cloned());
        }
    }
}

/// Every string in `value`, an `imports` entry's targets under any conditions.
fn strings(value: &Value, found: &mut Vec<String>) {
    match value {
        Value::String(text) => found.push(text.clone()),
        Value::Array(values) => values.iter().for_each(|value| strings(value, found)),
        Value::Object(entries) => entries.values().for_each(|value| strings(value, found)),
        _ => {}
    }
}

/// Whether `file` is a source Node loads as a module.
fn node_source(file: &str) -> bool {
    NODE_SOURCES.iter().any(|extension| file.ends_with(extension)) && !DECLARATIONS.iter().any(|extension| file.ends_with(extension))
}

/// Whether `pattern` matches `text`; one that can't be built matches everything.
fn matches(pattern: &LazyLock<Option<regex::Regex>>, text: &str) -> bool {
    pattern.as_ref().is_none_or(|pattern| pattern.is_match(text))
}

/// The directory holding `file` (repository-relative), `""` at the root.
fn parent(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(directory, _)| directory)
}

/// `specifier` (relative) joined to `directory`, its `.` and `..` resolved; `None` above the root.
fn joined(directory: &str, specifier: &str) -> Option<String> {
    let mut parts: Vec<&str> = directory.split('/').filter(|part| !part.is_empty()).collect();
    for part in specifier.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// The package a bare `specifier` names (`@scope/name/feature` is `@scope/name`); `None` for a relative or absolute
/// path, a package import (`#internal`), a URL or a `node:` built-in.
fn package(specifier: &str) -> Option<String> {
    if specifier.starts_with(['.', '/', '\\', '#']) || specifier.contains(':') {
        return None;
    }
    let parts = if specifier.starts_with('@') { 2 } else { 1 };
    let name: Vec<&str> = specifier.split('/').take(parts).collect();
    (name.len() == parts).then(|| name.join("/"))
}

#[cfg(all(test, unix))]
mod tests;
