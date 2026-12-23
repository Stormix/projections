//! The files setuptools reads a project's requirements from, and what this extractor says of those it can't read.

use super::setup_cfg::{CfgValue, SetupCfg, setup_cfg};
use super::setup_py::{Lines, SetupPy, setup_py};
use super::{SETUP_CFG, SETUP_PY, Setuptools, without_comment};
use crate::pyproject::Manifest;
use anyhow::Result;
use projections_extractor_sdk::{Diagnostic, repository_path};
use serde_json::Value;

/// A project's setuptools files, read.
pub(super) struct Sources<'a> {
    manifest: Option<&'a Manifest>,
    base: &'a str,
    pub(super) cfg_path: String,
    pub(super) py_path: String,
    pub(super) cfg: SetupCfg,
    pub(super) py: Option<SetupPy>,
    read: &'a dyn Fn(&str) -> Result<Option<String>>,
}

impl<'a> Sources<'a> {
    /// The setuptools files of the project in `base`, beside its root `manifest`.
    pub(super) fn read(manifest: Option<&'a Manifest>, base: &'a str, read: &'a dyn Fn(&str) -> Result<Option<String>>) -> Result<Self> {
        let (cfg_path, py_path) = (format!("{base}{SETUP_CFG}"), format!("{base}{SETUP_PY}"));
        let cfg = read(&cfg_path)?.map(|text| setup_cfg(&text)).unwrap_or_default();
        let py = read(&py_path)?.map(|text| setup_py(&text));
        Ok(Sources {
            manifest,
            base,
            cfg_path,
            py_path,
            cfg,
            py,
            read,
        })
    }

    /// The manifest's `[tool.setuptools.dynamic]` entry for `field`.
    pub(super) fn dynamic(&self, field: &str) -> Option<&'a Value> {
        self.manifest?.document["tool"]["setuptools"]["dynamic"].get(field)
    }

    /// The manifest's path, as a sentence names it.
    fn manifest_path(&self) -> &str {
        self.manifest.map_or("pyproject.toml", |manifest| manifest.path.as_str())
    }
}

/// One requirement as written, with the file and line declaring it.
pub(super) struct Item {
    pub(super) text: String,
    pub(super) file: String,
    pub(super) line: usize,
}

/// `items` of `file`.
pub(super) fn evidenced(file: &str, items: Lines) -> Vec<Item> {
    items
        .into_iter()
        .map(|(line, text)| Item {
            text,
            file: file.to_owned(),
            line,
        })
        .collect()
}

impl Setuptools {
    /// A `setup.cfg` requirements list: its lines, else its value split at `;`, or the files a `file:` directive names
    /// (separated by commas, over as many lines as it takes), as setuptools reads one.
    pub(super) fn cfg_list(&mut self, value: &CfgValue, sources: &Sources) -> Result<Vec<Item>> {
        let joined: Vec<&str> = value.lines.iter().map(|(_, text)| text.as_str()).collect();
        if let Some(files) = joined.join("\n").strip_prefix("file:") {
            let files: Vec<String> = files.split(',').map(|file| file.trim().to_owned()).collect();
            return self.files(&files, sources, &sources.cfg_path, value.line);
        }
        let first = joined.first().copied().unwrap_or_default();
        let items = if value.multiline {
            value.lines.clone()
        } else {
            first.split(';').map(|text| (value.line, text.to_owned())).collect()
        };
        Ok(evidenced(&sources.cfg_path, items))
    }

    /// A `[tool.setuptools.dynamic]` entry, `label`: a `file` directive (one path or several), whose files' lines are
    /// the requirements. Another directive isn't read.
    pub(super) fn directive(&mut self, directive: &Value, sources: &Sources, label: &str) -> Result<Vec<Item>> {
        let path = sources.manifest_path().to_owned();
        let files: Option<Vec<String>> = match &directive["file"] {
            Value::String(file) => Some(vec![file.clone()]),
            Value::Array(files) => files.iter().map(|file| file.as_str().map(str::to_owned)).collect(),
            _ => None,
        };
        let Some(files) = files else {
            self.declares_unread = true;
            let message = format!("{path}'s {label} isn't a file directive, so the dependencies it declares aren't read");
            self.unread.push(Diagnostic::new(message).at(path, None));
            return Ok(vec![]);
        };
        self.files(&files, sources, &path, 0)
    }

    /// Each requirement line of `files`, relative to the project, that a directive at `line` of `path` names.
    fn files(&mut self, files: &[String], sources: &Sources, path: &str, line: usize) -> Result<Vec<Item>> {
        let mut items = vec![];
        for file in files.iter().filter(|file| !file.is_empty()) {
            let text = match repository_path(&format!("{}{file}", sources.base)) {
                Ok(resolved) => (sources.read)(&resolved)?.map(|text| (resolved, text)),
                Err(_) => None,
            };
            let Some((resolved, text)) = text else {
                self.declares_unread = true;
                let message = format!("{path} names {file} for its requirements, which the revision doesn't have, so they aren't read");
                self.unread
                    .push(Diagnostic::new(message).at(path, Some(line as u64).filter(|line| *line > 0)));
                continue;
            };
            let lines = text
                .lines()
                .enumerate()
                .map(|(index, text)| (index + 1, without_comment(text).to_owned()));
            items.extend(evidenced(&resolved, lines.filter(|(_, text)| !text.is_empty()).collect()));
        }
        Ok(items)
    }
}

/// That `file` declares `key`, at `line`, which setuptools ignores: the manifest's `[project]` doesn't list `field` in
/// `dynamic`.
pub(super) fn static_project(sources: &Sources, key: &str, field: &str, file: &str, line: usize) -> Diagnostic {
    let manifest = sources.manifest_path();
    Diagnostic::new(format!(
        "{file} declares {key}, which setuptools ignores, and so does this extractor: {manifest} has a [project] table \
         that doesn't list {field} in dynamic"
    ))
    .at(file, Some(line as u64))
}

/// That `path` passes `key` to `setup()` at `line` as a value it computes.
pub(super) fn computed(path: &str, key: &str, line: usize) -> Diagnostic {
    Diagnostic::new(format!(
        "{path} passes {key} to setup() as a value it computes (line {line}), so the dependencies it declares aren't read: \
         this extractor reads setup.py without running it, so it reads only string literals, passed to setup() or bound \
         once to a module-level name"
    ))
    .at(path, Some(line as u64))
}

/// That `path` passes `setup()` keyword arguments with `**` at `line`, which may hold `keys`.
pub(super) fn splatted(path: &str, keys: &str, line: usize) -> Diagnostic {
    Diagnostic::new(format!(
        "{path} passes setup() keyword arguments with ** (line {line}), so any {keys} among them isn't read: this \
         extractor reads setup.py without running it"
    ))
    .at(path, Some(line as u64))
}

/// That `path` has no `setup()` call this extractor can read, which may pass `keys`.
pub(super) fn uncalled(path: &str, keys: &str) -> Diagnostic {
    Diagnostic::new(format!(
        "{path} has no setup() call this extractor can read without running it, so any {keys} it passes isn't read"
    ))
    .at(path, None)
}
