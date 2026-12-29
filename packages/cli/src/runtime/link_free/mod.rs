//! A copy of the files an extractor may read with no link in it, for an extractor whose runtime can't read without
//! following links on this operating system (the Java SDK on Java 17 to 21, on Windows and macOS), as its definition's
//! `extractor.linkFree` declares: `repository.linkFree` in its request
//! ([0072](../../../../../.decisions/0072-runner-gives-a-link-free-copy.md)).
//!
//! Each file is opened with the SDK's [`open_beneath`], which holds each directory on the way open and opens the next
//! name relative to it, never following a link, so nothing swapped in while the copy is made can lead it out of the
//! revision; only regular files are copied.

use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use projections_extractor_sdk::open_beneath;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::{
    MAX_FILES,
    capture::{copy_limit, copy_limit_text},
    constants::NOTED_PATHS,
    placement::Placement,
    scope::within,
};

/// Whether `definition` declares a link-free copy for this operating system: a command extractor in its
/// `extractor.linkFree`, a built-in in the catalog ([`projections_extractor_catalog::link_free`]).
pub(super) fn declared(definition: &Value) -> bool {
    declared_on(definition, std::env::consts::OS, projections_extractor_catalog::link_free)
}

/// Whether `definition` declares a link-free copy for the operating system `os`, a built-in's systems, given its inputs,
/// as `builtin` says.
fn declared_on(definition: &Value, os: &str, builtin: fn(&str, &Value) -> &'static [&'static str]) -> bool {
    match &definition["extractor"] {
        Value::String(id) => builtin(id, &definition["inputs"]).contains(&os),
        extractor => extractor["linkFree"]
            .as_array()
            .is_some_and(|systems| systems.iter().any(|system| system == os)),
    }
}

/// The copy's own directory, inside its private one: open to read, so a container engine whose user namespace maps the
/// extractor's user away from the owner (rootless Podman's) can read it, which only the owner can reach.
#[cfg(unix)]
const COPY_MODE: u32 = 0o755;

/// A link-free copy, removed when dropped: `root`, inside a directory only its owner can enter.
pub(super) struct LinkFree {
    directory: TempDir,
    root: PathBuf,
    /// The paths left out because they, or a directory on the way to them, were a link or a special file.
    omitted: Vec<String>,
}

impl LinkFree {
    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    /// What the extraction's limitations say about the copy: the links and special files it left out, which the
    /// extractor couldn't read. Nothing when it left none out, since it then holds every file the extractor may read.
    pub(super) fn limitation(&self) -> Option<String> {
        if self.omitted.is_empty() {
            return None;
        }
        Some(format!(
            "The extractor read the revision's files from a copy with no links in it, which left out these links or special files: {}.",
            named(&self.omitted)
        ))
    }
}

/// The first [`NOTED_PATHS`] of `paths`, then how many more.
fn named(paths: &[String]) -> String {
    let named = paths.iter().take(NOTED_PATHS).map(String::as_str).collect::<Vec<_>>().join(", ");
    match paths.len().saturating_sub(NOTED_PATHS) {
        0 => named,
        more => format!("{named} and {more} more"),
    }
}

impl Placement {
    /// When `definition` declares a link-free copy for this operating system and the revision is on disk, makes it,
    /// holds it until the run is recorded and says so among the limitations: the request's `repository.linkFree`.
    pub(super) fn link_free(&mut self, definition: &Value, cancelled: &dyn Fn() -> Result<()>) -> Result<Option<Value>> {
        let (Some(root), Some(files)) = (&self.root, &self.files) else {
            return Ok(None);
        };
        if !declared(definition) {
            return Ok(None);
        }
        let listed: Vec<String> = serde_json::from_slice(&fs::read(files.path())?).context("The revision's file list")?;
        let mut paths: Vec<String> = match &self.scope {
            Some(scope) => listed.into_iter().filter(|path| within(scope, path)).collect(),
            None => listed,
        };
        paths.extend(
            self.build_outputs
                .iter()
                .filter_map(|output| output["path"].as_str())
                .map(str::to_owned),
        );
        let copy = copy(root, paths, definition["extractor"].is_string(), cancelled)?;
        let request = json!({"root": copy.root()});
        self.limitations.extend(copy.limitation());
        self._scratch.push(copy.directory);
        Ok(Some(request))
    }
}

/// Why a copy can't be made, and what to do instead: for a `builtin`, which reads from a copy wherever the catalog says,
/// only narrowing its scope.
fn too_large(what: &str, builtin: bool) -> String {
    if builtin {
        format!(
            "A copy with no links in it, which this built-in reads the revision's files from on this operating system, holds at most {what}: narrow it with execution.scope"
        )
    } else {
        format!(
            "A copy with no links in it (extractor.linkFree) holds at most {what}: narrow it with execution.scope, or run the extractor where it reads without following links itself (the Java SDK on Java 22 or newer)"
        )
    }
}

/// Copies `paths` (repository-relative, `/`-separated) from under `root` into a new private directory, at the same
/// relative paths: only regular files, each opened without following a link at any component ([`open_beneath`]). One
/// that is missing is left out silently, as the extractor would find it missing under `root`; one that is a link or a
/// special file, or is below a link, is left out and named. One whose name an earlier path already holds, on a file
/// system that ignores case or Unicode normalization, fails the copy: left out, a read of it would find the other file.
/// So does any other failure to open or copy one. At most [`MAX_FILES`] paths, and the copy limit's bytes, past which it
/// says how to narrow it, for a `builtin` or a command extractor.
pub(super) fn copy(root: &Path, mut paths: Vec<String>, builtin: bool, cancelled: &dyn Fn() -> Result<()>) -> Result<LinkFree> {
    paths.sort_unstable();
    paths.dedup();
    ensure!(
        paths.len() <= MAX_FILES,
        "{}, and this revision lists {}",
        too_large(&format!("{MAX_FILES} files"), builtin),
        paths.len()
    );
    let (directory, copied) = private_directory()?;
    let (mut omitted, mut missing) = (Vec::new(), Vec::new());
    let mut bytes: u64 = 0;
    for path in &paths {
        cancelled()?;
        let file = match open_beneath(root, path) {
            Ok(file) => file,
            Err(error) => match refused(root, path) {
                Refusal::Missing => {
                    missing.push(path);
                    continue;
                }
                Refusal::LinkOrSpecial => {
                    omitted.push(path.clone());
                    continue;
                }
                Refusal::Neither => return Err(error).with_context(|| format!("Cannot copy {path} without following links")),
            },
        };
        let size = file.metadata()?.len();
        bytes = bytes.saturating_add(size);
        ensure!(bytes <= copy_limit() as u64, too_large(&copy_limit_text(), builtin));
        ensure!(
            write(file, size, &copied_at(&copied, path)).with_context(|| format!("Cannot copy {path}"))?,
            same_name(path, &copied)
        );
    }
    left_out_reads_absent(&copied, omitted.iter().chain(missing))?;
    Ok(LinkFree {
        directory,
        root: copied,
        omitted,
    })
}

/// Fails unless each path `left_out` of the copy at `copied` reads as absent there: where its file system ignores case or
/// Unicode normalization, one could name a file copied for another path, which a read of it would then find.
fn left_out_reads_absent<'a>(copied: &Path, left_out: impl Iterator<Item = &'a String>) -> Result<()> {
    for path in left_out {
        ensure!(fs::symlink_metadata(copied_at(copied, path)).is_err(), same_name(path, copied));
    }
    Ok(())
}

/// A new directory only its owner can enter, made so at once (`0700`), and inside it the one the copy is written to.
fn private_directory() -> Result<(TempDir, PathBuf)> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("projections-link-free-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let directory = builder.tempdir()?;
    let copied = directory.path().join("copy");
    fs::create_dir(&copied)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&copied, fs::Permissions::from_mode(COPY_MODE))?;
    }
    Ok((directory, copied))
}

/// Where `path` (`/`-separated) is in the copy at `copied`.
fn copied_at(copied: &Path, path: &str) -> PathBuf {
    path.split('/')
        .fold(copied.to_path_buf(), |destination, segment| destination.join(segment))
}

/// Why the copy at `copied` can't hold `path`: another of the revision's paths has its name there.
fn same_name(path: &str, copied: &Path) -> String {
    format!(
        "A copy with no links in it (extractor.linkFree) can't hold {path}: another of the revision's paths has the same name in {}, whose file system ignores case or Unicode normalization, so a read of either could find the other's file. Point TMPDIR at a directory on a case-sensitive file system",
        copied.display()
    )
}

/// Why opening a path failed, as far as the copy is concerned.
enum Refusal {
    /// It, or a directory on the way to it, isn't there.
    Missing,
    /// It, or a directory on the way to it, is a link (a symlink, a junction or another reparse point), or it isn't a
    /// regular file.
    LinkOrSpecial,
    /// Neither: a failure the copy reports rather than hides.
    Neither,
}

/// Why opening `relative` under `root` without following a link failed, looked up again component by component without
/// following any: only to tell a link or special file, which the copy leaves out, from another failure, which it
/// reports. Nothing is read, so something swapped in meanwhile can only turn one into the other.
fn refused(root: &Path, relative: &str) -> Refusal {
    let segments: Vec<&str> = relative.split('/').collect();
    let mut cursor = root.to_path_buf();
    for (index, segment) in segments.iter().enumerate() {
        cursor.push(segment);
        let metadata = match fs::symlink_metadata(&cursor) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Refusal::Missing,
            Err(_) => return Refusal::Neither,
        };
        let last = index + 1 == segments.len();
        if link(&metadata) || (!last && !metadata.is_dir()) || (last && !metadata.is_file()) {
            return Refusal::LinkOrSpecial;
        }
    }
    Refusal::Neither
}

/// Whether `metadata`, read without following it, is a symlink or, on Windows, any reparse point (a junction).
fn link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

/// Writes `file`'s bytes, `size` of them when it was opened, to `destination`, never over something there: on macOS a
/// clone of it, which shares its blocks until either is written, where the file system can make one. Whether it wrote
/// it: not when an earlier path already holds its name, on a file system that ignores case or Unicode normalization.
fn write(file: File, size: u64, destination: &Path) -> Result<bool> {
    if let Some(parent) = destination.parent() {
        match fs::create_dir_all(parent) {
            Ok(()) => {}
            Err(error) if collision(&error) => return Ok(false),
            Err(error) => return Err(error.into()),
        }
    }
    if clone(&file, destination) {
        // The clone holds the file as it is now, which may have grown since its size was counted.
        ensure!(fs::metadata(destination)?.len() <= size, "It changed while it was copied");
        return Ok(true);
    }
    let mut written = match fs::OpenOptions::new().write(true).create_new(true).open(destination) {
        Ok(written) => written,
        Err(error) if collision(&error) => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    // One byte past the size tells a file that grew while it was read.
    let copied = io::copy(&mut file.take(size.saturating_add(1)), &mut written)?;
    ensure!(copied <= size, "It changed while it was copied");
    Ok(true)
}

/// Whether `error` says a name is already taken, by a file or a directory another path's name ends at.
fn collision(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::AlreadyExists | io::ErrorKind::NotADirectory)
}

/// Clones the opened `file` to `destination` where APFS can: whether it did.
#[cfg(target_vendor = "apple")]
fn clone(file: &File, destination: &Path) -> bool {
    use std::os::fd::AsRawFd;
    let Ok(destination) = std::ffi::CString::new(destination.as_os_str().as_encoded_bytes()) else {
        return false;
    };
    // SAFETY: the descriptor is open and `destination` is NUL-terminated; both outlive the call.
    unsafe { libc::fclonefileat(file.as_raw_fd(), libc::AT_FDCWD, destination.as_ptr(), 0) == 0 }
}

/// Elsewhere the copy is written.
#[cfg(not(target_vendor = "apple"))]
fn clone(_: &File, _: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests;
