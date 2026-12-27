//! Where building a chart's dependencies may read and write: only inside the repository.

use crate::dependencies::Dependency;
use projections_extractor_sdk::Context;
use std::path::Path;

/// Whether `path` is a real directory that holds no link, which Helm could write through as it replaces what is there,
/// and no more than [`MOST_CHECKED_ENTRIES`] entries to tell, or isn't there.
pub(crate) fn real_or_absent(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() => std::fs::read_dir(path).is_ok_and(|entries| {
            let mut checked = 0;
            entries.into_iter().all(|entry| {
                checked += 1;
                checked <= MOST_CHECKED_ENTRIES && entry.is_ok_and(|entry| entry.file_type().is_ok_and(|kind| !kind.is_symlink()))
            })
        }),
        Ok(_) => false,
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

/// The most entries of local dependencies [`links_out`] checks, or of `charts/` [`real_or_absent`] does; past it, one
/// counts as leading out.
pub(crate) const MOST_CHECKED_ENTRIES: usize = 10_000;

/// The repository's root and where the local dependency `dependency` of the chart at `relative` (`file://../common`)
/// is under it: `None` for an absolute path (`file:///srv/common`, `file://C:/common`) or one that leaves it.
fn place(cx: &Context, relative: &str, dependency: &Dependency) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let path = dependency.local_path();
    let drive = path.as_bytes().get(1) == Some(&b':');
    if path.starts_with(['/', '\\']) || drive {
        return None;
    }
    let (root, project) = match cx.repository_root() {
        Some(root) => (root, cx.project()),
        None => (cx.root(), ""),
    };
    let local = crate::build::joined(&crate::build::within_chart(project, relative), path)?;
    Some((root.to_path_buf(), root.join(local)))
}

/// Whether the local dependency `dependency` of the chart at `relative` is in the repository: a relative path that
/// stays within it, and, where it exists, really is there through any links on the way.
pub(crate) fn in_repository(cx: &Context, relative: &str, dependency: &Dependency) -> bool {
    let Some((root, place)) = place(cx, relative, dependency) else {
        return false;
    };
    match (place.canonicalize(), root.canonicalize()) {
        (Ok(place), Ok(root)) => place.starts_with(root),
        // One that isn't there is no read outside it: Helm says it is missing.
        _ => true,
    }
}

/// Whether the local dependency `dependency` of the chart at `relative` holds a link that leads out of the repository
/// or nowhere, which Helm would follow as it packages it, through links to directories inside it too, or more than
/// [`MOST_CHECKED_ENTRIES`] entries to tell.
pub(crate) fn links_out(cx: &Context, relative: &str, dependency: &Dependency) -> bool {
    let Some((root, place)) = place(cx, relative, dependency) else {
        return true;
    };
    let Ok(root) = root.canonicalize() else {
        return true;
    };
    let mut pending = vec![place];
    let mut checked = 0;
    while let Some(directory) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            checked += 1;
            if checked > MOST_CHECKED_ENTRIES {
                return true;
            }
            let path = entry.path();
            match entry.file_type() {
                Ok(kind) if kind.is_symlink() => match path.canonicalize() {
                    Ok(target) if target.starts_with(&root) => {
                        if target.is_dir() {
                            pending.push(target);
                        }
                    }
                    _ => return true,
                },
                Ok(kind) if kind.is_dir() => pending.push(path),
                _ => {}
            }
        }
    }
    false
}
