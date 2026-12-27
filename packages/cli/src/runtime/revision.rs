//! Revisions as the runner holds them (in place, materialized or as Git
//! objects) and safe handling of the paths and files written for them.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use serde_json::Value;
use tempfile::TempDir;

use super::MAX_BYTES;
pub use super::entries::read_regular;
pub(super) use super::entries::{
    listed_entry, listed_path, mode, read_bounded, read_regular_beneath, safe_path, windows_symlink, working_entry, write_entry,
};
pub(super) use super::entries::{unsafe_reason, unwritable_reason};

/// Where a revision's bytes are.
pub(super) enum Storage {
    /// A temporary materialization, removed on drop.
    Temporary(TempDir),
    /// The user's checkout, read in place (the working tree, or a commit that
    /// is its clean `HEAD`).
    InPlace(PathBuf),
    /// Git's object store only; nothing on disk.
    Objects,
}

pub(super) struct Revision {
    pub(super) storage: Storage,
    /// Every file, sorted.
    pub(super) files: Vec<String>,
    /// Each file's Git mode and, read from Git objects, its blob.
    pub(super) entries: BTreeMap<String, (String, Option<String>)>,
    /// Submodule gitlinks and other special entries that were not materialized,
    /// as `git archive` omits them.
    pub(super) skipped: Vec<String>,
    /// Paths this platform can't write as named (a `:` on Windows, or two
    /// that collide on a case-insensitive file system), skipped rather than
    /// failing the revision, and why.
    pub(super) unwritable: BTreeMap<String, String>,
    pub(super) repository: Value,
    /// The examined Git tree, for a commit.
    pub(super) tree: Option<String>,
    /// The working tree's identity, once taken ([`Runner::identity`]).
    pub(super) identity: std::sync::OnceLock<String>,
}

/// At most this many skipped paths are named in a limitation or notice.
const MAX_NAMED_SKIPPED: usize = 10;

/// Names skipped paths, capped at [`MAX_NAMED_SKIPPED`].
pub(super) fn named_paths(paths: &[String]) -> String {
    let mut named = paths.iter().take(MAX_NAMED_SKIPPED).cloned().collect::<Vec<_>>().join(", ");
    if paths.len() > MAX_NAMED_SKIPPED {
        named.push_str(&format!(" and {} more", paths.len() - MAX_NAMED_SKIPPED));
    }
    named
}

/// Whether a projection reading `scope` (everything, when `None`) could read `skipped`.
fn within(scope: Option<&[String]>, skipped: &str) -> bool {
    scope.is_none_or(|scope| {
        super::scope::within(scope, skipped)
            || scope.iter().any(|path| {
                let path = path.trim_end_matches('/');
                path.starts_with(&format!("{skipped}/"))
            })
    })
}

/// The limitation or notice naming `unwritable` paths, each with why.
pub(super) fn unwritable_limitation(unwritable: &[String]) -> String {
    format!(
        "{} {} can't be written on this platform, so {} skipped and extractors did not see {}: {}.",
        unwritable.len(),
        if unwritable.len() == 1 { "path's name" } else { "paths' names" },
        if unwritable.len() == 1 { "it was" } else { "they were" },
        if unwritable.len() == 1 { "it" } else { "them" },
        named_paths(unwritable)
    )
}

impl Revision {
    /// The directory holding the revision, when it is on disk.
    pub(super) fn directory(&self) -> Option<&Path> {
        match &self.storage {
            Storage::Temporary(temporary) => Some(temporary.path()),
            Storage::InPlace(root) => Some(root),
            Storage::Objects => None,
        }
    }

    /// The directory holding the revision, which callers have put on disk.
    pub(super) fn root(&self) -> &Path {
        self.directory().expect("the revision is materialized before its directory is used")
    }

    /// A definition's scope as this revision holds it: its globs resolved to the paths they match among the revision's
    /// files ([`super::scope::expand`]). `None` when it reads the whole revision.
    pub(super) fn scope(&self, definition: &Value) -> Option<Vec<String>> {
        super::effective_scope(definition).map(|scope| super::scope::expand(&scope, &self.files))
    }

    pub(super) fn is_commit(&self) -> bool {
        self.repository["kind"] == "commit"
    }

    /// Whether `path` is a regular file (not a symlink) of the revision.
    pub(super) fn is_regular(&self, path: &str) -> bool {
        self.entries.get(path).is_some_and(|(mode, _)| mode != "120000")
    }

    /// The skipped submodule or special entry that contains or is `path`.
    fn skipped_containing(&self, path: &str) -> Option<&str> {
        let path = path.trim_start_matches("./");
        self.skipped
            .iter()
            .find(|skipped| path == skipped.as_str() || path.starts_with(&format!("{skipped}/")))
            .map(String::as_str)
    }

    /// The limitation a materialization of this revision records.
    pub(super) fn materialized_limitation(&self) -> &'static str {
        if self.is_commit() {
            "Historical input is materialized from immutable raw Git blobs without checkout filters."
        } else {
            "Working-tree capture excludes ignored/generated inputs and is not an atomic filesystem transaction."
        }
    }

    /// The skipped submodules and special entries a projection reading
    /// `scope` (everything, when `None`) could have read.
    pub(super) fn skipped_within(&self, scope: Option<&[String]>) -> Vec<String> {
        self.skipped.iter().filter(|skipped| within(scope, skipped)).cloned().collect()
    }

    /// The paths this platform can't write that a projection reading `scope`
    /// (everything, when `None`) could have read, each with why.
    pub(super) fn unwritable_within(&self, scope: Option<&[String]>) -> Vec<String> {
        self.unwritable
            .iter()
            .filter(|(path, _)| within(scope, path))
            .map(|(path, reason)| format!("{path} ({reason})"))
            .collect()
    }

    /// The limitations recorded when entries within `scope` were skipped.
    pub(super) fn skipped_limitations(&self, scope: Option<&[String]>) -> Vec<String> {
        let skipped = self.skipped_within(scope);
        let unwritable = self.unwritable_within(scope);
        let mut limitations = Vec::new();
        if !skipped.is_empty() {
            limitations.push(format!(
                "{} submodule or special {} not materialized, as git archive omits them, so extractors did not see {}: {}.",
                skipped.len(),
                if skipped.len() == 1 { "entry was" } else { "entries were" },
                if skipped.len() == 1 { "it" } else { "them" },
                named_paths(&skipped)
            ));
        }
        if !unwritable.is_empty() {
            limitations.push(unwritable_limitation(&unwritable));
        }
        limitations
    }

    /// Fails clearly when a path the projection explicitly requires lies in a skipped entry.
    pub(super) fn require_materialized(&self, path: &str, purpose: &str) -> Result<()> {
        self.require_writable(path, purpose)?;
        if let Some(skipped) = self.skipped_containing(path) {
            bail!(
                "{purpose} {path} is inside {skipped}, a submodule or special entry that Projections does not materialize in {}",
                self.repository["ref"]
            );
        }
        Ok(())
    }

    /// Fails clearly when `path` is one this platform can't write, so it was skipped.
    pub(super) fn require_writable(&self, path: &str, purpose: &str) -> Result<()> {
        if let Some(reason) = self.unwritable.get(path.trim_start_matches("./")) {
            bail!(
                "{purpose} {path} was skipped in {}: its name can't be written on this platform ({reason}). Rename it, or run Projections on another platform",
                self.repository["ref"]
            );
        }
        Ok(())
    }

    pub(super) fn copy(&self) -> Result<Self> {
        if !matches!(self.storage, Storage::Temporary(_)) {
            return Ok(Self {
                storage: match &self.storage {
                    Storage::InPlace(root) => Storage::InPlace(root.clone()),
                    _ => Storage::Objects,
                },
                files: self.files.clone(),
                entries: self.entries.clone(),
                skipped: self.skipped.clone(),
                unwritable: self.unwritable.clone(),
                repository: self.repository.clone(),
                tree: self.tree.clone(),
                identity: self.identity.clone(),
            });
        }
        let temporary = tempfile::Builder::new().prefix("projections-native-").tempdir()?;
        for filename in &self.files {
            let metadata = fs::symlink_metadata(self.root().join(filename))?;
            // The stat only chooses how to read; each read refuses a link on the way.
            let bytes = if metadata.is_symlink() {
                projections_extractor_sdk::read_link_beneath(self.root(), filename)?
                    .to_str()
                    .context("Non-UTF8 symlink")?
                    .as_bytes()
                    .to_vec()
            } else {
                read_regular_beneath(self.root(), filename, MAX_BYTES)?
            };
            let skipped = write_entry(temporary.path(), filename, &bytes, mode(&metadata))?;
            debug_assert!(skipped.is_none(), "a materialized revision's files have distinct names");
        }
        Ok(Self {
            storage: Storage::Temporary(temporary),
            files: self.files.clone(),
            entries: self.entries.clone(),
            skipped: self.skipped.clone(),
            unwritable: self.unwritable.clone(),
            repository: self.repository.clone(),
            tree: self.tree.clone(),
            identity: self.identity.clone(),
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::{Revision, Storage};
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn a_copy_never_reads_through_a_directory_swapped_for_a_link() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("file.txt"), "outside").unwrap();
        let temporary = tempfile::tempdir().unwrap();
        fs::create_dir(temporary.path().join("a")).unwrap();
        fs::write(temporary.path().join("a").join("file.txt"), "inside").unwrap();
        fs::rename(temporary.path().join("a"), temporary.path().join("moved")).unwrap();
        symlink(outside.path(), temporary.path().join("a")).unwrap();
        let revision = Revision {
            storage: Storage::Temporary(temporary),
            files: vec!["a/file.txt".into()],
            entries: Default::default(),
            skipped: Vec::new(),
            unwritable: Default::default(),
            repository: serde_json::json!({}),
            tree: None,
            identity: std::sync::OnceLock::new(),
        };
        let error = revision.copy().err().expect("a copy through a link fails");
        assert!(error.to_string().contains("is a symlink or not a directory"), "{error}");
    }
}
