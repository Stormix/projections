//! Opening a file below a directory without following a link at any component. Each directory on the way is opened
//! relative to the handle of the one before it and held open while the next is opened inside it, so a directory
//! swapped for a symlink or a junction after a path was checked can't lead a read anywhere else: there is no window
//! between a check and the open it guards. The .NET SDK's `NoFollow.OpenBeneath` does the same, with the same errors.

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

use crate::paths::SEPARATORS;

/// The regular file `relative` (`/`-separated, and on Windows also `\`) below the directory `root`, opened to read,
/// reached without following a symlink or a junction at any component below `root`. `root` itself is opened as given,
/// following a link it may be. On Unix each directory is opened with `openat` relative to the one before it, refusing
/// a link (`O_NOFOLLOW | O_DIRECTORY`), and only to search it (`O_PATH` or `O_SEARCH`) when it may be searched but not
/// read, as a lookup by path allows; the file is opened without blocking, so a FIFO swapped in is refused rather than
/// waited on. On Windows each component is opened with `NtCreateFile` relative to the handle of the directory before
/// it, as itself rather than what a reparse point names (`FILE_OPEN_REPARSE_POINT`, `OBJ_DONT_REPARSE`), and each
/// directory is held to traverse, without delete sharing, until the file is open.
///
/// Fails, keeping the operating system's error kind (`NotFound` for a missing component), when a component can't be
/// opened, a directory on the way is a link or not a directory, or the file isn't a regular file; with
/// `InvalidInput` when `relative` is empty, rooted, or climbs with `..`.
pub fn open_beneath(root: &Path, relative: &str) -> io::Result<File> {
    let (names, path) = names(root, relative)?;
    let (name, directories) = names.split_last().expect("names are never empty");
    let parent = walk(root, directories, &path)?;
    platform::file(&parent, name, &path)
}

/// The target of the symlink `relative` below the directory `root`, read relative to the directory holding it, which
/// is reached as [`open_beneath`] reaches a file's: without following a link at any component below `root`. On Windows
/// a symbolic link's or junction's target reads as [`std::fs::read_link`] reads it.
pub fn read_link_beneath(root: &Path, relative: &str) -> io::Result<PathBuf> {
    link_beneath(root, relative).map(|link| link.target)
}

/// [`read_link_beneath`], with the identity of the link the target was read from, so a caller can tell it is the link
/// it inspected earlier. On Unix the link's metadata is read relative to the same held directory before and after its
/// target, and the read fails when they differ.
pub fn link_beneath(root: &Path, relative: &str) -> io::Result<Link> {
    let (names, path) = names(root, relative)?;
    let (name, directories) = names.split_last().expect("names are never empty");
    let parent = walk(root, directories, &path)?;
    platform::link(&parent, name, &path)
}

/// A link read below a root ([`link_beneath`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    /// The link's target, as the link holds it.
    pub target: PathBuf,
    /// On Unix, which link it is; elsewhere `None`.
    pub identity: Option<LinkIdentity>,
}

/// Which link a [`Link`] was read from: its device and inode, and its change time, which a rename or a replacement
/// changes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LinkIdentity {
    /// The device holding the link.
    pub device: u64,
    /// The link's inode on that device.
    pub inode: u64,
    /// When the link last changed, in seconds since the Unix epoch.
    pub changed: i64,
    /// The nanoseconds of [`LinkIdentity::changed`].
    pub changed_nanoseconds: i64,
}

#[cfg(unix)]
impl From<&std::fs::Metadata> for LinkIdentity {
    /// The identity of the link `metadata` describes, as [`std::fs::symlink_metadata`] read it.
    fn from(metadata: &std::fs::Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            changed: metadata.ctime(),
            changed_nanoseconds: metadata.ctime_nsec(),
        }
    }
}

/// The components of `relative`, without empty and `.` ones, and the path they name below `root`, for errors.
fn names<'a>(root: &Path, relative: &'a str) -> io::Result<(Vec<&'a str>, PathBuf)> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("Path must stay within the repository: {relative}"),
        )
    };
    if relative.contains('\0') || relative.starts_with(SEPARATORS) || (cfg!(windows) && relative.as_bytes().get(1) == Some(&b':')) {
        return Err(invalid());
    }
    let names: Vec<&str> = relative.split(SEPARATORS).filter(|name| !name.is_empty() && *name != ".").collect();
    if names.is_empty() || names.contains(&"..") {
        return Err(invalid());
    }
    let path = names.iter().fold(root.to_path_buf(), |path, name| path.join(name));
    Ok((names, path))
}

/// The directory `directories` names below `root`, each opened relative to the one before it, refusing a link.
fn walk(root: &Path, directories: &[&str], path: &Path) -> io::Result<File> {
    let mut directory = platform::root(root).map_err(|error| cannot_open(path, error))?;
    let mut cursor = root.to_path_buf();
    for name in directories {
        cursor.push(name);
        directory = platform::directory(&directory, name, path, &cursor)?;
        after_directory_checked(&cursor);
    }
    Ok(directory)
}

/// `error`, said as failing to open `path`, keeping its kind.
fn cannot_open(path: &Path, error: io::Error) -> io::Error {
    io::Error::new(error.kind(), format!("Cannot open {}: {error}", path.display()))
}

/// Opening `path` failed because `component`, a directory on the way, is a link or not a directory.
fn not_a_directory(path: &Path, component: &Path, kind: io::ErrorKind) -> io::Error {
    io::Error::new(
        kind,
        format!(
            "Cannot open {}: {} is a symlink or not a directory",
            path.display(),
            component.display()
        ),
    )
}

/// The file at `path` is a link, a directory, or anything else but a regular file.
fn not_regular(path: &Path) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, format!("Not a regular file: {}", path.display()))
}

/// A test's hook, called with a directory's path.
#[cfg(test)]
type Hook = Box<dyn Fn(&Path)>;

#[cfg(test)]
thread_local! {
    /// For tests: called with each directory's path once the walk has opened and checked it and while it holds it, so
    /// a test can change the directory before the walk goes on.
    pub(crate) static AFTER_DIRECTORY_CHECKED: std::cell::RefCell<Option<Hook>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn after_directory_checked(directory: &Path) {
    AFTER_DIRECTORY_CHECKED.with(|hook| {
        if let Some(hook) = hook.borrow().as_ref() {
            hook(directory);
        }
    });
}

#[cfg(not(test))]
fn after_directory_checked(_: &Path) {}

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as platform;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as platform;

#[cfg(not(any(unix, windows)))]
mod platform {
    use std::fs::File;
    use std::io;
    use std::path::{Path, PathBuf};

    fn unsupported() -> io::Error {
        io::Error::new(
            io::ErrorKind::Unsupported,
            "Opening a file without following links needs Unix or Windows",
        )
    }

    pub(super) fn root(_: &Path) -> io::Result<File> {
        Err(unsupported())
    }

    pub(super) fn directory(_: &File, _: &str, _: &Path, _: &Path) -> io::Result<File> {
        Err(unsupported())
    }

    pub(super) fn file(_: &File, _: &str, _: &Path) -> io::Result<File> {
        Err(unsupported())
    }

    pub(super) fn link(_: &File, _: &str, _: &Path) -> io::Result<super::Link> {
        Err(unsupported())
    }
}

#[cfg(test)]
mod tests;
