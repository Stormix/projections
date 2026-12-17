//! Pass the SDK's sorted file list to the discovery functions. They use binary search.

use crate::folders::SNAPSHOT;
use crate::journal::JOURNAL;
use anyhow::{Context as _, Result};
pub use projections_extractor_sdk::parent as directory;
use projections_extractor_sdk::{basename, project_path};

pub const CONFIGS: [&str; 7] = [
    "drizzle.config.ts",
    "drizzle.config.mts",
    "drizzle.config.cts",
    "drizzle.config.js",
    "drizzle.config.mjs",
    "drizzle.config.cjs",
    "drizzle.config.json",
];

pub const DEFAULT_OUT: &str = "drizzle";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// drizzle-kit 0.x stores the journal and snapshots in `meta/`.
    Journal,
    /// drizzle-kit 1.0 stores `snapshot.json` beside each `migration.sql`.
    Folders,
}

impl Format {
    pub fn name(self) -> &'static str {
        match self {
            Format::Journal => "drizzle-kit 0.x journal",
            Format::Folders => "drizzle-kit 1.0 migration folders",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    /// Project-relative path, or `.` for the project root.
    pub path: String,
    /// `None` when the folder has neither a journal nor a migration snapshot.
    pub format: Option<Format>,
    /// Snapshot paths in folder order. Empty for 0.x.
    pub snapshots: Vec<String>,
    /// A leftover 0.x journal is ignored when 1.0 migration folders exist.
    pub stale_journal: bool,
}

impl Folder {
    pub fn join(&self, relative: &str) -> String {
        join(&self.path, relative)
    }
}

/// Resolves `.` and `..`, stopping at the project root.
pub fn join(directory: &str, relative: &str) -> String {
    let mut parts: Vec<&str> = vec![];
    for part in directory.split('/').chain(relative.split('/')) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    if parts.is_empty() { ".".to_owned() } else { parts.join("/") }
}

fn output_path(directory: &str, out: &str) -> Option<String> {
    // A config committed on Windows must resolve the same way on every host.
    if out.contains('\\') || out.as_bytes().get(1) == Some(&b':') {
        return None;
    }
    let path = project_path(directory, out).ok()?;
    Some(if path.is_empty() { ".".to_owned() } else { path })
}

fn ignored(file: &str) -> bool {
    file.split('/').any(|segment| segment == "node_modules")
}

pub fn is_config(file: &str) -> bool {
    !ignored(file) && CONFIGS.contains(&basename(file))
}

fn trivia(mut text: &str) -> &str {
    loop {
        text = text.trim_start();
        if let Some(comment) = text.strip_prefix("//") {
            text = comment.split_once('\n').map_or("", |(_, rest)| rest);
        } else if let Some(comment) = text.strip_prefix("/*") {
            text = comment.split_once("*/").map_or("", |(_, rest)| rest);
        } else {
            return text;
        }
    }
}

fn quoted(text: &str) -> Option<(&str, &str)> {
    let quote = text.chars().next().filter(|ch| matches!(ch, '\'' | '"' | '`'))?;
    let mut chars = text[1..].char_indices();
    while let Some((index, ch)) = chars.next() {
        if ch == quote {
            return Some((&text[1..index + 1], &text[index + 2..]));
        }
        if ch == '\\' {
            chars.next();
        }
    }
    None
}

/// Reads a literal `out` path without evaluating the config.
pub fn configured_out(source: &str) -> Option<String> {
    let mut rest = trivia(source);
    while !rest.is_empty() {
        let (key, after) = if let Some(token) = quoted(rest) {
            token
        } else {
            let end = rest
                .find(|ch: char| !ch.is_alphanumeric() && !matches!(ch, '_' | '$'))
                .unwrap_or(rest.len());
            rest.split_at(end.max(rest.chars().next()?.len_utf8()))
        };
        rest = trivia(after);
        if key != "out" || !rest.starts_with(':') {
            continue;
        }
        let literal = trivia(&rest[1..]);
        let Some((value, tail)) = quoted(literal) else {
            rest = literal;
            continue;
        };
        let tail = trivia(tail);
        if !(tail.is_empty() || tail.starts_with([',', '}'])) || (literal.starts_with('`') && value.contains("${")) {
            return None;
        }
        return Some(value.to_owned());
    }
    None
}

/// Only direct children of `path` count as migration folders.
pub fn folder(path: &str, files: &[String]) -> Folder {
    let has_journal = files.binary_search(&join(path, JOURNAL)).is_ok();
    let snapshots: Vec<String> = files
        .iter()
        .filter(|file| file.ends_with(SNAPSHOT) && migration_root(file, files) == Some(path))
        .cloned()
        .collect();
    let format = match (snapshots.is_empty(), has_journal) {
        (false, _) => Some(Format::Folders),
        (true, true) => Some(Format::Journal),
        (true, false) => None,
    };
    Folder {
        path: path.to_owned(),
        format,
        stale_journal: has_journal && !snapshots.is_empty(),
        snapshots,
    }
}

/// A `snapshot.json` counts only if `migration.sql` is in the same folder.
pub fn migration_root<'a>(file: &'a str, files: &[String]) -> Option<&'a str> {
    if ignored(file) {
        return None;
    }
    if file == JOURNAL || file.ends_with("/meta/_journal.json") {
        return Some(directory(directory(file)));
    }
    let (migration, name) = file.rsplit_once('/')?;
    if name != SNAPSHOT || basename(migration) == "meta" {
        return None;
    }
    files.binary_search(&format!("{migration}/migration.sql")).ok()?;
    Some(directory(migration))
}

/// Includes migrations without a config file.
pub fn discovered(files: &[String]) -> Vec<String> {
    let mut found: Vec<_> = files
        .iter()
        .filter_map(|file| migration_root(file, files))
        .map(str::to_owned)
        .collect();
    found.sort();
    found.dedup();
    found
}

/// Resolve a literal `out` relative to the config, defaulting to `./drizzle`.
pub fn config_folder(config: &str, source: &str) -> Result<String> {
    let out = configured_out(source).unwrap_or_else(|| DEFAULT_OUT.to_owned());
    output_path(directory(config), &out).with_context(|| format!("{config} writes its migrations to {out}, outside the project"))
}

/// Resolve an explicit `inputs.out` relative to the project root.
pub fn named(out: &str) -> Result<String> {
    output_path(".", out).with_context(|| format!("inputs.out names {out}, outside the project"))
}
