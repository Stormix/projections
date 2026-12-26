//! How Node resolves what a script loads: each file's package and module system, its own package's name through its
//! `exports`, a specifier's path, and the files it probes for one.

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::read;
use crate::explore::typescript::runtime::{Mode, PROBES, Runtime};
use crate::explore::typescript::tsconfig;

/// The directory of the package `file` is in: the nearest of its directories with a committed `package.json`, else the
/// project's (`""`).
pub(super) fn package_directory(listed: &BTreeSet<&str>, file: &str) -> String {
    let mut directory = tsconfig::parent(file);
    while !directory.is_empty() {
        if listed.contains(format!("{directory}/package.json").as_str()) {
            return directory.to_owned();
        }
        directory = tsconfig::parent(directory);
    }
    String::new()
}

/// A package a script reaches: its committed manifest, the module system its `type` names (none when it names none),
/// and its name with its `exports`, through which Node resolves the package's imports of itself.
pub(super) struct Package {
    pub(super) manifest: Value,
    pub(super) declared: Option<Mode>,
    pub(super) own: Option<(String, Runtime)>,
}

/// The packages a script reaches, each read once, by directory.
pub(super) struct Packages<'a> {
    project: &'a Path,
    listed: &'a BTreeSet<&'a str>,
    read: BTreeMap<String, Package>,
}

impl<'a> Packages<'a> {
    pub(super) fn new(project: &'a Path, listed: &'a BTreeSet<&'a str>) -> Self {
        Self {
            project,
            listed,
            read: BTreeMap::new(),
        }
    }

    /// The package in `directory`.
    pub(super) fn of(&mut self, directory: &str) -> &Package {
        let (project, listed) = (self.project, self.listed);
        self.read.entry(directory.to_owned()).or_insert_with(|| {
            let path = tsconfig::join(directory, "package.json").unwrap_or_else(|| "package.json".to_owned());
            let text = listed.contains(path.as_str()).then(|| read(project, &path)).flatten();
            let text = text.map(|text| projections_extractor_sdk::without_bom(&text).to_owned());
            let manifest = text
                .as_deref()
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .unwrap_or(Value::Null);
            let declared = match manifest["type"].as_str() {
                Some("module") => Some(Mode::Import),
                Some("commonjs") => Some(Mode::Require),
                _ => None,
            };
            let own = manifest["name"].as_str().zip(text.as_deref()).and_then(|(name, text)| {
                let runtime = Runtime::read(text.as_bytes(), directory);
                matches!(runtime, Runtime::Exports(..)).then(|| (name.to_owned(), runtime))
            });
            Package { manifest, declared, own }
        })
    }

    /// The module system `file` (whose `text`, when known, tells a package without a `type`) loads in: its own
    /// extension's (`.mjs`, `.cjs`), else its package's `type`, else, as Node detects it, an ES module's when it has a
    /// statement only one may have ([`super::super::source_text::module_syntax`]).
    pub(super) fn mode(&mut self, file: &str, text: Option<&str>) -> Mode {
        let directory = package_directory(self.listed, file);
        let declared = self.of(&directory).declared;
        let detected = || {
            if text.is_some_and(super::super::source_text::module_syntax) {
                Mode::Import
            } else {
                Mode::Require
            }
        };
        declared.unwrap_or_else(detected).of_file(file)
    }
}

/// The files Node may load for `specifier` when it names the package `name` itself (`@acme/mcp`, `@acme/mcp/stdio`),
/// through its `exports` in `mode`; `None` for another package's.
pub(super) fn own_targets(name: &str, runtime: &Runtime, specifier: &str, mode: Mode, conditions: &[String]) -> Option<Vec<String>> {
    let subpath = specifier.strip_prefix(name)?;
    let subpath = if subpath.is_empty() {
        ".".to_owned()
    } else {
        format!(".{}", subpath.strip_prefix('/').map(|rest| format!("/{rest}"))?)
    };
    Some(runtime.targets_under(&subpath, mode, conditions))
}

/// The path a relative `specifier` names, as Node resolves it in `mode`: an ES module's import is a URL, whose query
/// and fragment (`./x.js?v=1`) name the same file and whose percent-encoded bytes are decoded (`./a%20b.js` is
/// `a b.js`); CommonJS reads the specifier as the file's name, `?` and `#` included.
pub(super) fn module_path(specifier: &str, mode: Mode) -> Option<String> {
    match mode {
        Mode::Import => decoded(&specifier[..specifier.find(['?', '#']).unwrap_or(specifier.len())]),
        Mode::Require => Some(specifier.to_owned()),
    }
}

/// `path` with its `%XX` escapes decoded; `None` when an escape is malformed, decodes to a `/` or `\` (which Node
/// rejects in a file URL's path), or the bytes aren't UTF-8.
fn decoded(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = std::str::from_utf8(bytes.get(index + 1..index + 3)?).ok()?;
            let byte = u8::from_str_radix(hex, 16).ok()?;
            if matches!(byte, b'/' | b'\\') {
                return None;
            }
            out.push(byte);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The files Node may load for a relative import of `path`: the path itself, with each extension Node probes, then,
/// for a directory, the entry point its committed `package.json` names in `main` (or that directory's index), then its
/// index ([`PROBES`]). Through a TypeScript loader that resolves an import of a source's output (`./x.js`) to the
/// source (`x.ts`), `remapped`, the sources first.
pub(super) fn loaded(project: &Path, listed: &BTreeSet<&str>, path: &str, remapped: bool) -> Vec<String> {
    let (extensions, indexes): (Vec<&str>, Vec<&str>) = PROBES.iter().partition(|probe| !probe.starts_with('/'));
    // The project's root (`require('..')` from `bin/`) is a directory: no file of its own to probe.
    let probed = |path: &str| -> Vec<String> {
        if path.is_empty() {
            return Vec::new();
        }
        std::iter::once(path.to_owned())
            .chain(extensions.iter().map(|probe| format!("{path}{probe}")))
            .collect()
    };
    let manifest = under(path, "package.json");
    let main = listed
        .contains(manifest.as_str())
        .then(|| read(project, &manifest))
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(projections_extractor_sdk::without_bom(&text)).ok())
        .and_then(|manifest| tsconfig::join(path, manifest["main"].as_str()?));
    let mut found: Vec<String> = if remapped {
        tsconfig::with_source_extensions(path)
    } else {
        Vec::new()
    };
    found.extend(probed(path));
    // A `main` that names a directory loads its index.
    if let Some(main) = main {
        found.extend(probed(&main));
        found.extend(indexes.iter().map(|index| under(&main, index.trim_start_matches('/'))));
    }
    found.extend(indexes.iter().map(|index| under(path, index.trim_start_matches('/'))));
    found
}

/// `name` in the project-relative directory `directory`, `""` being the project's root.
pub(super) fn under(directory: &str, name: &str) -> String {
    if directory.is_empty() {
        name.to_owned()
    } else {
        format!("{directory}/{name}")
    }
}
