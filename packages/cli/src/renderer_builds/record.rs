//! The inputs of a renderer's last successful build, saved in the per-user cache so a view that shows its projection
//! again, in this service or a later one, knows whether its bundle was built from the sources as they are.
//!
//! A run that starts writing a bundle first claims the package's record: the record becomes unfinished, owned by that
//! run. Only the run that still owns it publishes the digest of the sources it built from, and of the bundle as it
//! left it, once it succeeds, so a failed, interrupted or superseded run leaves it unfinished, and a bundle with an
//! unfinished record is never current. Nor is a bundle that differs from the one published: whatever wrote it since
//! (a build whose claim couldn't be saved, another service's older build), it isn't what those sources built.
//! Claims and publications for one package are serialized by a lock file, across services too.
//!
//! Two builds of one package can overlap (two projections, or two services, sharing it), and then neither bundle can
//! be trusted: either may have written last. The service locks a writer file for each build it runs, in which the
//! build's process names its group before it runs anything (on Unix), and a claim made while another of the package's
//! writers is live is overlapped, which never publishes; the next view builds alone. A writer is live while its file
//! is locked or, on Unix, while anything in its process group still runs, which can outlive npm and the service (on
//! Windows a Job Object ends the build's processes with either). Otherwise its file is stale and is removed. A
//! writer's lock ends when the service lets go of it, even while a child another thread forked still has the file
//! open ([`crate::file_lock`]).
//!
//! A record names the renderer package's absolute path and is written atomically; anything unreadable or in another
//! format is no record.

use std::{
    fs::{File, TryLockError},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::SystemTime,
};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[cfg(unix)]
use super::constants::PROCESS_ID_DIGITS;
use super::constants::{RECORD_NAME_LENGTH, RECORD_VERSION, WRITER_EXTENSION};
use crate::file_lock::Held;

/// A package's saved record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Record {
    /// Its last run that wrote the bundle built it from sources with this digest, leaving a bundle with that one.
    Built { sources: String, bundle: String },
    /// A run started writing its bundle and hasn't succeeded (yet).
    Unfinished,
}

/// Distinguishes this process's claims and staging files.
static SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// The name a package's record and writer files share.
pub(super) fn name(package: &Path) -> String {
    let digest = format!("{:x}", Sha256::digest(package.as_os_str().as_encoded_bytes()));
    digest[..RECORD_NAME_LENGTH].to_owned()
}

fn file(directory: &Path, package: &Path) -> PathBuf {
    directory.join(format!("{}.json", name(package)))
}

fn writer_file(directory: &Path, package: &Path, writer: &str) -> PathBuf {
    directory.join(format!("{}.{writer}.{WRITER_EXTENSION}", name(package)))
}

/// A build writing a package's bundle: its writer file, locked while this service runs it.
pub(super) struct Writer {
    lock: Option<Held>,
    path: PathBuf,
}

impl Writer {
    /// The locked file's descriptor, for the build's process to name its group in ([`name_group`]).
    #[cfg(unix)]
    pub(super) fn descriptor(&self) -> Option<std::os::fd::RawFd> {
        self.lock.as_ref().map(|lock| std::os::fd::AsRawFd::as_raw_fd(lock.file()))
    }
}

/// Names the calling process's group in the writer file open as `descriptor`: run by the build's process, which leads
/// its own group, before it runs anything (`pre_exec`), so a build that runs is always named, even if this service
/// dies as it starts. It only calls async-signal-safe functions and allocates nothing.
#[cfg(unix)]
pub(super) fn name_group(descriptor: std::os::fd::RawFd) -> std::io::Result<()> {
    let mut digits = [0u8; PROCESS_ID_DIGITS];
    let Ok(mut id) = u64::try_from(unsafe { libc::getpid() }) else {
        return Err(std::io::Error::from(ErrorKind::InvalidData));
    };
    let mut start = digits.len();
    loop {
        start -= 1;
        digits[start] = b'0' + (id % 10) as u8;
        id /= 10;
        if id == 0 {
            break;
        }
    }
    let length = digits.len() - start;
    let written = unsafe { libc::pwrite(descriptor, digits[start..].as_ptr().cast(), length, 0) };
    if usize::try_from(written).ok() != Some(length) {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

impl Drop for Writer {
    /// Lets go of the lock, and removes the file unless something in the build's process group still runs.
    fn drop(&mut self) {
        drop(self.lock.take());
        if !live(&self.path) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Whether a writer file's build may still be writing: its file is locked, or, on Unix, its process group has a
/// member. A file that can't be checked counts as live, so nothing is published from what its build may have written.
fn live(path: &Path) -> bool {
    match File::open(path).map(|file| Held::try_exclusive(file).map(drop)) {
        // Unlocked: its build lives on only in its process group, if the file names one (a build that never started
        // names none).
        Ok(Ok(())) => match std::fs::read_to_string(path) {
            Ok(group) => group.trim().parse::<u32>().is_ok_and(group_running),
            Err(error) => error.kind() != ErrorKind::NotFound,
        },
        Ok(Err(TryLockError::WouldBlock | TryLockError::Error(_))) => true,
        Err(error) => error.kind() != ErrorKind::NotFound,
    }
}

/// Whether anything in the process group `group` still runs (a zombie-only group, which macOS reports as `EPERM`,
/// counts until it's reaped).
#[cfg(unix)]
pub(super) fn group_running(group: u32) -> bool {
    let Ok(group) = i32::try_from(group) else {
        return false;
    };
    unsafe { libc::kill(-group, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) }
}

/// A Job Object ends the build's processes with its leader on Windows: an unlocked writer has none left.
#[cfg(not(unix))]
pub(super) fn group_running(_group: u32) -> bool {
    false
}

/// Marks `writer` (unique among the package's writers) as writing the package's bundle until it's dropped, under
/// the package's lock, so no claim sees its file before it is locked.
pub(super) fn writer(directory: &Path, package: &Path, writer: &str) -> std::io::Result<Writer> {
    locked(directory, package, |_| {
        let path = writer_file(directory, package, writer);
        let file = File::options().write(true).create(true).truncate(false).open(&path)?;
        // Its name is its own: if anything holds it, that's an error, never a wait under the package's lock. A file
        // left by a process that had this one's id is emptied once locked.
        let lock = Held::try_exclusive(file).map_err(std::io::Error::from)?;
        lock.file().set_len(0)?;
        Ok(Writer { lock: Some(lock), path })
    })
}

/// Whether a writer other than `own` is writing the package's bundle; removes the files of writers that died.
fn others_writing(directory: &Path, package: &Path, own: &str) -> bool {
    let (prefix, own) = (format!("{}.", name(package)), writer_file(directory, package, own));
    // Writers that can't be listed may be writing.
    let Ok(entries) = std::fs::read_dir(directory) else {
        return true;
    };
    let mut writing = false;
    for entry in entries {
        let Ok(entry) = entry else {
            writing = true;
            continue;
        };
        let path = entry.path();
        let theirs = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(&prefix) && name.ends_with(&format!(".{WRITER_EXTENSION}")));
        if !theirs || path == own {
            continue;
        }
        if live(&path) {
            writing = true;
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
    writing
}

fn load(path: &Path, package: &Path) -> Option<Value> {
    let record: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let current = record["version"] == RECORD_VERSION && record["package"] == package.to_string_lossy().as_ref();
    current.then_some(record)
}

fn store(path: &Path, record: &Value) -> std::io::Result<()> {
    let staging = path.with_extension(format!("{}-{}.tmp", std::process::id(), SEQUENCE.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&staging, record.to_string())?;
    std::fs::rename(&staging, path)
}

/// Runs `change` on the package's record file while holding its lock.
pub(super) fn locked<T>(directory: &Path, package: &Path, change: impl FnOnce(&Path) -> std::io::Result<T>) -> std::io::Result<T> {
    std::fs::create_dir_all(directory)?;
    let path = file(directory, package);
    let _lock = Held::exclusive(File::create(path.with_extension("lock"))?)?;
    change(&path)
}

/// The package's record, if it has one.
pub(super) fn read(directory: &Path, package: &Path) -> Option<Record> {
    let record = load(&file(directory, package), package)?;
    match (record["sources"].as_str(), record["bundle"].as_str()) {
        (Some(sources), Some(bundle)) => Some(Record::Built {
            sources: sources.to_owned(),
            bundle: bundle.to_owned(),
        }),
        _ => Some(Record::Unfinished),
    }
}

/// Marks the package's record unfinished, owned by a new run of `writer`: returns the run's claim, for [`publish`].
pub(super) fn claim(directory: &Path, package: &Path, writer: &str) -> std::io::Result<String> {
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let owner = format!("{}-{nanos}-{}", std::process::id(), SEQUENCE.fetch_add(1, Ordering::Relaxed));
    locked(directory, package, |path| {
        let overlapped = others_writing(directory, package, writer);
        store(
            path,
            &json!({"version": RECORD_VERSION, "package": package.to_string_lossy(), "owner": owner, "overlapped": overlapped}),
        )
    })?;
    Ok(owner)
}

/// Saves the digests of the sources a run built from and the bundle it left, if the run's claim still owns the record
/// (a later run's claim supersedes it) and no other writer was writing when it claimed. Says whether it saved.
pub(super) fn publish(directory: &Path, package: &Path, owner: &str, sources: &str, bundle: &str) -> std::io::Result<bool> {
    locked(directory, package, |path| {
        if load(path, package).is_none_or(|record| record["owner"] != owner || record["overlapped"] != false) {
            return Ok(false);
        }
        let record =
            json!({"version": RECORD_VERSION, "package": package.to_string_lossy(), "owner": owner, "sources": sources, "bundle": bundle});
        store(path, &record).map(|()| true)
    })
}
