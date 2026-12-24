//! Lending a copy the working tree's installed packages: a run whose dependencies are borrowed from the working tree
//! (a temporary copy, or a workspace that didn't install the commit's own) gets a `node_modules` of its own in each
//! directory where the working tree has one, its entries links to the working tree's, so a Node extractor's imports,
//! and those of the project's modules it loads from `repository.root`, resolve as they do in place, whatever runs the
//! extractor (`node`, `npx tsx`). An entry that is the repository's own source (an npm workspace package, linked to
//! `packages/model`) is linked to the copy's instead, when the copy holds it, so the examined revision's source is
//! what it loads, not the working tree's. What it loads from them is nothing a cache key holds, so a run that may be
//! lent them is never read from or written to the cache ([`predict`]).
//!
//! The packages are the working tree's own, not copies. No step the runner manages (a prepare step, an install, a
//! workspace's checkout, copying build outputs) runs while they're lent: nothing is lent where the copy already has a
//! `node_modules` of an install (one a commit's own install put there, which wins; a leased workspace keeps another
//! run's only when it was installed from the same lockfile, [`retained`]), only inside the copy's own directories and
//! only from a `node_modules` inside the repository; and a leased workspace, which keeps ignored files between runs
//! and may later install a commit's own packages, never keeps one. Where the commit tracks files in a `node_modules`
//! and it holds nothing else, the working tree's entries are lent beside them, one link each, never in place of an
//! entry the commit tracks. What was lent (the directories made, and each link added beside tracked files) is recorded,
//! removed when the run ends ([`Lent`]'s drop) only once established as what lending made and reached through real
//! directories, never following a link ([`cleanup`]), and what remains is removed when the slot is next leased, which
//! fails rather than go ahead when it can't be ([`reclaim`]).

use std::{
    collections::BTreeSet,
    fs,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
};

use anyhow::{Context, Result};

/// How many links that couldn't be made a limitation names.
const NAMED_FAILURES: usize = 3;

/// What one run lent a copy: the `node_modules` directories it made there and the links it added beside a commit's
/// tracked files, removed when it is dropped, before the copy or workspace that holds them is released; the record a
/// leased workspace keeps of them until then; the links that couldn't be made; and the workspace packages that may load
/// the working tree's source.
#[must_use = "what was lent is removed when it is dropped"]
pub(super) struct Lent {
    made: Vec<Lending>,
    /// Each `node_modules` the commit tracks files in that the working tree's packages were lent beside,
    /// repository-relative.
    beside: Vec<String>,
    /// Each entry the working tree installs that the commit tracks in such a `node_modules`, repository-relative: the
    /// commit's own is kept.
    shadowed: Vec<String>,
    /// Each link that couldn't be made, repository-relative, and why.
    failed: Vec<String>,
    /// Each package linked to the repository's own source that the copy doesn't hold: `(name, path)`.
    unheld: Vec<(String, String)>,
    /// The workspace packages linked to the copy's source that an installed package, linked to the working tree's,
    /// may import, `(name, path)`: Node resolves that import from the working tree, where the installed package is.
    transitive: Vec<(String, String)>,
    /// The workspace packages beside a lent `.bin`, `(name, path)`, whose executables are the working tree's.
    executables: Vec<(String, String)>,
    record: Option<PathBuf>,
}

impl Lent {
    /// Whether it lent anything: such a run isn't cached.
    pub(super) fn lent(&self) -> bool {
        !self.made.is_empty()
    }

    /// What the run's limitations say about what was lent: that the run isn't cached, links that couldn't be made
    /// (Windows without the privilege to make them), whose imports don't resolve, and what may load the working
    /// tree's source.
    pub(super) fn limitations(&self) -> Vec<String> {
        let mut limitations = Vec::new();
        if self.lent() {
            limitations.push("Not cached: it borrowed the working tree's installed packages, which its cache key doesn't hold.".to_owned());
        }
        if !self.beside.is_empty() {
            let mut said = format!(
                "This commit tracks files in {}, so the working tree's installed packages were lent beside them.",
                self.beside.join(", ")
            );
            if !self.shadowed.is_empty() {
                said.push_str(&format!(
                    " Where it tracks an entry the working tree also installs ({}), the commit's own is used.",
                    some(&self.shadowed)
                ));
            }
            limitations.push(said);
        }
        if !self.failed.is_empty() {
            let named = some(&self.failed);
            limitations.push(format!(
                "The working tree's installed packages couldn't all be linked into the copy ({named}), so a Node extractor's imports of those don't resolve. On Windows, turn on Developer Mode or grant the privilege to create symbolic links."
            ));
        }
        if !self.transitive.is_empty() {
            let names: Vec<&str> = self.transitive.iter().map(|(name, _)| name.as_str()).collect();
            limitations.push(format!(
                "Installed packages that import the repository's own workspace packages ({}) resolve them from the working tree, where they are installed, so those imports may load the working tree's source rather than this revision's.",
                names.join(", ")
            ));
        }
        if !self.unheld.is_empty() {
            let named: Vec<String> = self.unheld.iter().map(named).collect();
            limitations.push(format!(
                "Installed packages that are the repository's own source the copy doesn't hold load the working tree's: {}.",
                named.join(", ")
            ));
        }
        if !self.executables.is_empty() {
            let names: Vec<&str> = self.executables.iter().map(|(name, _)| name.as_str()).collect();
            limitations.push(format!(
                "Executables run through node_modules/.bin are the working tree's, so one a workspace package provides ({}) runs the working tree's source.",
                names.join(", ")
            ));
        }
        limitations
    }

    /// The workspace packages that may load the repository's own source from the working tree (the copy doesn't
    /// hold it, an installed package imports it, or its executables run through a lent `.bin`), which `allowed`
    /// doesn't admit (repository-relative), as `name → path`.
    pub(super) fn linked_source(&self, allowed: impl Fn(&str) -> bool) -> Vec<String> {
        self.linked_source_via(|_, _, path| !allowed(path))
    }

    /// [`Lent::linked_source`], keeping each `(name, path)` that `kept` keeps given how it may load the working
    /// tree's source.
    pub(super) fn linked_source_via(&self, kept: impl Fn(Via, &str, &str) -> bool) -> Vec<String> {
        let mut found: Vec<String> = [
            (Via::Unheld, &self.unheld),
            (Via::Installed, &self.transitive),
            (Via::Executable, &self.executables),
        ]
        .into_iter()
        .flat_map(|(how, packages)| packages.iter().map(move |package| (how, package)))
        .filter(|(how, (name, path))| kept(*how, name, path))
        .map(|(_, package)| named(package))
        .collect();
        found.sort();
        found.dedup();
        found
    }

    /// Links `entries`, the working tree's `node_modules` `relative` to the repository, into `directory`, the copy's
    /// at the same path, which lending just made: each `@scope` directory's one level deeper. Returns the workspace
    /// packages it linked to the copy's source, `(name, path)`, and whether it linked a `.bin`.
    fn fill(&mut self, relative: &str, entries: Vec<Entry>, directory: &Path) -> (Vec<(String, String)>, bool) {
        let (mut linked, mut missed) = (Vec::new(), Vec::new());
        for entry in entries {
            if let Some((scope, _)) = entry.name.split_once('/')
                && fs::symlink_metadata(directory.join(scope)).is_err()
                && let Err(error) = fs::create_dir(directory.join(scope))
            {
                self.failed.push(format!("{relative}/{scope} ({error})"));
                missed.push(entry);
                continue;
            }
            match link_entry(&entry.target, &directory.join(&entry.name)) {
                Ok(()) => linked.push(entry),
                Err(error) => {
                    self.failed.push(format!("{relative}/{} ({error})", entry.name));
                    missed.push(entry);
                }
            }
        }
        self.linked(linked, missed)
    }
}

/// How a lent workspace package may load the working tree's source ([`Lent::linked_source_via`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Via {
    /// The copy doesn't hold it, so importing it by name loads the working tree's.
    Unheld,
    /// An installed package, the working tree's, may import it, resolving it there.
    Installed,
    /// Its executables, beside a lent `.bin`, are the working tree's.
    Executable,
}

impl Drop for Lent {
    fn drop(&mut self) {
        // One whose ownership can't be established is left alone: in a temporary copy it goes with the copy, which is
        // removed without following links; a leased workspace keeps it recorded, and isn't used until it's gone.
        let remaining: Vec<&Lending> = self.made.iter().filter(|lending| !lending.remove()).collect();
        if let Some(record) = &self.record {
            if remaining.is_empty() {
                let _ = fs::remove_file(record);
            } else {
                let _ = cleanup::write_record(record, &remaining);
            }
        }
    }
}

/// Adds what `lent` says ([`Lent::limitations`]) to a run's `limitations`, each once: the examined revision's copy and
/// the program's may say the same.
pub(super) fn say(lent: &[Lent], limitations: &mut Vec<String>) {
    for limitation in lent.iter().flat_map(Lent::limitations) {
        if !limitations.contains(&limitation) {
            limitations.push(limitation);
        }
    }
}

/// The first of `named` a limitation names, then how many more.
fn some(named: &[String]) -> String {
    let more = named.len().saturating_sub(NAMED_FAILURES);
    let mut said = named[..named.len().min(NAMED_FAILURES)].join(", ");
    if more > 0 {
        said.push_str(&format!(" and {more} more"));
    }
    said
}

/// A workspace package, `(name, path)`, as `name → path`.
fn named((name, path): &(String, String)) -> String {
    format!("{name} → {}", if path.is_empty() { "." } else { path })
}

/// The working tree's `node_modules` a copy holding `files` (repository-relative) borrows: each in a directory that
/// holds one of them or is above it, repository-relative, with where it really is. Only one that is a directory inside
/// the repository, followed through any link, is lent.
pub(super) fn installed(repository: &Path, files: &[String]) -> Result<Vec<(String, PathBuf)>> {
    let canonical = fs::canonicalize(repository).with_context(|| format!("Cannot resolve {}", repository.display()))?;
    let mut found = Vec::new();
    let mut seen = BTreeSet::new();
    for path in files {
        let mut directory = Path::new(path).parent();
        while let Some(at) = directory {
            if !seen.insert(at.to_path_buf()) {
                break;
            }
            directory = at.parent();
            if !plain(at) {
                continue;
            }
            let modules = at.join("node_modules");
            if let Ok(target) = fs::canonicalize(repository.join(&modules))
                && target.starts_with(&canonical)
                && target.is_dir()
            {
                found.push((slashed(&modules), target));
            }
        }
    }
    found.sort();
    Ok(found)
}

/// Lends the copy at `copy` the working tree's installed packages ([`installed`]), where every directory on the way is
/// one of the copy's own (not a link): a `node_modules` of the copy's own at the same path, its entries linked
/// ([`Lent::fill`]), where it has none; and where it has one that holds only files `files` (the revision's) tracks,
/// the working tree's entries it lacks, linked one by one beside them ([`Lent::add`]). One that holds anything else is
/// an install's, which wins. `record`, for a leased workspace, is where what is made is recorded before it is made,
/// so [`reclaim`] removes any the run leaves.
pub(super) fn lend(repository: &Path, copy: &Path, files: &[String], record: Option<&Path>) -> Result<Lent> {
    let canonical = fs::canonicalize(repository).with_context(|| format!("Cannot resolve {}", repository.display()))?;
    let listed = retained::Tracked::of(files);
    let mut planned = Vec::new();
    for (relative, source) in installed(repository, files)? {
        let directory = copy.join(&relative);
        let parent = Path::new(&relative).parent().unwrap_or(Path::new(""));
        let free = fs::symlink_metadata(&directory).is_err_and(|error| error.kind() == ErrorKind::NotFound);
        let entries = || targets(&canonical, copy, &source);
        // Never into another file system mounted in the copy: what is lent there couldn't be cleaned up.
        if free && within(copy, parent) && mounts::mounted_on_the_way(copy, &directory).is_none() {
            planned.push((relative, Plan::Whole(Made::planned(copy, directory), entries())));
        } else if within(copy, Path::new(&relative))
            && !mounts::mounted_at(copy, &directory)
            && retained::only_tracked(copy, &directory, &relative, &listed)
        {
            let beside = Beside::planned(copy, &relative, &directory, entries());
            planned.push((relative, Plan::Beside(beside)));
        }
    }
    let recorded: Vec<Lending> = planned
        .iter()
        .flat_map(|(_, plan)| -> Vec<Lending> {
            match plan {
                Plan::Whole(made, _) => vec![Lending::Directory(made.clone())],
                Plan::Beside(beside) => beside.recorded().collect(),
            }
        })
        .collect();
    if let Some(record) = record.filter(|_| !recorded.is_empty()) {
        cleanup::write_record(record, &recorded.iter().collect::<Vec<_>>())?;
    }
    let mut lent = Lent {
        made: Vec::new(),
        beside: Vec::new(),
        shadowed: Vec::new(),
        failed: Vec::new(),
        unheld: Vec::new(),
        transitive: Vec::new(),
        executables: Vec::new(),
        record: record.map(Path::to_path_buf),
    };
    for (relative, plan) in planned {
        let unheld = lent.unheld.len();
        let (remapped, bin) = match plan {
            Plan::Whole(mut made, entries) => {
                if let Err(error) = fs::create_dir(&made.directory) {
                    lent.failed.push(format!("{relative} ({error})"));
                    continue;
                }
                made.made();
                let directory = made.directory.clone();
                lent.made.push(Lending::Directory(made));
                lent.fill(&relative, entries, &directory)
            }
            Plan::Beside(beside) => lent.add(&relative, beside),
        };
        if bin {
            let workspaces: Vec<(String, String)> = remapped.iter().chain(&lent.unheld[unheld..]).cloned().collect();
            lent.executables.extend(workspaces);
        }
        let names: Vec<String> = remapped.iter().map(|(name, _)| name.clone()).collect();
        if !names.is_empty() && lockfile::depended_on(repository, &relative, &names) {
            lent.transitive.extend(remapped);
        }
    }
    // What was made, with the directories' identities now they're made, so cleanup removes only those.
    if let Some(record) = record.filter(|_| lent.lent()) {
        cleanup::write_record(record, &lent.made.iter().collect::<Vec<_>>())?;
    }
    Ok(lent)
}

/// How lending fills one of the copy's `node_modules`: one it makes, with all the working tree's entries, or one the
/// commit tracks files in, beside them.
enum Plan {
    Whole(Made, Vec<Entry>),
    Beside(Beside),
}

/// The entries of the working tree's `node_modules` at `source`, by name: each `@scope` directory's one level deeper,
/// as `@scope/name`.
pub(super) fn entries(source: &Path) -> Vec<(String, PathBuf)> {
    let mut found = Vec::new();
    for entry in fs::read_dir(source).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('@') && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            for scoped in fs::read_dir(entry.path()).into_iter().flatten().flatten() {
                found.push((format!("{name}/{}", scoped.file_name().to_string_lossy()), scoped.path()));
            }
        } else {
            found.push((name, entry.path()));
        }
    }
    found
}

/// The repository's own source an installed package `from` is (an npm workspace package), repository-relative: a link
/// that resolves inside `repository` (canonical), outside any `node_modules`.
pub(super) fn workspace_source(repository: &Path, from: &Path) -> Option<String> {
    if !fs::symlink_metadata(from).is_ok_and(|metadata| metadata.is_symlink()) {
        return None;
    }
    let resolved = fs::canonicalize(from).ok()?;
    relative_to(repository, &resolved).filter(|path| !path.split('/').any(|part| part == "node_modules"))
}

/// `relative` with `/` between its components. Joined component by component: on Unix a backslash is part of a name,
/// not a separator.
fn slashed(relative: &Path) -> String {
    relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// Whether `relative` is a plain relative path: only named components.
fn plain(relative: &Path) -> bool {
    relative.components().all(|component| matches!(component, Component::Normal(_)))
}

/// Whether `relative` (a plain path) is a directory of `copy`'s own: it and every directory on the way to it a real
/// directory, never a link out of it.
fn within(copy: &Path, relative: &Path) -> bool {
    let mut path = copy.to_path_buf();
    plain(relative)
        && relative.components().all(|component| {
            path.push(component);
            fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_dir() && !metadata.is_symlink())
        })
}

/// `path` relative to `root` (both canonical), with `/` separators; `None` outside it.
fn relative_to(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    Some(relative.to_string_lossy().replace('\\', "/"))
}

#[cfg(unix)]
fn link_entry(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

/// On Windows a link to a directory and one to a file are different kinds.
#[cfg(windows)]
fn link_entry(target: &Path, link: &Path) -> std::io::Result<()> {
    if fs::metadata(target).is_ok_and(|metadata| metadata.is_dir()) {
        std::os::windows::fs::symlink_dir(target, link)
    } else {
        std::os::windows::fs::symlink_file(target, link)
    }
}

mod beside;
mod cleanup;
mod lockfile;
mod mounts;
mod predict;
pub(super) mod retained;

use beside::{Beside, Entry, targets};
pub(crate) use cleanup::reclaim;
use cleanup::{Lending, Linked, Made};
pub(crate) use retained::forget as forget_installs;

#[cfg(all(test, unix))]
mod tests;
