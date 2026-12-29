//! Where the checkout a directory is in begins, as Git finds it, before Git is asked: what the runner's first Git lookup
//! keeps out of.

use std::path::{Path, PathBuf};

/// The nearest directory at or above `path` whose `.git` Git would take for a checkout's, as Git finds the checkout.
/// When there is none, the highest one holding any `.git` at all, since excluding too much is safe and too little isn't;
/// `path` itself only when no directory above it holds a `.git`.
pub(in crate::runtime) fn enclosing_checkout(path: &Path) -> PathBuf {
    let start = projections_extractor_sdk::canonical(path).unwrap_or_else(|_| path.to_path_buf());
    if let Some(valid) = start.ancestors().find(|directory| git_directory(&directory.join(".git"))) {
        return valid.to_path_buf();
    }
    start
        .ancestors()
        .filter(|directory| std::fs::symlink_metadata(directory.join(".git")).is_ok())
        .last()
        .map_or_else(|| path.to_path_buf(), Path::to_path_buf)
}

/// Whether Git takes `dot_git` for a checkout's: a `.git` file (a worktree's, a submodule's), or a directory holding a
/// valid `HEAD` and, in it or in the directory its `commondir` names, `objects` and `refs`, as Git's own
/// `is_git_directory` asks, either reached through a link too, as Git follows one. Git passes over any other, an empty
/// one too, and looks further up.
fn git_directory(dot_git: &Path) -> bool {
    match std::fs::metadata(dot_git) {
        Ok(metadata) if metadata.is_dir() => {
            let common = common_directory(dot_git);
            valid_head(&dot_git.join("HEAD")) && common.join("objects").is_dir() && common.join("refs").is_dir()
        }
        Ok(metadata) => metadata.is_file(),
        Err(_) => false,
    }
}

/// The directory holding `dot_git`'s objects and refs: the one its `commondir` names, relative to it unless absolute, or
/// `dot_git` itself. Its bytes are the path, whatever they are: on Windows read as UTF-8, as Git reads them there.
fn common_directory(dot_git: &Path) -> PathBuf {
    match std::fs::read(dot_git.join("commondir")) {
        Ok(bytes) => dot_git.join(path_from_bytes(trim_end(&bytes))),
        Err(_) => dot_git.to_path_buf(),
    }
}

/// The path `bytes` name: as they are on Unix, and as UTF-8 elsewhere, lossy only where they aren't UTF-8.
fn path_from_bytes(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(std::ffi::OsStr::from_bytes(bytes))
    }
    #[cfg(not(unix))]
    {
        PathBuf::from(String::from_utf8_lossy(bytes).into_owned())
    }
}

/// `bytes` without the ASCII whitespace that ends them.
fn trim_end(bytes: &[u8]) -> &[u8] {
    let end = bytes
        .iter()
        .rposition(|byte| !byte.is_ascii_whitespace())
        .map_or(0, |last| last + 1);
    &bytes[..end]
}

/// Whether `head` is a `HEAD` Git takes, as its `validate_headref` asks: a link into `refs/`, `ref: refs/…`, or an object
/// ID (40 or 64 hexadecimal digits).
fn valid_head(head: &Path) -> bool {
    if let Ok(target) = std::fs::read_link(head) {
        return target.starts_with("refs");
    }
    // Read as bytes: a branch's name may be any, `caf\xe9` too, which Git takes.
    let Ok(bytes) = std::fs::read(head) else {
        return false;
    };
    let bytes = trim_end(&bytes);
    match bytes.strip_prefix(b"ref:") {
        Some(reference) => reference.trim_ascii_start().starts_with(b"refs/"),
        None => matches!(bytes.len(), 40 | 64) && bytes.iter().all(u8::is_ascii_hexdigit),
    }
}

#[cfg(test)]
#[path = "checkout_tests.rs"]
mod tests;
