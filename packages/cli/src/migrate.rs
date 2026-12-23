//! `projections migrate`: moves each projection in the deprecated flat layout
//! (`<id>.json`, `<id>.rules.yaml` and the rest side by side in a definition
//! directory) into its own folder, the layout [`crate::layout`] describes.
//! Tracked files move with `git mv`, so their history follows. Paths that
//! name a moved file are rewritten: in the definitions (relative to the
//! project), and inside the moved files themselves (relative to them: a
//! `$schema`, a `yaml-language-server` comment, a comparator test's fixtures
//! and snapshots). Nothing moves when anything is in the way, and running it
//! again when nothing is left to move changes nothing. A definition whose
//! renderer is a committed bundle in its package's `dist` names the package
//! instead, which gains its own `renderer.json` (see `renderers`).

use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

use anyhow::{Context, Result, bail};
use regex::Regex;
use serde_json::{Value, json};

use crate::{artifact, layout};

mod renderers;

/// A file a migration moves, repository-relative.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Move {
    pub from: String,
    pub to: String,
}

/// One projection's migration.
#[derive(Clone, Debug, Default)]
pub struct Projection {
    pub id: String,
    pub moves: Vec<Move>,
    /// The files, at their new paths, whose paths inside were rewritten.
    pub rewritten: Vec<String>,
}

/// What a migration does, before it does it.
#[derive(Debug, Default)]
pub struct Plan {
    pub projections: Vec<Projection>,
    /// Definitions already in their folders whose paths to moved files were rewritten.
    pub updated: Vec<String>,
    /// Definitions whose renderer is named by its package from now on.
    pub renderers: Vec<renderers::Renderer>,
    /// The new contents of rewritten files, by their final path.
    writes: BTreeMap<String, String>,
}

impl Plan {
    /// The plan as JSON: `{projections: [{id, moves: [{from, to}], rewritten}]}`.
    pub fn json(&self, written: bool) -> Value {
        json!({
            "format": "projections.migration",
            "version": 0,
            "written": written,
            "projections": self.projections.iter().map(|projection| json!({
                "id": projection.id,
                "moves": projection.moves.iter().map(|moved| json!({"from": moved.from, "to": moved.to})).collect::<Vec<_>>(),
                "rewritten": projection.rewritten,
            })).collect::<Vec<_>>(),
            "updated": self.updated,
            "renderers": self.renderers.iter().map(|renderer| json!({
                "id": renderer.id, "definition": renderer.definition, "package": renderer.package, "build": renderer.built,
            })).collect::<Vec<_>>(),
        })
    }

    /// The plan as text, in the past tense once `written`.
    pub fn text(&self, written: bool) -> String {
        if self.projections.is_empty() && self.renderers.is_empty() {
            return "Nothing to migrate: every projection is in its own folder.\n".to_owned();
        }
        let (moved, rewrote) = if written {
            ("Moved", "Rewrote paths in")
        } else {
            ("Would move", "Would rewrite paths in")
        };
        let mut text = String::new();
        for projection in &self.projections {
            text.push_str(&format!("{}:\n", projection.id));
            for moving in &projection.moves {
                text.push_str(&format!("  {moved} {} -> {}\n", moving.from, moving.to));
            }
            for path in &projection.rewritten {
                text.push_str(&format!("  {rewrote} {path}\n"));
            }
        }
        for path in &self.updated {
            text.push_str(&format!("{rewrote} {path}\n"));
        }
        for renderer in &self.renderers {
            text.push_str(&renderer.text(written));
        }
        if !written {
            text.push_str("\nNothing was changed (--dry-run).\n");
        }
        text
    }
}

/// The directory of a `/`-separated path; empty at the root.
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(directory, _)| directory)
}

/// `to` (repository-relative) relative to the directory `from`.
fn relative(from: &str, to: &str) -> String {
    let from: Vec<&str> = from.split('/').filter(|part| !part.is_empty()).collect();
    let to: Vec<&str> = to.split('/').filter(|part| !part.is_empty()).collect();
    let common = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let mut parts: Vec<&str> = vec![".."; from.len() - common];
    parts.extend(&to[common..]);
    parts.join("/")
}

/// Whether a path written in a file is one to rewrite: relative, not a URL.
fn rewritable(path: &str) -> bool {
    !path.is_empty() && !path.contains("://") && !path.starts_with(['/', '#', '\\'])
}

/// `path`, written relative to the directory `before`, written relative to
/// the directory `after` instead, so it still names the same file; `None`
/// when it needs no change (or leaves the repository).
fn moved_relative(path: &str, before: &str, after: &str) -> Option<String> {
    if !rewritable(path) || before == after {
        return None;
    }
    let target = projections_extractor_sdk::project_path(before, path).ok()?;
    let rewritten = relative(after, &target);
    (rewritten != path).then_some(rewritten)
}

/// A project-relative `path` from a definition, after `moves` (repository-relative); `None` when it names no moved file.
fn moved_project_path(path: &str, moves: &BTreeMap<String, String>) -> Option<String> {
    let prefix = crate::project::prefix();
    let resolved = crate::project::resolve(path).ok()?;
    let to = moves.get(&resolved)?;
    let to = if prefix.is_empty() { to.clone() } else { relative(prefix, to) };
    Some(if path.starts_with("./") { format!("./{to}") } else { to })
}

/// A definition's text with every string that names a moved file rewritten,
/// and its relative `$schema` rewritten for its own move from `before` to `after`.
fn rewrite_definition(text: &str, moves: &BTreeMap<String, String>, before: &str, after: &str) -> String {
    static STRING: std::sync::LazyLock<Regex> =
        std::sync::LazyLock::new(|| Regex::new(r#"("\$schema"\s*:\s*)?"((?:[^"\\]|\\.)*)""#).expect("a valid pattern"));
    STRING
        .replace_all(text, |captures: &regex::Captures| {
            let whole = captures[0].to_owned();
            let literal = &whole[captures.get(1).map_or(0, |key| key.len())..];
            let Ok(value) = serde_json::from_str::<String>(literal) else {
                return whole;
            };
            let rewritten = match captures.get(1) {
                Some(_) => moved_relative(&value, parent(before), parent(after)),
                None => moved_project_path(&value, moves),
            };
            match rewritten {
                Some(rewritten) => format!(
                    "{}{}",
                    captures.get(1).map_or("", |key| key.as_str()),
                    serde_json::to_string(&rewritten).unwrap_or(whole.clone())
                ),
                None => whole,
            }
        })
        .into_owned()
}

/// A moved YAML file's text with its relative paths rewritten for its move from
/// `before` to `after`: its `yaml-language-server` `$schema` comment, and, in
/// comparator tests, each case's fixture files (`before: path` or
/// `before: {file: path}`, `after` likewise) and snapshot. A path that needs
/// rewriting but is written in a way this can't rewrite exactly (a block
/// scalar, or a quoted one with escapes) is an error, so nothing moves.
fn rewrite_yaml(text: &str, before: &str, after: &str, comparator_tests: bool) -> Result<String> {
    static SCHEMA: std::sync::LazyLock<Regex> =
        std::sync::LazyLock::new(|| Regex::new(r"(?m)^(#\s*yaml-language-server:\s*\$schema=)(\S+)").expect("a valid pattern"));
    let (from, to) = (parent(before), parent(after));
    let text = SCHEMA
        .replace_all(text, |captures: &regex::Captures| {
            let path = &captures[2];
            format!(
                "{}{}",
                &captures[1],
                moved_relative(path, from, to).unwrap_or_else(|| path.to_owned())
            )
        })
        .into_owned();
    if !comparator_tests {
        return Ok(text);
    }
    let Ok(document) = projections_rules_yaml::parse(&text) else {
        // Not valid YAML: nothing to rewrite in it, and its tests already fail where they are.
        return Ok(text);
    };
    let mut lines: Vec<String> = text.split('\n').map(str::to_owned).collect();
    // Each fixture and snapshot path, where it is written: (line, column), its value and its rewrite.
    let mut edits: Vec<(usize, usize, String, String)> = Vec::new();
    for (index, case) in document.value["cases"].as_array().into_iter().flatten().enumerate() {
        let mut pointers = vec![(format!("/cases/{index}/snapshot"), &case["snapshot"])];
        for side in ["before", "after"] {
            match &case[side] {
                Value::String(_) => pointers.push((format!("/cases/{index}/{side}"), &case[side])),
                source => pointers.push((format!("/cases/{index}/{side}/file"), &source["file"])),
            }
        }
        for (pointer, value) in pointers {
            let Some(value) = value.as_str() else { continue };
            let Some(rewritten) = moved_relative(value, from, to) else {
                continue;
            };
            let written = document.positions.get(&pointer).and_then(|position| match position.style {
                projections_rules_yaml::Style::Inline { quoted } => {
                    let column = position.column + usize::from(quoted);
                    let line = lines.get(position.line - 1)?;
                    let start: usize = line.chars().take(column - 1).map(char::len_utf8).sum();
                    line.get(start..)?.starts_with(value).then_some((position.line, start))
                }
                projections_rules_yaml::Style::Block { .. } => None,
            });
            let Some((line, start)) = written else {
                bail!(
                    "{before}: {pointer} ({value}) is written in a way migrate can't rewrite: write it as {rewritten}, relative to {after}, by hand, or as a plain or quoted string without escapes, then migrate"
                );
            };
            edits.push((line, start, value.to_owned(), rewritten));
        }
    }
    edits.sort();
    for (line, start, value, rewritten) in edits.into_iter().rev() {
        lines[line - 1].replace_range(start..start + value.len(), &rewritten);
    }
    Ok(lines.join("\n"))
}

/// Why `moving` can't happen in the checkout at `root`, if it can't: its source
/// isn't a regular file, or a folder on the way to it or to its destination is
/// a symlink or not a folder, or its destination exists.
fn blocked(root: &Path, moving: &Move) -> Option<String> {
    match std::fs::symlink_metadata(root.join(&moving.from)) {
        Ok(metadata) if metadata.is_file() => {}
        _ => return Some(format!("{} is not a regular file", moving.from)),
    }
    for (path, must_exist) in [(parent(&moving.from), true), (parent(&moving.to), false)] {
        let mut ancestor = String::new();
        for component in path.split('/') {
            if !ancestor.is_empty() {
                ancestor.push('/');
            }
            ancestor.push_str(component);
            match std::fs::symlink_metadata(root.join(&ancestor)) {
                Ok(metadata) if metadata.is_symlink() => return Some(format!("{ancestor} is a symlink, so {} can't move", moving.from)),
                Ok(metadata) if !metadata.is_dir() => {
                    return Some(format!(
                        "{ancestor} is not a folder, so {} can't move to {}",
                        moving.from, moving.to
                    ));
                }
                Ok(_) => {}
                Err(_) if !must_exist => break,
                Err(_) => return Some(format!("{ancestor} can't be read, so {} can't move", moving.from)),
            }
        }
    }
    exists(root, &moving.to).then(|| format!("{} can't move to {}, which already exists", moving.from, moving.to))
}

fn exists(root: &Path, path: &str) -> bool {
    std::fs::symlink_metadata(root.join(path)).is_ok()
}

fn read(root: &Path, path: &str) -> Result<String> {
    String::from_utf8(crate::runtime::read_regular(&root.join(path), 4 * 1024 * 1024)?).with_context(|| format!("{path} is not UTF-8"))
}

/// The comparator file `definition` names, when it is one of the projection's own that the flat layout named after it
/// (`<id>.comparator.yaml` beside the definition, or `<id>/<id>.comparator.yaml`), with its extension.
fn own_comparator(definition: &Value, directory: &str, names: &[&str]) -> Option<(String, &'static str)> {
    let path = crate::project::resolve(artifact::custom_comparator(definition)?).ok()?;
    ["yaml", "yml"].into_iter().find_map(|extension| {
        names
            .iter()
            .flat_map(|name| {
                [
                    format!("{directory}/{name}.comparator.{extension}"),
                    format!("{directory}/{name}/{name}.comparator.{extension}"),
                ]
            })
            .any(|candidate| candidate == path)
            .then(|| (path.clone(), extension))
    })
}

/// Plans the migration of the project's flat projections in the checkout at `root`.
pub fn plan(root: &Path) -> Result<Plan> {
    let mut plan = Plan::default();
    let mut moves: BTreeMap<String, String> = BTreeMap::new();
    // Each migrating definition: its id, where it was and where it goes.
    let mut definitions: Vec<(String, String, String)> = Vec::new();
    let mut problems = Vec::new();
    let mut ids = BTreeMap::new();
    let relative = |path: &Path| path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
    // The projections already in folders, in either definition directory: by ID (their folder's name), and every one
    // of their files, whose paths are rewritten too when they name a moved file.
    let mut folders: BTreeMap<String, String> = BTreeMap::new();
    for directory in crate::project::directories() {
        for (path, found) in layout::definition_files_on_disk(root, &directory) {
            let file = relative(&path);
            if let (layout::Layout::Folder, Some(id)) = (found, file.rsplit('/').nth(1)) {
                folders.entry(id.to_owned()).or_insert_with(|| file.clone());
            }
        }
    }
    for directory in crate::project::directories() {
        for (path, found) in layout::definition_files_on_disk(root, &directory) {
            if found != layout::Layout::Flat {
                continue;
            }
            let file = relative(&path);
            let name = file
                .strip_prefix(&format!("{directory}/"))
                .and_then(|name| name.strip_suffix(".json"))
                .unwrap_or_default()
                .to_owned();
            let text = read(root, &file)?;
            let Some(id) = artifact::parse(&text)
                .ok()
                .and_then(|value| value["id"].as_str().map(str::to_owned))
                .filter(|id| !id.is_empty() && !id.contains(['/', '\\']) && id != "." && id != "..")
            else {
                problems.push(format!(
                    "{file} has no valid projection ID, so where it goes is unknown: fix it, then migrate"
                ));
                continue;
            };
            if let Some(other) = ids.insert(id.clone(), file.clone()) {
                problems.push(format!("{other} and {file} both define projection {id}: keep one, then migrate"));
                continue;
            }
            if let Some(folder) = folders.get(&id) {
                problems.push(format!(
                    "Projection {id} is defined in both layouts, {folder} and the deprecated flat {file}: keep {folder}, and delete {file} or move what it holds into the folder"
                ));
                continue;
            }
            let definition = artifact::parse(&text)?;
            let target = layout::folder_definition(&directory, &id);
            let mut projection = Projection {
                id: id.clone(),
                ..Projection::default()
            };
            projection.moves.push(Move {
                from: file.clone(),
                to: target.clone(),
            });
            for rules in layout::RULES.iter().chain(&layout::RULE_TESTS) {
                let flat = format!("{directory}/{id}.{rules}");
                if exists(root, &flat) {
                    projection.moves.push(Move {
                        from: flat,
                        to: format!("{directory}/{id}/{rules}"),
                    });
                }
            }
            let names: Vec<&str> = [id.as_str(), name.as_str()]
                .into_iter()
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            if let Some((comparator, extension)) = own_comparator(&definition, &directory, &names)
                && exists(root, &comparator)
            {
                let tests = comparator.replace(&format!(".comparator.{extension}"), &format!(".comparator.test.{extension}"));
                projection.moves.push(Move {
                    from: comparator,
                    to: format!("{directory}/{id}/comparator.{extension}"),
                });
                if exists(root, &tests) {
                    projection.moves.push(Move {
                        from: tests,
                        to: format!("{directory}/{id}/comparator.test.{extension}"),
                    });
                }
            }
            for moving in &projection.moves {
                problems.extend(blocked(root, moving));
                moves.insert(moving.from.clone(), moving.to.clone());
            }
            definitions.push((id, file, target));
            plan.projections.push(projection);
        }
    }
    if !problems.is_empty() {
        bail!("Nothing was migrated:\n  {}", problems.join("\n  "));
    }
    // Rewrite the paths in each migrating definition, and in each moved YAML file.
    for (index, (_, from, to)) in definitions.iter().enumerate() {
        let text = read(root, from)?;
        let rewritten = rewrite_definition(&text, &moves, from, to);
        if rewritten != text {
            artifact::parse(&rewritten).with_context(|| format!("Rewriting the paths in {from} would make it invalid"))?;
            plan.projections[index].rewritten.push(to.clone());
            plan.writes.insert(to.clone(), rewritten);
        }
    }
    // A projection already in its folder may name a file that moves, such as a comparator it shares.
    if !moves.is_empty() {
        for path in folders.values() {
            let text = read(root, path)?;
            let rewritten = rewrite_definition(&text, &moves, path, path);
            if rewritten != text {
                artifact::parse(&rewritten).with_context(|| format!("Rewriting the paths in {path} would make it invalid"))?;
                plan.updated.push(path.clone());
                plan.writes.insert(path.clone(), rewritten);
            }
        }
    }
    // Each definition, at its final path, whose renderer is a committed bundle in its package's dist.
    let finals = definitions
        .iter()
        .map(|(_, from, to)| (from.clone(), to.clone()))
        .chain(folders.values().map(|path| (path.clone(), path.clone())));
    for (from, to) in finals {
        let text = match plan.writes.get(&to) {
            Some(text) => text.clone(),
            None => read(root, &from)?,
        };
        if let Some((renderer, rewritten, (source, contents))) = renderers::plan(root, &to, &text)? {
            plan.writes.insert(to, rewritten);
            plan.writes.insert(source, contents);
            plan.renderers.push(renderer);
        }
    }
    for projection in &mut plan.projections {
        for moving in &projection.moves {
            if !(moving.from.ends_with(".yaml") || moving.from.ends_with(".yml")) {
                continue;
            }
            let text = read(root, &moving.from)?;
            let tests = moving.to.ends_with(".comparator.test.yaml")
                || moving.to.ends_with(".comparator.test.yml")
                || moving.to.ends_with("/comparator.test.yaml")
                || moving.to.ends_with("/comparator.test.yml");
            let rewritten = rewrite_yaml(&text, &moving.from, &moving.to, tests)?;
            if rewritten != text {
                projection.rewritten.push(moving.to.clone());
                plan.writes.insert(moving.to.clone(), rewritten);
            }
        }
    }
    Ok(plan)
}

/// Carries out `plan` in the checkout at `root`: `git mv` for the files `git`
/// tracks (when `git` is the repository's runner), a rename for the others,
/// then the rewritten contents.
pub fn apply(root: &Path, plan: &Plan, git: Option<&crate::runtime::Runner>) -> Result<()> {
    let moves: Vec<&Move> = plan.projections.iter().flat_map(|projection| &projection.moves).collect();
    let tracked: BTreeSet<String> = match git {
        Some(runner) => {
            let paths: Vec<&str> = moves
                .iter()
                .map(|moving| moving.from.as_str())
                .chain(plan.updated.iter().map(String::as_str))
                .collect();
            let listed = runner.git_paths(root, &["ls-files", "-z"], &paths, 16 * 1024 * 1024, &[])?;
            String::from_utf8_lossy(&listed)
                .split('\0')
                .filter(|path| !path.is_empty())
                .map(str::to_owned)
                .collect()
        }
        None => BTreeSet::new(),
    };
    for moving in moves {
        std::fs::create_dir_all(root.join(parent(&moving.to))).with_context(|| format!("Cannot create the folder for {}", moving.to))?;
        match git.filter(|_| tracked.contains(&moving.from)) {
            Some(runner) => {
                runner
                    .git(root, &["mv", "--", &moving.from, &moving.to], None, 1024 * 1024)
                    .with_context(|| format!("git mv {} {} failed", moving.from, moving.to))?;
            }
            None => std::fs::rename(root.join(&moving.from), root.join(&moving.to))
                .with_context(|| format!("Cannot move {} to {}", moving.from, moving.to))?,
        }
    }
    for (path, contents) in &plan.writes {
        std::fs::write(root.join(path), contents).with_context(|| format!("Cannot write {path}"))?;
    }
    // What git mv staged is staged with its rewritten paths, so the migration is one staged change.
    let staged: Vec<&str> = plan
        .projections
        .iter()
        .flat_map(|projection| &projection.moves)
        .filter(|moving| tracked.contains(&moving.from) && plan.writes.contains_key(&moving.to))
        .map(|moving| moving.to.as_str())
        .chain(plan.updated.iter().filter(|path| tracked.contains(*path)).map(String::as_str))
        .collect();
    // A staged definition that names its renderer's package now stages that package's new renderer.json with it.
    let staged: Vec<&str> = plan
        .renderers
        .iter()
        .filter(|renderer| staged.contains(&renderer.definition.as_str()))
        .map(|renderer| renderer.source.as_str())
        .chain(staged.iter().copied())
        .collect();
    if let Some(runner) = git
        && !staged.is_empty()
    {
        runner.git_paths(root, &["add"], &staged, 1024 * 1024, &[])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
