//! The files a revision is written to and read from: safe paths, modes and
//! entries that never follow a symlink out of the revision.

use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Component, Path},
};

use anyhow::{Context, Result, bail, ensure};

/// The metadata of `filename` under `root`, without following symlinks;
/// `None` when it (or a parent) doesn't exist. Fails when a parent is a symlink.
pub(super) fn working_entry(root: &Path, filename: &str) -> Result<Option<fs::Metadata>> {
    let mut parent = root.to_path_buf();
    let segments: Vec<_> = filename.split('/').collect();
    for segment in &segments[..segments.len() - 1] {
        parent.push(segment);
        let Some(metadata) = existing(&parent)? else {
            return Ok(None);
        };
        ensure!(
            metadata.is_dir() && !metadata.is_symlink(),
            "Working path traverses a symlink: {filename}"
        );
    }
    existing(&root.join(filename))
}

/// [`working_entry`], remembering which parent directories were checked
/// (`true`: a real directory; `false`: missing), for listing a whole tree.
pub(super) fn listed_entry(
    root: &Path,
    filename: &str,
    directories: &mut std::collections::HashMap<String, bool>,
) -> Result<Option<fs::Metadata>> {
    let mut end = 0;
    while let Some(offset) = filename[end..].find('/') {
        end += offset;
        let parent = &filename[..end];
        let present = match directories.get(parent) {
            Some(present) => *present,
            None => {
                let metadata = existing(&root.join(parent))?;
                if let Some(metadata) = &metadata {
                    ensure!(
                        metadata.is_dir() && !metadata.is_symlink(),
                        "Working path traverses a symlink: {filename}"
                    );
                }
                let present = metadata.is_some();
                directories.insert(parent.to_owned(), present);
                present
            }
        };
        if !present {
            return Ok(None);
        }
        end += 1;
    }
    existing(&root.join(filename))
}

/// The metadata of `path`, without following symlinks; `None` when it (or a
/// parent) doesn't exist.
fn existing(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound || error.kind() == std::io::ErrorKind::NotADirectory => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Refuses a path that is unsafe ([`unsafe_reason`]) or that this platform
/// can't write ([`unwritable_reason`]), naming it.
pub(super) fn safe_path(filename: &str) -> Result<()> {
    if let Some(reason) = unsafe_reason(filename) {
        bail!("Unsafe repository path {filename:?}: {reason}");
    }
    if let Some(reason) = unwritable_reason(filename) {
        bail!("Repository path {filename:?} can't be written on this platform: {reason}");
    }
    Ok(())
}

/// A path a revision lists: refused, naming it, when it is unsafe; `Some`
/// reason when this platform can't write it, so it is skipped and named
/// instead of failing the whole revision.
pub(super) fn listed_path(filename: &str) -> Result<Option<String>> {
    if let Some(reason) = unsafe_reason(filename) {
        bail!("Unsafe repository path {filename:?}: {reason}");
    }
    Ok(unwritable_reason(filename))
}

/// Why `filename` must never be written under a revision's directory on any
/// platform: it would land outside it or inside Git's own `.git`. Git itself
/// refuses to check out such paths, so one in a revision means a crafted tree.
pub fn unsafe_reason(filename: &str) -> Option<&'static str> {
    if filename.is_empty() {
        return Some("it is empty");
    }
    if filename.contains('\0') {
        return Some("it contains a NUL byte");
    }
    if filename.starts_with('/') {
        return Some("it is absolute");
    }
    if filename.split('/').any(|part| part.is_empty() || part == "." || part == "..") {
        return Some("it has an empty, . or .. segment");
    }
    // This platform's own reading: on Windows a drive (`C:`) or `\..\` leaves the directory too.
    let mut dot_git = false;
    for part in Path::new(filename).components() {
        let Component::Normal(value) = part else {
            return Some("it is absolute or leaves the revision's directory on this platform");
        };
        dot_git |= is_dot_git(&value.to_string_lossy());
    }
    dot_git.then_some("it is inside .git")
}

/// Whether a path segment names `.git` on this platform. Windows also drops
/// trailing dots and spaces and answers to the `GIT~1` short name, as Git's
/// own `core.protectNTFS` guards.
fn is_dot_git(segment: &str) -> bool {
    if cfg!(windows) {
        let trimmed = segment.trim_end_matches(['.', ' ']);
        trimmed.eq_ignore_ascii_case(".git") || trimmed.eq_ignore_ascii_case("git~1")
    } else {
        segment.eq_ignore_ascii_case(".git")
    }
}

/// Why this platform can't write a path that is otherwise safe, so it is
/// skipped: only Windows, which [`projections_extractor_sdk::windows_reason`]
/// explains, refuses names Git
/// allows. Paths that collide on a case-insensitive file system are skipped
/// when written instead.
pub fn unwritable_reason(filename: &str) -> Option<String> {
    if cfg!(windows) {
        projections_extractor_sdk::windows_reason(filename)
    } else {
        None
    }
}

#[cfg(unix)]
pub(super) fn mode(metadata: &fs::Metadata) -> &'static str {
    use std::os::unix::fs::PermissionsExt;
    if metadata.is_symlink() {
        "120000"
    } else if metadata.permissions().mode() & 0o111 != 0 {
        "100755"
    } else {
        "100644"
    }
}

#[cfg(not(unix))]
pub(super) fn mode(metadata: &fs::Metadata) -> &'static str {
    if metadata.is_symlink() { "120000" } else { "100644" }
}

/// Creating symlinks on Windows requires Developer Mode or administrator rights, so
/// Windows skips them like other special entries rather than depending on either.
pub(super) fn windows_symlink(mode: &str) -> bool {
    cfg!(windows) && mode == "120000"
}

/// Writes one entry of a revision under `root`; `Some` reason, writing
/// nothing, when another of its paths already holds the name on this file
/// system (one that ignores case or Unicode normalization), so it is skipped
/// like a name the platform can't write.
pub(super) fn write_entry(root: &Path, filename: &str, bytes: &[u8], mode: &str) -> Result<Option<String>> {
    safe_path(filename)?;
    let destination = root.join(filename);
    let parent = destination.parent().with_context(|| format!("Missing parent: {filename}"))?;
    let target = if mode == "120000" {
        let target = std::str::from_utf8(bytes).with_context(|| format!("Symlink target is not UTF-8: {filename}"))?;
        ensure!(
            !target.is_empty() && !target.contains(['\\', '\0']) && !Path::new(target).is_absolute(),
            "Unsafe symlink: {filename}"
        );
        let mut depth = filename.split('/').count() as isize - 1;
        for part in Path::new(target).components() {
            match part {
                Component::ParentDir => {
                    depth -= 1;
                    ensure!(depth >= 0, "Symlink escapes the revision: {filename}");
                }
                Component::Normal(_) => depth += 1,
                Component::CurDir => (),
                _ => bail!("Unsafe symlink target: {filename}"),
            }
        }
        if cfg!(not(unix)) {
            bail!("Symlinks are materialized only on Unix: {filename}");
        }
        Some(target)
    } else {
        None
    };
    let written = (|| -> std::io::Result<()> {
        fs::create_dir_all(parent)?;
        if let Some(target) = target {
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, &destination)?;
            #[cfg(not(unix))]
            let _ = target;
            return Ok(());
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(if mode == "100755" { 0o755 } else { 0o644 });
        }
        options.open(&destination)?.write_all(bytes)
    })();
    match written {
        Ok(()) => Ok(None),
        Err(error) if matches!(error.kind(), std::io::ErrorKind::AlreadyExists | std::io::ErrorKind::NotADirectory) => Ok(Some(
            "another path of the revision has the same name on this file system, which ignores case or Unicode normalization".into(),
        )),
        Err(error) => Err(error).with_context(|| format!("Cannot write {filename}")),
    }
}

pub fn read_regular(path: &Path, maximum: usize) -> Result<Vec<u8>> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    // Opens a symlink or junction itself, which then fails the regular-file check.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    ensure!(file.metadata()?.is_file(), "Input must be a regular bounded file");
    read_bounded(file, maximum)
}

/// The bytes of the regular file `filename` under `root`, at most `maximum`,
/// opened without following a symlink or junction at any component below
/// `root`: each directory is opened relative to the one before it
/// ([`projections_extractor_sdk::open_beneath`]), so a directory swapped for a
/// link after the path was checked can't redirect the read.
pub(super) fn read_regular_beneath(root: &Path, filename: &str, maximum: usize) -> Result<Vec<u8>> {
    read_bounded(projections_extractor_sdk::open_beneath(root, filename)?, maximum)
}

/// The bytes of `file`, a regular file, at most `maximum`.
pub(super) fn read_bounded(file: fs::File, maximum: usize) -> Result<Vec<u8>> {
    ensure!(file.metadata()?.len() <= maximum as u64, "Input must be a regular bounded file");
    let mut bytes = Vec::new();
    file.take(maximum as u64 + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= maximum, "Input exceeded byte limit during read");
    Ok(bytes)
}

#[cfg(test)]
mod tests;
