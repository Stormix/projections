//! Per-extraction temporary directory owned by the runner. The extractor and
//! any tools it spawns receive it via `TMPDIR`, `TMP`, and `TEMP`. The runner
//! removes it when the extractor finishes or is killed (including on timeout or
//! cancellation). If the runner itself is killed, the next run removes its
//! leftover directories.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

/// Names start with this, then the runner's process ID.
const PREFIX: &str = "projections-extraction-";

/// The variables that name the temporary directory, on any platform.
const VARIABLES: [&str; 3] = ["TMPDIR", "TMP", "TEMP"];

/// Windows' per-user data folders, and the directory each gets inside the
/// extractor's temporary directory unless the definition grants the real one:
/// an empty stand-in, so tools that require them (NuGet fails a restore without
/// `APPDATA`) work without reading the user's configuration or credentials
/// (decision 0032, `.decisions/0032-extractors-get-the-machine.md`).
pub const WINDOWS_USER_FOLDERS: [(&str, &str); 2] = [("APPDATA", "appdata"), ("LOCALAPPDATA", "localappdata")];

pub(super) struct Temporary(PathBuf);

impl Temporary {
    /// Creates a new private directory in `parent` after cleaning up
    /// directories left by dead runners. Returns `None` if creation fails,
    /// letting the extractor run without one as before.
    pub(super) fn new(parent: &Path) -> Option<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        sweep(parent);
        let process = std::process::id();
        (0..100).find_map(|_| {
            let directory = parent.join(format!("{PREFIX}{process}-{}", NEXT.fetch_add(1, Ordering::SeqCst)));
            private(&directory).ok().map(|()| Self(directory))
        })
    }

    /// Creates a new directory in `parent` and points `environment`'s
    /// temporary directory variables at it.
    pub(super) fn within(parent: &Path, environment: &mut BTreeMap<String, String>) -> Option<Self> {
        let temporary = Self::new(parent)?;
        temporary.apply(environment);
        Some(temporary)
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }

    /// Points the extractor's temporary directory variables at this directory
    /// and, on Windows, its per-user data folders at directories inside it.
    fn apply(&self, environment: &mut BTreeMap<String, String>) {
        for name in VARIABLES {
            environment.insert(name.into(), self.0.to_string_lossy().into_owned());
        }
        if cfg!(windows) {
            self.stand_in_for_user_folders(environment);
        }
    }

    fn stand_in_for_user_folders(&self, environment: &mut BTreeMap<String, String>) {
        stand_in_for_user_folders(&self.0, environment);
    }
}

/// Points each of [`WINDOWS_USER_FOLDERS`] that `environment` doesn't have (in
/// any case, as Windows reads names) at an empty directory inside `directory`.
pub(crate) fn stand_in_for_user_folders(directory: &Path, environment: &mut BTreeMap<String, String>) {
    for (name, folder) in WINDOWS_USER_FOLDERS {
        if environment.keys().any(|granted| granted.eq_ignore_ascii_case(name)) {
            continue;
        }
        let folder = directory.join(folder);
        if fs::create_dir(&folder).is_ok() {
            environment.insert(name.into(), folder.to_string_lossy().into_owned());
        }
    }
}

/// Parent directory for an extractor's temporary directory: the one named in
/// `environment` (if granted by the definition), or the system temp directory.
pub(super) fn parent(environment: &BTreeMap<String, String>) -> PathBuf {
    VARIABLES
        .iter()
        .find_map(|name| environment.get(*name))
        .map_or_else(std::env::temp_dir, PathBuf::from)
}

/// Adds to an out-of-space failure that the disk is full and how much space is
/// free in `parent`, so a full disk isn't mistaken for a broken extractor. An
/// extractor's failure keeps it in its own message, which reports show.
pub(super) fn disk_advice(error: anyhow::Error, parent: &Path) -> anyhow::Error {
    let full = |said: &str| {
        let said = said.to_ascii_lowercase();
        ["no space left on device", "not enough space on the disk"]
            .iter()
            .any(|words| said.contains(words))
    };
    let advice = || {
        let free = crate::workspaces::free_space(parent).map_or_else(|| "an unknown amount".to_owned(), crate::workspaces::gib);
        format!(
            "The disk is full: {free} is free in {}, where the extractor's temporary files go. Free some space and run it again",
            parent.display()
        )
    };
    match error.downcast::<super::ProcessFailure>() {
        Ok(mut failure) => {
            if full(&format!("{} {}", failure.message, failure.stderr())) {
                failure.message.push_str(&format!(". {}", advice()));
            }
            failure.into()
        }
        Err(error) if full(&format!("{error:#}")) => error.context(advice()),
        Err(error) => error,
    }
}

impl Drop for Temporary {
    fn drop(&mut self) {
        remove(&self.0);
    }
}

#[cfg(unix)]
fn private(directory: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new().mode(0o700).create(directory)
}

#[cfg(not(unix))]
fn private(directory: &Path) -> std::io::Result<()> {
    fs::create_dir(directory)
}

/// Removes `directory`. If that fails, it gives its owner (this process's
/// user) access to every directory inside, which Go's read-only module cache
/// takes away, and tries again. Links are never followed.
pub(crate) fn remove(directory: &Path) {
    if fs::remove_dir_all(directory).is_ok() || fs::symlink_metadata(directory).is_err() {
        return;
    }
    accessible(directory);
    let _ = fs::remove_dir_all(directory);
}

#[cfg(unix)]
fn accessible(directory: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let Ok(metadata) = fs::symlink_metadata(directory) else { return };
    if !metadata.is_dir() {
        return;
    }
    let mode = metadata.permissions().mode();
    let _ = fs::set_permissions(directory, fs::Permissions::from_mode(mode | 0o700));
    for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
        accessible(&entry.path());
    }
}

/// Elsewhere a read-only attribute on files is what stops removal.
#[cfg(not(unix))]
fn accessible(path: &Path) {
    let Ok(metadata) = fs::symlink_metadata(path) else { return };
    if metadata.file_type().is_symlink() {
        return;
    }
    let mut permissions = metadata.permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    let _ = fs::set_permissions(path, permissions);
    if metadata.is_dir() {
        for entry in fs::read_dir(path).into_iter().flatten().flatten() {
            accessible(&entry.path());
        }
    }
}

/// Removes directories in `parent` left by runner processes that have exited.
fn sweep(parent: &Path) {
    let own = std::process::id();
    for entry in fs::read_dir(parent).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let Some(process) = name
            .to_str()
            .and_then(|name| name.strip_prefix(PREFIX))
            .and_then(|rest| rest.split_once('-'))
            .and_then(|(process, _)| process.parse::<u32>().ok())
        else {
            continue;
        };
        if process != own && mine(&entry.path()) && !running(process, &entry.path()) {
            remove(&entry.path());
        }
    }
}

/// Whether `path` is a directory, not a link, that this process's user owns:
/// another user's entry in a shared temporary directory is never touched.
#[cfg(unix)]
fn mine(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir() && metadata.uid() == unsafe { libc::geteuid() })
}

#[cfg(not(unix))]
fn mine(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir())
}

/// Whether the runner with process ID `process` may still be using `directory`.
#[cfg(unix)]
fn running(process: u32, _directory: &Path) -> bool {
    let Ok(process) = i32::try_from(process) else { return false };
    // Signal 0 only checks: EPERM means it runs as another user.
    unsafe { libc::kill(process, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) }
}

/// Without a cheap liveness check, treat a directory untouched for a day as abandoned.
#[cfg(not(unix))]
fn running(_process: u32, directory: &Path) -> bool {
    fs::metadata(directory)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_none_or(|age| age < std::time::Duration::from_secs(24 * 60 * 60))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_directory_is_private_named_in_the_environment_and_removed() {
        let parent = tempfile::tempdir().unwrap();
        let temporary = Temporary::new(parent.path()).unwrap();
        let directory = temporary.0.clone();
        assert!(directory.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&directory).unwrap().permissions().mode() & 0o777, 0o700);
        }
        let mut environment = BTreeMap::new();
        temporary.apply(&mut environment);
        assert_eq!(environment["TMPDIR"], directory.to_string_lossy());
        assert_eq!(environment["TEMP"], environment["TMP"]);
        // What a killed tool leaves, read-only parts included.
        let left = directory.join("go-build123/b001");
        fs::create_dir_all(&left).unwrap();
        fs::write(left.join("a.out"), "binary").unwrap();
        let mut permissions = fs::metadata(&left).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&left, permissions).unwrap();
        drop(temporary);
        assert!(!directory.exists());
    }

    #[test]
    fn windows_user_folders_are_empty_stand_ins_unless_granted() {
        let parent = tempfile::tempdir().unwrap();
        let temporary = Temporary::new(parent.path()).unwrap();
        let mut environment = BTreeMap::new();
        temporary.stand_in_for_user_folders(&mut environment);
        for (name, directory) in WINDOWS_USER_FOLDERS {
            let folder = temporary.0.join(directory);
            assert_eq!(environment[name], folder.to_string_lossy(), "{name}");
            assert_eq!(fs::read_dir(&folder).unwrap().count(), 0, "{name} is empty");
        }
        // A granted folder, in any case Windows treats as its own, is the user's.
        let mut granted = BTreeMap::from([("AppData".to_owned(), "C:\\Users\\me\\AppData\\Roaming".to_owned())]);
        let other = Temporary::new(parent.path()).unwrap();
        other.stand_in_for_user_folders(&mut granted);
        assert_eq!(granted.keys().collect::<Vec<_>>(), ["AppData", "LOCALAPPDATA"]);
    }

    #[cfg(unix)]
    #[test]
    fn directories_of_runners_no_longer_running_are_removed() {
        let parent = tempfile::tempdir().unwrap();
        // A process that has exited, so its ID names no running process (for now).
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let gone = child.id();
        child.wait().unwrap();
        let abandoned = parent.path().join(format!("{PREFIX}{gone}-0"));
        let live = parent.path().join(format!("{PREFIX}1-0"));
        let unrelated = parent.path().join("go-build42");
        for directory in [&abandoned, &live, &unrelated] {
            fs::create_dir(directory).unwrap();
        }
        // A link with the name is never followed.
        let elsewhere = tempfile::tempdir().unwrap();
        fs::write(elsewhere.path().join("kept"), "").unwrap();
        let link = parent.path().join(format!("{PREFIX}{gone}-1"));
        std::os::unix::fs::symlink(elsewhere.path(), &link).unwrap();
        let temporary = Temporary::new(parent.path()).unwrap();
        assert!(!abandoned.exists());
        assert!(live.exists(), "process 1 is always running");
        assert!(unrelated.exists());
        assert!(temporary.0.exists());
        assert!(elsewhere.path().join("kept").exists());
    }
}
