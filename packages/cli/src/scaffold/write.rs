//! Writing a scaffold's files: each made new, through real directories only.

use anyhow::{Context, Result, ensure};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

/// Creates `relative` under `root` (and its parents), refusing symlinked
/// directories and existing files.
pub(crate) fn create(root: &Path, relative: &str, contents: impl AsRef<[u8]>) -> Result<()> {
    let mut path = root.to_path_buf();
    let parts: Vec<_> = relative.split('/').collect();
    for part in &parts[..parts.len() - 1] {
        path.push(part);
        match fs::create_dir(&path) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error).with_context(|| format!("Cannot create {relative}")),
        }
        let metadata = fs::symlink_metadata(&path)?;
        ensure!(
            metadata.is_dir() && !metadata.is_symlink(),
            "{} must be a directory, not a symlink",
            path.display()
        );
    }
    path.push(parts[parts.len() - 1]);
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .with_context(|| format!("Cannot create {relative}"))?
        .write_all(contents.as_ref())?;
    Ok(())
}

/// Fails unless every folder of `relative` that exists is a real directory, which [`create`] goes into: a symlink or a
/// file there would stop it partway, after earlier files were written.
pub(super) fn creatable(root: &Path, relative: &str) -> Result<()> {
    let mut path = root.to_path_buf();
    let parts: Vec<_> = relative.split('/').collect();
    for part in &parts[..parts.len() - 1] {
        path.push(part);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            return Ok(());
        };
        ensure!(
            metadata.is_dir() && !metadata.is_symlink(),
            "{} must be a directory, not a symlink or a file, so nothing was written",
            path.display()
        );
    }
    Ok(())
}
