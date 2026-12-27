//! Writing a revision out to a temporary directory: a commit's exact blobs, or
//! a copy of the working tree, for fresh workspaces and container isolation.

use std::{collections::BTreeSet, fs, io::ErrorKind, path::Path};

use anyhow::{Context, Result, ensure};
use serde_json::json;

use super::{
    Listing, names, pathspec,
    read::batch_contents,
    skip_nested,
    too_large::{TooLarge, copied_paths, copy_limit, copy_limit_text, too_large},
};
use crate::runtime::{
    MAX_BYTES, MAX_FILES, Runner, WorkingTreeChanged,
    revision::{Revision, Storage, mode, read_bounded, windows_symlink},
};

const STATUS: [&str; 4] = ["status", "--porcelain=v1", "-z", "--untracked-files=all"];

impl Runner {
    /// Writes a whole revision out to a temporary directory: a commit's exact
    /// blobs, or a copy of the working tree. Only fresh workspaces and container
    /// isolation need one.
    fn materialize_reference(&self, reference: &str) -> Result<Revision> {
        self.materialize_paths(reference, None)
    }

    /// [`Runner::materialize_reference`], only the files under `paths`.
    pub(in crate::runtime) fn materialize_paths(&self, reference: &str, paths: Option<&[String]>) -> Result<Revision> {
        let repository = self.repository_root()?;
        let pathspec = pathspec(paths)?;
        let (working, commit) = self.revision_commit(&repository, reference)?;
        let temporary = tempfile::Builder::new().prefix("projections-native-").tempdir()?;
        let status = if working {
            self.git(&repository, &STATUS, None, 16 * 1024 * 1024)?
        } else {
            Vec::new()
        };
        let mut listing = Listing::default();
        if working {
            self.copy_working(&repository, &pathspec, temporary.path(), &mut listing)?;
            ensure!(
                status == self.git(&repository, &STATUS, None, 16 * 1024 * 1024)? && commit == self.resolve(&repository, "HEAD")?,
                WorkingTreeChanged("Working tree changed during capture".into())
            );
        } else {
            self.copy_commit(&repository, &commit, &pathspec, temporary.path(), &mut listing)?;
        }
        listing.skipped.sort();
        listing.files.sort();
        let tree = if working { None } else { Some(self.tree(&repository, &commit)?) };
        Ok(listing.revision(
            Storage::Temporary(temporary),
            json!({"kind":if working {"working-tree"} else {"commit"},
            "ref":if working {"working-tree"} else {&commit},"commit":commit,"dirty":!status.is_empty()}),
            tree,
        ))
    }

    /// Copies the working tree's files that aren't ignored to `target`.
    fn copy_working(&self, repository: &Path, pathspec: &[&str], target: &Path, listing: &mut Listing) -> Result<()> {
        let arguments = [
            "--literal-pathspecs",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ];
        let paths = self.git_paths(repository, &arguments, pathspec, 16 * 1024 * 1024, &[])?;
        let names: BTreeSet<_> = names(&paths)?.collect();
        too_large(names.len() <= MAX_FILES, || TooLarge::Files)?;
        let mut total: usize = 0;
        for filename in names {
            self.check_cancelled()?;
            if skip_nested(filename, &mut listing.skipped)? {
                continue;
            }
            if !listing.admits(filename)? {
                continue;
            }
            if parent_missing(repository, filename)? {
                continue;
            }
            let source = repository.join(filename);
            let before = match fs::symlink_metadata(&source) {
                Ok(value) => value,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            };
            if !before.is_file() && !before.is_symlink() {
                // A submodule's checkout, a FIFO or another special entry.
                listing.skipped.push(filename.to_owned());
                continue;
            }
            total = total
                .checked_add(usize::try_from(before.len())?)
                .context("Working-tree capture size overflow")?;
            too_large(total <= copy_limit(), || TooLarge::Bytes(copy_limit_text()))?;
            if windows_symlink(mode(&before)) {
                listing.skipped.push(filename.to_owned());
                continue;
            }
            let bytes = read_unchanged(repository, &before, filename)?;
            listing.write(target, filename, &bytes, mode(&before), None)?;
        }
        Ok(())
    }

    /// Writes a commit's blobs to `target`, read from Git in one batch.
    fn copy_commit(&self, repository: &Path, commit: &str, pathspec: &[&str], target: &Path, listing: &mut Listing) -> Result<()> {
        let listed = self.tree_entries(repository, commit, pathspec, 16 * 1024 * 1024, listing)?;
        too_large(listed.len() <= MAX_FILES, || TooLarge::Files)?;
        if listed.is_empty() {
            return Ok(());
        }
        let objects: Vec<&str> = listed.iter().map(|entry| entry.object.as_str()).collect();
        // In a partial clone, those the clone lacks are fetched in one batch rather than each as it's read.
        self.prefetch(&format!("{commit}^{{tree}}"), &objects.iter().copied().collect());
        let input = objects.join("\n") + "\n";
        let mut total: usize = 0;
        self.blob_sizes(repository, &input, &objects, |size| {
            total = total.checked_add(size).context("Revision size overflow")?;
            too_large(total <= copy_limit(), || TooLarge::Bytes(copy_limit_text()))?;
            Ok(())
        })?;
        let output = self.git(
            repository,
            &["cat-file", "--batch"],
            Some(input.as_bytes()),
            total + listed.len() * 128,
        )?;
        let (contents, end) = batch_contents(&output, &objects)?;
        for (entry, bytes) in listed.iter().zip(contents) {
            self.check_cancelled()?;
            if windows_symlink(&entry.mode) {
                listing.skipped.push(entry.filename.clone());
            } else {
                listing.write(target, &entry.filename, bytes, &entry.mode, Some(entry.object.clone()))?;
            }
        }
        ensure!(end == output.len(), "Trailing Git object bytes");
        Ok(())
    }

    /// [`Runner::materialize`], or, when the whole revision is too large to
    /// copy, only `paths` (a projection's scope and its own files), saying so.
    pub(in crate::runtime) fn materialize_within(
        &self,
        revision: &Revision,
        paths: Option<&[String]>,
    ) -> Result<(Revision, Option<String>)> {
        match self.materialize(revision) {
            Err(error) if error.chain().any(|cause| cause.is::<TooLarge>()) => {
                let Some(paths) = paths else {
                    return Err(error);
                };
                let reference = match revision.repository["kind"].as_str() {
                    Some("commit") => revision.repository["commit"].as_str().unwrap_or_default().to_owned(),
                    _ => "working-tree".to_owned(),
                };
                let copy = self.materialize_paths(&reference, Some(paths))?;
                let note = format!(
                    "The revision is too large to copy whole ({}), so only the projection's scope and its own files were copied: {}.",
                    error
                        .chain()
                        .find_map(|cause| cause.downcast_ref::<TooLarge>())
                        .map(TooLarge::limit)
                        .unwrap_or_default(),
                    copied_paths(paths)
                );
                Ok((copy, Some(note)))
            }
            other => other.map(|copy| (copy, None)),
        }
    }

    /// Writes a revision out to a temporary directory: a fresh workspace, and
    /// what container isolation mounts.
    pub(in crate::runtime) fn materialize(&self, revision: &Revision) -> Result<Revision> {
        match &revision.storage {
            Storage::Temporary(_) => revision.copy(),
            Storage::InPlace(_) => self.materialize_reference("working-tree"),
            Storage::Objects => self.materialize_reference(revision.repository["commit"].as_str().unwrap_or("")),
        }
    }
}

/// Whether a working file's parent directory is missing; a symlink on the way is an error.
fn parent_missing(repository: &Path, filename: &str) -> Result<bool> {
    let mut parent = repository.to_path_buf();
    for segment in filename.split('/').take(filename.split('/').count() - 1) {
        parent.push(segment);
        let metadata = match fs::symlink_metadata(&parent) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound || error.kind() == ErrorKind::NotADirectory => {
                return Ok(true);
            }
            Err(error) => return Err(error.into()),
        };
        ensure!(
            metadata.is_dir() && !metadata.is_symlink(),
            "Working path traverses a symlink: {filename}"
        );
    }
    Ok(false)
}

/// A working file's bytes (a symlink's target), checked unchanged since
/// `before`. Each is read without following a link at any component below
/// `repository`, so a directory swapped for one after the checks can't
/// redirect the read; a regular file opened must be the one `before` describes.
fn read_unchanged(repository: &Path, before: &fs::Metadata, filename: &str) -> Result<Vec<u8>> {
    let source = repository.join(filename);
    let bytes = if before.is_symlink() {
        let link = projections_extractor_sdk::link_beneath(repository, filename)?;
        // The link read must be the one `before` describes, read in the same held directory.
        #[cfg(unix)]
        ensure!(
            link.identity == Some(projections_extractor_sdk::LinkIdentity::from(before)),
            WorkingTreeChanged(format!("Working file replaced during capture: {filename}"))
        );
        link.target.to_str().context("Symlink target is not UTF8")?.as_bytes().to_vec()
    } else {
        let file = projections_extractor_sdk::open_beneath(repository, filename)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let opened = file.metadata()?;
            ensure!(
                opened.dev() == before.dev() && opened.ino() == before.ino(),
                WorkingTreeChanged(format!("Working file replaced during capture: {filename}"))
            );
        }
        read_bounded(file, MAX_BYTES)?
    };
    let after = fs::symlink_metadata(&source)?;
    ensure!(
        before.len() == after.len() && before.modified()? == after.modified()? && bytes.len() as u64 == before.len(),
        WorkingTreeChanged(format!("Working file changed during capture: {filename}"))
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            before.ino() == after.ino() && before.ctime() == after.ctime() && before.ctime_nsec() == after.ctime_nsec(),
            WorkingTreeChanged(format!("Working file replaced during capture: {filename}"))
        );
    }
    Ok(bytes)
}

#[cfg(all(test, unix))]
mod tests {
    use super::read_unchanged;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn a_working_file_whose_parent_is_swapped_for_a_symlink_after_its_checks_is_never_read() {
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir(outside.path().join("a")).unwrap();
        fs::write(outside.path().join("a").join("file.txt"), "inside").unwrap();
        symlink("target", outside.path().join("a").join("link")).unwrap();
        let repository = tempfile::tempdir().unwrap();
        fs::create_dir(repository.path().join("a")).unwrap();
        fs::write(repository.path().join("a").join("file.txt"), "inside").unwrap();
        symlink("target", repository.path().join("a").join("link")).unwrap();
        let file = fs::symlink_metadata(repository.path().join("a").join("file.txt")).unwrap();
        let link = fs::symlink_metadata(repository.path().join("a").join("link")).unwrap();
        assert_eq!(read_unchanged(repository.path(), &file, "a/file.txt").unwrap(), b"inside");
        assert_eq!(read_unchanged(repository.path(), &link, "a/link").unwrap(), b"target");
        // After the checks, `a` becomes a link to a directory holding the same names.
        fs::rename(repository.path().join("a"), repository.path().join("moved")).unwrap();
        symlink(outside.path().join("a"), repository.path().join("a")).unwrap();
        for (filename, before) in [("a/file.txt", &file), ("a/link", &link)] {
            let error = read_unchanged(repository.path(), before, filename).unwrap_err();
            assert!(error.to_string().contains("is a symlink or not a directory"), "{filename}: {error}");
        }
    }

    #[test]
    fn a_link_replaced_by_another_with_a_target_of_the_same_length_is_never_taken_for_it() {
        let repository = tempfile::tempdir().unwrap();
        fs::create_dir(repository.path().join("a")).unwrap();
        let path = repository.path().join("a").join("link");
        symlink("first", &path).unwrap();
        let before = fs::symlink_metadata(&path).unwrap();
        // Between the checks and the read, `a` is a real directory holding another link of the same length.
        fs::rename(repository.path().join("a"), repository.path().join("moved")).unwrap();
        fs::create_dir(repository.path().join("a")).unwrap();
        symlink("other", &path).unwrap();
        let error = read_unchanged(repository.path(), &before, "a/link").unwrap_err();
        assert!(error.to_string().contains("replaced during capture"), "{error}");
    }
}
