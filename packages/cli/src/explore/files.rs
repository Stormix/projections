//! Reading the repository's files during discovery, which runs on projects nobody has vetted: a read never opens
//! anything but a regular file (a FIFO or device would block), never follows a symbolic link, and holds a bounded
//! number of bytes. Each file is opened from the checkout's root, each directory relative to the one before it, and
//! each check is made on the opened handle, not on a path looked up again, so a file or directory swapped for a link or
//! a FIFO after it was matched is still refused.

use std::io::Read;
use std::path::{Path, PathBuf};

/// Bytes of a file read at most where its start is enough: a YAML document's top-level keys, or a source's
/// declarations. Every discovery that reads a file's start shares it (Tetragon policies, Go, C# and Elixir sources,
/// Spring settings, Bicep templates), so changing it changes what each of them sees.
const MAX_START: u64 = 256 * 1024;

/// The start of the regular `file` (relative to `project`), at most [`MAX_START`] bytes, never following a link on
/// the way to it: a FIFO or device in the checkout would block discovery.
pub(super) fn read(project: &Path, file: &str) -> Option<String> {
    start(project, file, MAX_START)
}

/// The start of the regular `file` (relative to `project`) inside the checkout, at most `max` bytes, or nothing when
/// it or any directory on the way to it is a link, or it is anything but a regular file: for text matched line by
/// line, where a prefix is enough.
pub(super) fn start(project: &Path, file: &str, max: u64) -> Option<String> {
    let mut bytes = Vec::new();
    open(project, file)?.take(max).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The whole of the regular `file` (relative to `project`) inside the checkout, or nothing when it or any directory
/// on the way to it is a link, it is anything but a regular file, its path climbs out of the checkout, or it holds
/// more than `max` bytes: for a document parsed whole, such as JSON, whose start alone wouldn't parse.
pub(super) fn whole(project: &Path, file: &str, max: u64) -> Option<String> {
    String::from_utf8(bytes(project, file, max)?).ok()
}

/// The bytes of the regular `file` (relative to `project`) inside the checkout, on the terms of [`whole`]: nothing
/// when it or a directory on the way is a link, it isn't a regular file, or it holds more than `max` bytes.
pub(super) fn bytes(project: &Path, file: &str, max: u64) -> Option<Vec<u8>> {
    let file = open(project, file)?;
    if file.metadata().ok()?.len() > max {
        return None;
    }
    let mut bytes = Vec::new();
    // One byte past the limit tells a file that grew since its metadata was read.
    file.take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}

/// The regular `file` (relative to `project`), opened from the checkout's root without following a link at any
/// component on the way ([`projections_extractor_sdk::open_beneath`]); nothing when it's missing, a link, anything but
/// a regular file, or its path is empty, rooted or climbs to a parent.
fn open(project: &Path, file: &str) -> Option<std::fs::File> {
    let (root, relative) = from_root(project, file, crate::project::prefix())?;
    projections_extractor_sdk::open_beneath(&root, &relative).ok()
}

/// `project` and `file` (relative to it) as the checkout's root and `file`'s path from it, or nothing when `file` is
/// empty, rooted or climbs to a parent. A project below the root (the repository's project prefix, `/`-separated) is
/// walked from the root, so no directory between the root and the project can be a link either; any other directory
/// is the root itself.
fn from_root(project: &Path, file: &str, prefix: &str) -> Option<(PathBuf, String)> {
    // Checked before the prefix joins it, which would turn a rooted `/file` into one inside the project.
    if projections_extractor_sdk::relative_path(file).ok()?.as_os_str().is_empty() {
        return None;
    }
    let depth = prefix.split('/').filter(|part| !part.is_empty()).count();
    match project.ancestors().nth(depth) {
        Some(root) if depth > 0 && project.ends_with(prefix) => Some((root.to_path_buf(), format!("{prefix}/{file}"))),
        _ => Some((project.to_path_buf(), file.to_owned())),
    }
}

#[cfg(test)]
mod tests {
    use super::{from_root, start, whole};
    use std::fs;

    const MAX: u64 = 64;

    #[test]
    fn whole_reads_only_bounded_regular_files_inside_the_checkout() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.json"), "{}").unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("app")).unwrap();
        fs::write(root.path().join("app/package.json"), "{}").unwrap();
        let limit = " ".repeat(MAX as usize);
        fs::write(root.path().join("limit.json"), &limit).unwrap();
        fs::write(root.path().join("large.json"), " ".repeat(MAX as usize + 1)).unwrap();
        assert_eq!(whole(root.path(), "app/package.json", MAX).as_deref(), Some("{}"));
        assert_eq!(whole(root.path(), "./app/package.json", MAX).as_deref(), Some("{}"));
        assert_eq!(whole(root.path(), "limit.json", MAX), Some(limit));
        assert_eq!(whole(root.path(), "large.json", MAX), None);
        assert_eq!(start(root.path(), "large.json", MAX).map(|text| text.len()), Some(MAX as usize));
        assert_eq!(whole(root.path(), "app", MAX), None);
        assert_eq!(whole(root.path(), "", MAX), None);
        assert_eq!(whole(root.path(), "missing.json", MAX), None);
        assert_eq!(whole(root.path(), "../secret.json", MAX), None);
        assert_eq!(whole(root.path(), "app/../app/package.json", MAX), None);
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(outside.path().join("secret.json"), root.path().join("linked.json")).unwrap();
            symlink(outside.path(), root.path().join("linked")).unwrap();
            symlink(root.path().join("app/package.json"), root.path().join("inner.json")).unwrap();
            symlink(root.path().join("app"), root.path().join("alias")).unwrap();
            assert_eq!(whole(root.path(), "linked.json", MAX), None);
            assert_eq!(whole(root.path(), "linked/secret.json", MAX), None);
            // Even a link that stays inside is skipped: Git records a link, not the file or directory it names.
            assert_eq!(whole(root.path(), "inner.json", MAX), None);
            assert_eq!(whole(root.path(), "alias/package.json", MAX), None);
            // A prefix read refuses a link on the way just as a whole read does.
            assert_eq!(start(root.path(), "app/package.json", MAX).as_deref(), Some("{}"));
            assert_eq!(start(root.path(), "linked/secret.json", MAX), None);
            assert_eq!(start(root.path(), "alias/package.json", MAX), None);
            assert_eq!(start(root.path(), "linked.json", MAX), None);
        }
    }

    #[cfg(unix)]
    #[test]
    fn no_read_blocks_on_or_returns_a_fifo() {
        let root = tempfile::tempdir().unwrap();
        let fifo = root.path().join("pipe.json");
        let path = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        // SAFETY: `path` is NUL-terminated and outlives the call.
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
        // With no writer, opening the FIFO to read would block forever unless it is opened without blocking.
        assert_eq!(whole(root.path(), "pipe.json", MAX), None);
        assert_eq!(start(root.path(), "pipe.json", MAX), None);
    }

    #[test]
    fn a_project_below_the_root_is_walked_from_the_root() {
        use std::path::{Path, PathBuf};
        let root = Path::new("repo");
        let project = root.join("apps").join("web");
        assert_eq!(
            from_root(&project, "src/a.json", "apps/web"),
            Some((root.to_path_buf(), "apps/web/src/a.json".to_owned()))
        );
        assert_eq!(from_root(root, "a.json", ""), Some((root.to_path_buf(), "a.json".to_owned())));
        // A path that is empty, rooted or climbs out is refused before the prefix joins it.
        for refused in ["", ".", "/package.json", "../package.json", "src/../../package.json"] {
            assert_eq!(from_root(&project, refused, "apps/web"), None, "{refused:?}");
        }
        // A directory that isn't the project below the root is the root itself.
        assert_eq!(
            from_root(Path::new("elsewhere"), "a.json", "apps/web"),
            Some((PathBuf::from("elsewhere"), "a.json".to_owned()))
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_between_the_root_and_the_project_is_refused() {
        use std::os::unix::fs::symlink;
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir(outside.path().join("web")).unwrap();
        std::fs::write(outside.path().join("web").join("a.json"), "{}").unwrap();
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("apps")).unwrap();
        symlink(outside.path().join("web"), root.path().join("apps").join("web")).unwrap();
        let (base, relative) = from_root(&root.path().join("apps").join("web"), "a.json", "apps/web").unwrap();
        assert!(projections_extractor_sdk::open_beneath(&base, &relative).is_err());
    }
}
