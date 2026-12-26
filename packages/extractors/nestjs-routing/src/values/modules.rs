//! Where a module specifier leads: a relative path, or one the nearest `tsconfig.json`'s `compilerOptions.paths` or
//! `baseUrl` maps, to a TypeScript file of the revision. A package's specifier leads nowhere: its files aren't read.

use super::Values;
use super::jsonc::{path_order, plain};
use crate::constants::{INDEX_FILE, MAX_TSCONFIG_EXTENDS, MODULE_FILE, SCRIPT_EXTENSIONS, TSCONFIG, UNREAD_MODULE_FILES};
use crate::sources::source_file;
use serde_json::Value;
use std::collections::BTreeSet;
use std::rc::Rc;

/// What a tsconfig maps module specifiers to.
#[derive(Clone, Debug, Default)]
pub(super) struct Mapping {
    /// The `compilerOptions.paths` a tsconfig in the chain sets; `None` when none sets it.
    paths: Option<Rc<PathMap>>,
    /// The `baseUrl` a tsconfig in the chain sets, project-relative: `Some(None)` when it leaves the project, so nothing
    /// it maps is read; `None` when none sets it.
    base_url: Option<Option<String>>,
}

/// A tsconfig's `compilerOptions.paths`: each pattern (`@app/*`) and its targets as written, resolved against the
/// effective `baseUrl` once it's known, as a later tsconfig in the chain may set it.
#[derive(Debug)]
struct PathMap {
    patterns: Vec<(String, Vec<String>)>,
    /// The directory of the tsconfig that sets them, which its targets are relative to without a `baseUrl`.
    directory: String,
}

impl Mapping {
    /// It with each option a later base of an `extends` list sets in place of its own, as TypeScript inherits them.
    fn then(self, later: Mapping) -> Mapping {
        Mapping {
            paths: later.paths.or(self.paths),
            base_url: later.base_url.or(self.base_url),
        }
    }
}

/// What a module specifier's path names among the revision's files.
enum Named {
    /// A TypeScript source file, read.
    Source(String),
    /// A module that isn't read here: a file of another kind, or a folder whose `package.json` names its entry.
    Unread,
    Missing,
}

impl Named {
    /// The TypeScript source file it is, if it is one.
    fn read(self) -> Option<String> {
        match self {
            Named::Source(path) => Some(path),
            Named::Unread | Named::Missing => None,
        }
    }
}

/// The tsconfigs being read, each through the `extends` of the one before: a base already among them (a cycle) maps
/// nothing.
type Reading = BTreeSet<String>;

impl Values<'_> {
    /// The file the module specifier `specifier` in `file` names: a relative one, else one its tsconfig's
    /// `compilerOptions.paths` (the pattern TypeScript picks: the one equal to it, else the longest prefix's) or
    /// `baseUrl` maps. A package's isn't read.
    pub(super) fn resolve(&mut self, file: &str, specifier: &str) -> Option<String> {
        let directory = parent(file);
        if [".", ".."].contains(&specifier) || specifier.starts_with("./") || specifier.starts_with("../") {
            return self.source(&join(directory, specifier)?).read();
        }
        let mapping = self.mapping(directory)?;
        let mut candidates = Vec::new();
        if let Some(paths) = &mapping.paths {
            // Targets are relative to `baseUrl`, else to the tsconfig that sets them.
            let base = match &mapping.base_url {
                None => Some(paths.directory.as_str()),
                Some(base_url) => base_url.as_deref(),
            };
            if let (Some(base), Some((star, targets))) = (base, best_pattern(&paths.patterns, specifier)) {
                let targets = targets.iter().filter_map(|target| join(base, &target.replacen('*', star, 1)));
                candidates.extend(targets);
            }
        }
        if let Some(Some(base_url)) = &mapping.base_url {
            candidates.extend(join(base_url, specifier));
        }
        // TypeScript stops at the first candidate that names a module, whether or not it's read here.
        for candidate in candidates {
            match self.source(&candidate) {
                Named::Missing => {}
                named => return named.read(),
            }
        }
        None
    }

    /// What `base` names, as a module specifier's path: itself, its `.ts` for a `.js` path, with [`MODULE_FILE`] added,
    /// or a folder's [`INDEX_FILE`]; a module that isn't read when it's another file, or one of
    /// [`UNREAD_MODULE_FILES`] comes before the index.
    fn source(&self, base: &str) -> Named {
        let listed = |path: &str| self.listed.contains(path) && source_file(path);
        if listed(base) {
            return Named::Source(base.to_owned());
        }
        let scripts = SCRIPT_EXTENSIONS
            .iter()
            .filter_map(|(script, typescript)| base.strip_suffix(script).map(|stem| format!("{stem}{typescript}")));
        if let Some(found) = scripts.chain([format!("{base}{MODULE_FILE}")]).find(|candidate| listed(candidate)) {
            return Named::Source(found);
        }
        let unread = |suffix: &&str| self.listed.contains(format!("{base}{suffix}").as_str());
        if self.listed.contains(base) || UNREAD_MODULE_FILES.iter().any(unread) {
            return Named::Unread;
        }
        let index = format!("{base}{INDEX_FILE}");
        if listed(&index) { Named::Source(index) } else { Named::Missing }
    }

    /// The mapping of the tsconfig nearest `directory`, in it or a directory above it.
    fn mapping(&mut self, directory: &str) -> Option<Rc<Mapping>> {
        if let Some(mapping) = self.mappings.get(directory) {
            return mapping.clone();
        }
        let path = if directory.is_empty() {
            TSCONFIG.to_owned()
        } else {
            format!("{directory}/{TSCONFIG}")
        };
        let mapping = if self.listed.contains(path.as_str()) {
            let read = self.tsconfig(&path, MAX_TSCONFIG_EXTENDS, &mut Reading::new());
            Some(Rc::new(read.unwrap_or_default()))
        } else if directory.is_empty() {
            None
        } else {
            self.mapping(parent(directory))
        };
        self.mappings.insert(directory.to_owned(), mapping.clone());
        mapping
    }

    /// The `paths` and `baseUrl` the tsconfig at `path` sets or inherits through at most `budget` more `extends` within
    /// the repository. Each is read once for the largest budget it's needed with, so a base many tsconfigs share is
    /// read once, whatever the shape of their `extends`.
    fn tsconfig(&mut self, path: &str, budget: usize, reading: &mut Reading) -> Option<Mapping> {
        if let Some((read_with, mapping)) = self.tsconfigs.get(path)
            && *read_with >= budget
        {
            return mapping.clone();
        }
        if !reading.insert(path.to_owned()) {
            return None;
        }
        let mapping = self.read_tsconfig(path, budget, reading);
        reading.remove(path);
        self.tsconfigs.insert(path.to_owned(), (budget, mapping.clone()));
        mapping
    }

    /// The tsconfig at `path`, read: what [`Self::tsconfig`] returns.
    fn read_tsconfig(&mut self, path: &str, budget: usize, reading: &mut Reading) -> Option<Mapping> {
        let json = plain(&self.cx.read_source(path).ok()?);
        let value: Value = serde_json::from_str(&json).ok()?;
        let directory = parent(path);
        let mut mapping = Mapping::default();
        let extends = match &value["extends"] {
            Value::String(base) => vec![base.as_str()],
            Value::Array(bases) => bases.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        // A base outside the repository (a package's shared tsconfig) maps nothing of its own.
        for base in extends.into_iter().filter(|base| base.starts_with('.') && budget > 0) {
            let Some(mut file) = join(directory, base) else {
                continue;
            };
            if !file.ends_with(".json") {
                file.push_str(".json");
            }
            if let Some(inherited) = self.tsconfig(&file, budget - 1, reading) {
                mapping = mapping.then(inherited);
            }
        }
        let options = &value["compilerOptions"];
        if let Some(base_url) = options["baseUrl"].as_str() {
            mapping.base_url = Some(join(directory, base_url));
        }
        if let Some(paths) = options["paths"].as_object() {
            let mut patterns: Vec<(String, Vec<String>)> = paths
                .iter()
                .map(|(pattern, targets)| {
                    let targets = targets.as_array().into_iter().flatten().filter_map(Value::as_str);
                    (pattern.clone(), targets.map(str::to_owned).collect())
                })
                .collect();
            let order = path_order(&json);
            patterns.sort_by_key(|(pattern, _)| order.iter().position(|written| written == pattern));
            mapping.paths = Some(Rc::new(PathMap {
                patterns,
                directory: directory.to_owned(),
            }));
        }
        Some(mapping)
    }
}

/// The `paths` pattern TypeScript maps `specifier` by, and what its `*` stands for: the pattern equal to it, else the
/// first of those that match it with the longest prefix before their `*`. TypeScript tries only that pattern's targets.
fn best_pattern<'p, 's>(patterns: &'p [(String, Vec<String>)], specifier: &'s str) -> Option<(&'s str, &'p [String])> {
    if let Some((_, targets)) = patterns.iter().find(|(pattern, _)| pattern == specifier) {
        return Some(("", targets));
    }
    let mut best: Option<(usize, &'s str, &'p [String])> = None;
    for (pattern, targets) in patterns {
        let Some((before, after)) = pattern.split_once('*') else {
            continue;
        };
        if specifier.len() < before.len() + after.len() {
            continue;
        }
        let Some(star) = specifier.strip_prefix(before).and_then(|rest| rest.strip_suffix(after)) else {
            continue;
        };
        if best.is_none_or(|(prefix, ..)| before.len() > prefix) {
            best = Some((before.len(), star, targets));
        }
    }
    best.map(|(_, star, targets)| (star, targets))
}

/// The directory of a project-relative path: `""` for the project's own files.
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(directory, _)| directory)
}

/// `relative` joined to `directory`, `.` and `..` resolved; `None` when it leaves the project.
fn join(directory: &str, relative: &str) -> Option<String> {
    if relative.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = directory.split('/').filter(|part| !part.is_empty()).collect();
    for part in relative.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}
