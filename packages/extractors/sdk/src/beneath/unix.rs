//! [`super::open_beneath`] on Unix: `openat` relative to each held directory.

use std::ffi::{CString, OsString};
use std::fs::{File, OpenOptions};
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use super::{Link, LinkIdentity, cannot_open, not_a_directory, not_regular};

/// A directory held open to open the next component in: never through a link.
const DIRECTORY: libc::c_int = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

/// The file at the end: never through a link, and without blocking, so a FIFO swapped in is refused rather than
/// waited on.
const FILE: libc::c_int = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;

/// The bytes a symlink's target is first read into; a longer one is read again into twice the room.
const LINK_BYTES: usize = 256;

/// The flag that opens a directory only to look names up in it (`O_PATH` on Linux, `O_SEARCH` on macOS and
/// FreeBSD), for a directory its owner may search but not read (mode `0111`), as a lookup by path may.
#[cfg(any(target_os = "linux", target_os = "android"))]
const SEARCH: Option<libc::c_int> = Some(libc::O_PATH);
#[cfg(any(target_vendor = "apple", target_os = "freebsd"))]
const SEARCH: Option<libc::c_int> = Some(libc::O_SEARCH);
#[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple", target_os = "freebsd")))]
const SEARCH: Option<libc::c_int> = None;

/// `open`, and when it's refused permission to read a directory, the same open only to search it ([`SEARCH`]).
fn searchable(open: impl Fn(libc::c_int) -> io::Result<File>) -> io::Result<File> {
    match (open(0), SEARCH) {
        (Err(error), Some(search)) if error.raw_os_error() == Some(libc::EACCES) => open(search),
        (opened, _) => opened,
    }
}

pub(super) fn root(root: &Path) -> io::Result<File> {
    searchable(|search| OpenOptions::new().read(true).custom_flags(libc::O_DIRECTORY | search).open(root))
}

fn at(parent: &File, name: &str, flags: libc::c_int) -> io::Result<File> {
    let name = CString::new(name).map_err(io::Error::other)?;
    // SAFETY: `name` is NUL-terminated and outlives the call, and `parent` is open.
    let descriptor = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
    if descriptor < 0 {
        Err(io::Error::last_os_error())
    } else {
        // SAFETY: the descriptor was just opened and nothing else owns it.
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }
}

/// Whether `error` is what `openat` answers when `O_NOFOLLOW` met a link (`ELOOP`, or `EMLINK` on FreeBSD) or
/// `O_DIRECTORY` met something else (`ENOTDIR`).
fn link_or_not_directory(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(libc::ELOOP | libc::EMLINK | libc::ENOTDIR))
}

pub(super) fn directory(parent: &File, name: &str, path: &Path, component: &Path) -> io::Result<File> {
    let directory = searchable(|search| at(parent, name, DIRECTORY | search)).map_err(|error| {
        if link_or_not_directory(&error) {
            not_a_directory(path, component, error.kind())
        } else {
            cannot_open(path, error)
        }
    })?;
    // `O_DIRECTORY` refuses anything else; checked again on the handle, whichever flags opened it.
    if directory.metadata()?.is_dir() {
        Ok(directory)
    } else {
        Err(not_a_directory(path, component, io::ErrorKind::InvalidInput))
    }
}

pub(super) fn file(parent: &File, name: &str, path: &Path) -> io::Result<File> {
    let file = at(parent, name, FILE).map_err(|error| cannot_open(path, error))?;
    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        Err(not_regular(path))
    }
}

/// The identity of `name` in `parent`, not following it.
fn identity(parent: &File, name: &CString, path: &Path) -> io::Result<LinkIdentity> {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: `name` is NUL-terminated, `stat` has room for the result, and `parent` is open.
    if unsafe { libc::fstatat(parent.as_raw_fd(), name.as_ptr(), stat.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) } < 0 {
        let error = io::Error::last_os_error();
        return Err(io::Error::new(
            error.kind(),
            format!("Cannot read the link {}: {error}", path.display()),
        ));
    }
    // SAFETY: `fstatat` succeeded, so it filled `stat`.
    let stat = unsafe { stat.assume_init() };
    // As the standard library's `MetadataExt` widens them, so they compare with its values.
    #[allow(clippy::cast_sign_loss, clippy::unnecessary_cast, clippy::useless_conversion)]
    Ok(LinkIdentity {
        device: stat.st_dev as u64,
        inode: stat.st_ino as u64,
        changed: stat.st_ctime as i64,
        changed_nanoseconds: stat.st_ctime_nsec as i64,
    })
}

fn target(parent: &File, name: &CString, path: &Path) -> io::Result<PathBuf> {
    let mut room = LINK_BYTES;
    loop {
        let mut buffer = vec![0u8; room];
        // SAFETY: `name` is NUL-terminated, `buffer` holds `room` bytes, and `parent` is open.
        let read = unsafe { libc::readlinkat(parent.as_raw_fd(), name.as_ptr(), buffer.as_mut_ptr().cast(), room) };
        if read < 0 {
            let error = io::Error::last_os_error();
            return Err(io::Error::new(
                error.kind(),
                format!("Cannot read the link {}: {error}", path.display()),
            ));
        }
        let read = read.unsigned_abs();
        if read < room {
            buffer.truncate(read);
            return Ok(PathBuf::from(OsString::from_vec(buffer)));
        }
        room *= 2;
    }
}

pub(super) fn link(parent: &File, name: &str, path: &Path) -> io::Result<Link> {
    let name = CString::new(name).map_err(io::Error::other)?;
    let before = identity(parent, &name, path)?;
    let target = target(parent, &name, path)?;
    if identity(parent, &name, path)? == before {
        Ok(Link {
            target,
            identity: Some(before),
        })
    } else {
        Err(io::Error::other(format!("The link {} changed while it was read", path.display())))
    }
}
