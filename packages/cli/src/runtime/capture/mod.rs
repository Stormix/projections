//! Locating revisions in Git and reading or materializing their files.

mod locate;
mod materialize;
mod read;
mod too_large;

pub(in crate::runtime) use too_large::{copy_limit, copy_limit_text};

use std::{
    collections::{BTreeMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use serde_json::Value;

use super::{
    Runner,
    revision::{Revision, Storage, listed_path, safe_path, write_entry},
};

/// A revision's files as Git (or the working tree) lists them.
#[derive(Default)]
struct Listing {
    files: Vec<String>,
    /// Each file's Git mode and, read from Git objects, its blob.
    entries: BTreeMap<String, (String, Option<String>)>,
    /// Submodule gitlinks and other special entries.
    skipped: Vec<String>,
    /// Paths this platform can't write as named, and why.
    unwritable: BTreeMap<String, String>,
}

impl Listing {
    fn add(&mut self, filename: &str, mode: &str, object: Option<String>) {
        self.entries.insert(filename.to_owned(), (mode.to_owned(), object));
        self.files.push(filename.to_owned());
    }

    /// Writes `filename` under `target` and lists it, or records it as
    /// unwritable when another of the revision's paths already holds its name.
    fn write(&mut self, target: &Path, filename: &str, bytes: &[u8], mode: &str, object: Option<String>) -> Result<()> {
        match write_entry(target, filename, bytes, mode)? {
            Some(reason) => {
                self.unwritable.insert(filename.to_owned(), reason);
            }
            None => self.add(filename, mode, object),
        }
        Ok(())
    }

    /// Whether `filename` is listed: an unsafe one fails, naming it; one this
    /// platform can't write is recorded as skipped instead.
    fn admits(&mut self, filename: &str) -> Result<bool> {
        match listed_path(filename)? {
            Some(reason) => {
                self.unwritable.insert(filename.to_owned(), reason);
                Ok(false)
            }
            None => Ok(true),
        }
    }

    fn revision(mut self, storage: Storage, repository: Value, tree: Option<String>) -> Revision {
        // A long pathspec is listed in several runs, which list a path inside two of its paths twice.
        self.files.dedup();
        self.skipped.dedup();
        Revision {
            storage,
            files: self.files,
            entries: self.entries,
            skipped: self.skipped,
            unwritable: self.unwritable,
            repository,
            tree,
            identity: std::sync::OnceLock::new(),
        }
    }
}

/// A commit's file listed by `git ls-tree`: its mode, blob and path.
struct TreeEntry {
    mode: String,
    object: String,
    filename: String,
}

/// The pathspecs of `paths` ([`Runner::git_paths`] puts them after `--`), each checked to be safe; none for the whole
/// revision.
fn pathspec(paths: Option<&[String]>) -> Result<Vec<&str>> {
    let Some(paths) = paths else {
        return Ok(Vec::new());
    };
    for path in paths {
        safe_path(path)?;
    }
    Ok(paths.iter().map(String::as_str).collect())
}

/// Pairs of `paths` that are one name when case is ignored, the later in byte
/// order (the one written out second, and so skipped) first: two files, or a
/// file and a directory another path is inside.
fn case_collisions<'a>(paths: &[&'a str]) -> Vec<(&'a str, &'a str)> {
    let mut files: BTreeMap<String, &str> = BTreeMap::new();
    let mut collisions = Vec::new();
    for path in paths {
        if let Some(other) = files.insert(path.to_lowercase(), path) {
            collisions.push((other.max(path), other.min(path)));
        }
    }
    for path in paths {
        let mut end = 0;
        while let Some(offset) = path[end..].find('/') {
            end += offset;
            if let Some(file) = files.get(&path[..end].to_lowercase()) {
                collisions.push((file.max(path), file.min(path)));
            }
            end += 1;
        }
    }
    collisions
}

/// Whether the file system revisions are materialized to ignores case.
fn case_insensitive_temporary() -> Result<bool> {
    let probe = tempfile::Builder::new().prefix("projections-case-").tempdir()?;
    fs::write(probe.path().join("a"), "")?;
    Ok(fs::symlink_metadata(probe.path().join("A")).is_ok())
}

/// The NUL-separated names or lines Git printed, without empty ones.
fn names(bytes: &[u8]) -> Result<impl Iterator<Item = &str>> {
    Ok(std::str::from_utf8(bytes)?.split('\0').filter(|name| !name.is_empty()))
}

/// Untracked nested repositories are listed as directories: skips one.
fn skip_nested(filename: &str, skipped: &mut Vec<String>) -> Result<bool> {
    let Some(directory) = filename.strip_suffix('/') else {
        return Ok(false);
    };
    listed_path(directory)?;
    skipped.push(directory.to_owned());
    Ok(true)
}

/// Tracked paths a revision can't hold as named on this platform, each with
/// why: what `projections doctor` reports.
#[derive(Debug, Default)]
pub struct UnmaterializablePaths {
    /// Refused: every revision holding one fails.
    pub refused: Vec<String>,
    /// Skipped, with a limitation naming them.
    pub skipped: Vec<String>,
}

impl Runner {
    /// The paths `HEAD` and the index track that this platform can't
    /// materialize as named: unsafe ones, names it can't write, and names that
    /// collide on the case-insensitive file system revisions are written to.
    pub fn unmaterializable_paths(&self) -> Result<UnmaterializablePaths> {
        let root = self.repository_root()?;
        let indexed = self.git(&root, &["ls-files", "-z", "--cached"], None, 64 * 1024 * 1024)?;
        // A checkout can't hold a path its platform can't write, so the index may lack one HEAD has.
        #[expect(
            clippy::disallowed_methods,
            reason = "a repository without commits has no HEAD tree, and then the index is all that is tracked"
        )]
        let committed = self
            .git(
                &root,
                &["ls-tree", "-rz", "--name-only", "--full-tree", "HEAD"],
                None,
                64 * 1024 * 1024,
            )
            .unwrap_or_default();
        let tracked: std::collections::BTreeSet<&str> = names(&indexed)?.chain(names(&committed)?).collect();
        let mut report = UnmaterializablePaths::default();
        for filename in &tracked {
            if let Some(reason) = super::revision::unsafe_reason(filename) {
                report.refused.push(format!("{filename:?} ({reason})"));
            } else if let Some(reason) = super::revision::unwritable_reason(filename) {
                report.skipped.push(format!("{filename} ({reason})"));
            }
        }
        // Each snapshot on its own, so a staged case-only rename isn't a collision.
        let snapshots = [names(&indexed)?.collect::<Vec<_>>(), names(&committed)?.collect()];
        if snapshots.iter().any(|paths| !case_collisions(paths).is_empty()) && case_insensitive_temporary()? {
            let collided: std::collections::BTreeSet<String> = snapshots
                .iter()
                .flat_map(|paths| case_collisions(paths))
                .map(|(skipped, other)| format!("{skipped} (has the same name as {other} on this case-insensitive file system)"))
                .collect();
            report.skipped.extend(collided);
        }
        Ok(report)
    }

    /// The repository's Git common directory, canonical: shared by its worktrees.
    pub fn common_directory(&self) -> Result<PathBuf> {
        let root = self.repository_root()?;
        let directory = PathBuf::from(self.git_text(&root, &["rev-parse", "--git-common-dir"])?);
        let directory = if directory.is_absolute() { directory } else { root.join(directory) };
        Ok(projections_extractor_sdk::canonical(&directory)?)
    }

    /// The Git tree a revision (a commit or ref) holds.
    pub fn tree(&self, root: &Path, reference: &str) -> Result<String> {
        Ok(self
            .git_text(
                root,
                &["rev-parse", "--verify", "--end-of-options", &format!("{reference}^{{tree}}")],
            )?
            .trim()
            .to_owned())
    }

    pub fn repository_root(&self) -> Result<PathBuf> {
        let root = projections_extractor_sdk::canonical(&self.repo)?;
        let bare = self.git_text(&root, &["rev-parse", "--is-bare-repository"])? == "true";
        let reported = self.git_text(&root, &["rev-parse", if bare { "--absolute-git-dir" } else { "--show-toplevel" }])?;
        ensure!(
            projections_extractor_sdk::canonical(Path::new(&reported))? == root,
            "Repository path must identify the Git root"
        );
        Ok(root)
    }

    pub fn resolve(&self, root: &Path, reference: &str) -> Result<String> {
        ensure!(
            !reference.is_empty() && reference.len() <= 1024 && !reference.contains('\0'),
            "Invalid Git revision"
        );
        let revision = format!("{reference}^{{commit}}");
        let commit = self
            .git_text(
                root,
                &["rev-parse", "--verify", "--end-of-options", &revision],
            )
            .with_context(|| {
                if reference == "HEAD" {
                    "This repository has no commits yet, and Projections records the commit every working tree is based on. Commit once (for example git commit --allow-empty -m Start), then retry".to_owned()
                } else {
                    format!("Unknown Git revision {reference}")
                }
            })?;
        ensure!(
            [40, 64].contains(&commit.len()) && commit.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()),
            "Expected immutable Git commit"
        );
        Ok(commit)
    }

    /// The working tree's Git tree hash: the tree `git add -A` would commit,
    /// written with a temporary index seeded from the real one, so Git rehashes
    /// only files whose stat information changed. The user's index and refs are
    /// untouched; changed files' blobs are written to the object store, as
    /// `git stash` would, and `git gc` collects them.
    pub fn working_tree(&self) -> Result<String> {
        let root = self.repository_root()?;
        let index = PathBuf::from(self.git_text(&root, &["rev-parse", "--git-path", "index"])?);
        let index = if index.is_absolute() { index } else { root.join(index) };
        let directory = tempfile::Builder::new().prefix("projections-index-").tempdir()?;
        let temporary = directory.path().join("index");
        if index.is_file() {
            // The copy keeps the index's time: Git rehashes a file whose stat matches its entry when it isn't older than
            // the index, so a newer copy would hide a same-size edit made in the second the index was written.
            let mut index = fs::File::open(&index)?;
            let mut copy = fs::File::create(&temporary)?;
            io::copy(&mut index, &mut copy)?;
            copy.set_modified(index.metadata()?.modified()?)?;
        }
        let environment = [("GIT_INDEX_FILE", temporary.to_str().context("Non-UTF-8 temporary path")?)];
        self.git_with(&root, &["add", "-A", "--", "."], None, 1024 * 1024, &environment)?;
        let tree = self.git_with(&root, &["write-tree"], None, 1024, &environment)?;
        Ok(String::from_utf8(tree)?.trim().to_owned())
    }

    /// Whether `reference` is the working tree, and the commit it is (or is based on).
    fn revision_commit(&self, repository: &Path, reference: &str) -> Result<(bool, String)> {
        let working = reference == "working-tree";
        ensure!(
            !working || self.git_text(repository, &["rev-parse", "--is-bare-repository"])? != "true",
            "Bare repository has no working tree"
        );
        let commit = self.resolve(repository, if working { "HEAD" } else { reference })?;
        Ok((working, commit))
    }

    /// A commit's regular files and symlinks under `pathspec`, from `git ls-tree`;
    /// the submodule gitlinks and other special entries it skips, and the
    /// paths this platform can't write, go to `listing`.
    fn tree_entries(
        &self,
        repository: &Path,
        commit: &str,
        pathspec: &[&str],
        maximum: usize,
        listing: &mut Listing,
    ) -> Result<Vec<TreeEntry>> {
        let arguments = ["--literal-pathspecs", "ls-tree", "-rz", "--full-tree", commit];
        let listed = self.git_paths(repository, &arguments, pathspec, maximum, &[])?;
        let mut entries = Vec::new();
        // A long pathspec is listed in several runs, which list a path inside two of its paths twice.
        let mut seen = HashSet::new();
        for line in names(&listed)? {
            let (record, filename) = line.split_once('\t').context("Invalid Git tree entry")?;
            if !seen.insert(filename) {
                continue;
            }
            let parts: Vec<_> = record.split(' ').collect();
            ensure!(parts.len() == 3, "Invalid Git tree entry: {filename:?}");
            if !listing.admits(filename)? {
                continue;
            }
            if !(parts[1] == "blob" && ["100644", "100755", "120000"].contains(&parts[0])) {
                // Submodule gitlinks (160000 commit) and other special entries.
                listing.skipped.push(filename.to_owned());
                continue;
            }
            entries.push(TreeEntry {
                mode: parts[0].to_owned(),
                object: parts[2].to_owned(),
                filename: filename.to_owned(),
            });
        }
        Ok(entries)
    }
}

#[cfg(test)]
mod tests;
