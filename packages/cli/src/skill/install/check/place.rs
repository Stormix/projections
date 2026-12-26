//! Where a path leads once install has made what it makes: its links followed as the system follows them, and whether
//! two such places are one, as the filesystem tells.

use anyhow::{Context, Result};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
};

/// The symlinks one path's resolution follows before the system gives up (`MAXSYMLINKS`), each counted once, however
/// they nest: 40 on Linux, 32 on macOS and the BSDs (and fewer than Windows allows).
#[cfg(target_os = "linux")]
const MAX_SYMLINKS: usize = 40;
#[cfg(not(target_os = "linux"))]
const MAX_SYMLINKS: usize = 32;

/// Whether two resolved paths are one place: the same once both exist; else their deepest existing ancestors are one
/// directory and the rest of each, still to be made, is the same, in letter case too unless that directory's
/// filesystem ignores it.
pub(super) fn same_place(one: &Path, other: &Path) -> bool {
    if let (Ok(one), Ok(other)) = (one.canonicalize(), other.canonicalize()) {
        return one == other;
    }
    let (Some((base, rest)), Some((other_base, other_rest))) = (existing(one), existing(other)) else {
        return false;
    };
    base == other_base && (rest == other_rest || (ignores_case(&base) && rest.to_lowercase() == other_rest.to_lowercase()))
}

/// `path`'s deepest ancestor that exists, canonical, and the rest of `path` below it.
fn existing(path: &Path) -> Option<(PathBuf, String)> {
    path.ancestors().find_map(|ancestor| {
        let base = ancestor.canonicalize().ok()?;
        Some((base, path.strip_prefix(ancestor).ok()?.to_string_lossy().into_owned()))
    })
}

/// Whether the filesystem holding `directory` (a canonical path) takes names that differ only in letter case for one:
/// whether `directory`, spelled with one of its names' case swapped, is `directory`. Where none of its names has a
/// letter, as the system usually does (Windows and macOS ignore case, Linux doesn't).
fn ignores_case(directory: &Path) -> bool {
    for ancestor in directory.ancestors() {
        let (Some(parent), Some(name)) = (ancestor.parent(), ancestor.file_name()) else {
            break;
        };
        let name = name.to_string_lossy();
        let swapped: String = name
            .chars()
            .map(|letter| {
                if letter.is_ascii_lowercase() {
                    letter.to_ascii_uppercase()
                } else {
                    letter.to_ascii_lowercase()
                }
            })
            .collect();
        if swapped != name {
            // A symlink by that name is another entry leading there (`REPO -> repo`), not the same name in other case.
            if fs::symlink_metadata(parent.join(&swapped)).is_ok_and(|metadata| metadata.is_symlink()) {
                return false;
            }
            let mut probe = parent.join(swapped);
            let below = directory.strip_prefix(ancestor).unwrap_or(Path::new(""));
            if !below.as_os_str().is_empty() {
                probe.push(below);
            }
            return probe.canonicalize().is_ok_and(|probe| probe == directory);
        }
    }
    cfg!(any(windows, target_os = "macos"))
}

/// A part of a path being resolved: where it starts (a root, with a Windows prefix), a step up, or a name.
enum Part {
    Start(PathBuf),
    Up,
    Name(std::ffi::OsString),
}

/// `path`'s parts, the start (a prefix and root) as one.
fn parts(path: &Path) -> Vec<Part> {
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => match parts.last_mut() {
                Some(Part::Start(start)) => start.push(component.as_os_str()),
                _ => parts.push(Part::Start(PathBuf::from(component.as_os_str()))),
            },
            Component::CurDir => {}
            Component::ParentDir => parts.push(Part::Up),
            Component::Normal(name) => parts.push(Part::Name(name.to_owned())),
        }
    }
    parts
}

/// Where `path` will lead once the directories missing from it are made,
/// following its symlinks as the system does, even ones that lead nowhere yet,
/// with one budget of links ([`MAX_SYMLINKS`]) for all of them. A `..` step
/// resolves only out of a directory that exists, or that install makes (an
/// ancestor of `created`, or `created` itself). `None` where it won't lead
/// anywhere (below a file, even by a `..` out of it); an error for a symlink loop or more links
/// than the system follows.
pub(super) fn resolved(path: &Path, created: Option<&Path>) -> Result<Option<PathBuf>> {
    let mut pending: std::collections::VecDeque<Part> = parts(path).into();
    let mut budget = MAX_SYMLINKS;
    let mut current = PathBuf::new();
    // Once a name isn't there, nothing below it is yet, and none of it is a link.
    let mut missing = false;
    while let Some(part) = pending.pop_front() {
        match part {
            Part::Start(start) => {
                current = start;
                missing = false;
            }
            Part::Up if missing => {
                if !created.is_some_and(|created| created.starts_with(&current)) {
                    return Ok(None);
                }
                current.pop();
                missing = !current.exists();
            }
            Part::Up => {
                current.pop();
            }
            Part::Name(name) => {
                let next = current.join(&name);
                if missing {
                    current = next;
                    continue;
                }
                match fs::symlink_metadata(&next) {
                    Ok(metadata) if metadata.is_symlink() => {
                        budget = budget.checked_sub(1).with_context(|| {
                            format!(
                                "{} is a symlink loop, or leads through more links than the system follows",
                                path.display()
                            )
                        })?;
                        let target = fs::read_link(&next).with_context(|| format!("Cannot read {}", next.display()))?;
                        for part in parts(&target).into_iter().rev() {
                            pending.push_front(part);
                        }
                    }
                    // Nothing is below a file, not even a `..` out of it.
                    Ok(metadata) if !metadata.is_dir() && !pending.is_empty() => return Ok(None),
                    Ok(_) => current = next,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        missing = true;
                        current = next;
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotADirectory => return Ok(None),
                    Err(error) => return Err(error).with_context(|| format!("Cannot read {}", next.display())),
                }
            }
        }
    }
    Ok(Some(current))
}
