//! The checkouts of a Git directory, as Git records them: the repository's code is in every one of them, so a program
//! found without trust is never one in any ([`super::search`] keeps out each checkout of an excluded one's repository).

use std::path::{Path, PathBuf};

/// The checkouts of the Git directory `git`, any of its repository's (a worktree's own, `.git/worktrees/<name>`, too):
/// the one holding the `.git` it, or its common directory (`commondir`), is in or under (a submodule's is in its
/// superproject's `.git/modules`), each one the common directory's `core.worktree` names (a submodule's own), and the
/// common directory's linked worktrees (each `worktrees/<name>/gitdir` names the `.git` file at the top of one).
pub fn checkouts(git: &Path) -> Vec<PathBuf> {
    let common = super::common_directory(git);
    let mut found: Vec<PathBuf> = holding(git).into_iter().collect();
    found.extend(holding(&common).filter(|holder| !found.contains(holder)));
    if let Ok(config) = std::fs::read(common.join("config")) {
        found.extend(core_worktrees(&config).into_iter().map(|worktree| common.join(worktree)));
    }
    if let Ok(entries) = std::fs::read_dir(common.join("worktrees")) {
        found.extend(entries.flatten().filter_map(|entry| {
            let named = std::fs::read(entry.path().join("gitdir")).ok()?;
            entry
                .path()
                .join(super::path_from_bytes(named.trim_ascii_end()))
                .parent()
                .map(Path::to_path_buf)
        }));
    }
    found
}

/// The checkout holding the `.git` that `git` is, or is under.
fn holding(git: &Path) -> Option<PathBuf> {
    git.ancestors()
        .find(|directory| directory.file_name().is_some_and(|name| name == ".git"))
        .and_then(Path::parent)
        .map(Path::to_path_buf)
}

/// Every `worktree` of a Git config's `[core]` sections, as Git writes one for a submodule: Git takes the last, but each
/// may name a checkout of the repository, so all are kept.
fn core_worktrees(config: &[u8]) -> Vec<PathBuf> {
    let (mut core, mut worktrees) = (false, Vec::new());
    for line in config.split(|byte| *byte == b'\n').map(<[u8]>::trim_ascii) {
        if let Some(header) = line.strip_prefix(b"[") {
            // The section's name runs to its `]`; a comment may follow.
            let name = header.split(|byte| *byte == b']').next().unwrap_or_default();
            core = name.trim_ascii().eq_ignore_ascii_case(b"core");
        } else if core
            && let Some((key, value)) = line.split(|byte| *byte == b'=').collect::<Vec<_>>().split_first()
            && key.trim_ascii().eq_ignore_ascii_case(b"worktree")
        {
            worktrees.push(super::path_from_bytes(&config_value(&value.join(&b'='))));
        }
    }
    worktrees
}

/// A Git config value as Git reads it: double quotes removed, `\\`, `\"`, `\n`, `\t` and `\b` unescaped, ended by
/// `#` or `;` outside quotes, and trimmed of the whitespace outside quotes at its ends.
fn config_value(raw: &[u8]) -> Vec<u8> {
    let (mut value, mut kept, mut quoted, mut escaped) = (Vec::new(), 0, false, false);
    for &byte in raw {
        if escaped {
            value.push(match byte {
                b'n' => b'\n',
                b't' => b'\t',
                b'b' => 0x08,
                other => other,
            });
            escaped = false;
            kept = value.len();
        } else if byte == b'\\' {
            escaped = true;
        } else if byte == b'"' {
            quoted = !quoted;
            kept = value.len();
        } else if !quoted && (byte == b'#' || byte == b';') {
            break;
        } else if !quoted && byte.is_ascii_whitespace() && value.is_empty() {
            continue;
        } else {
            value.push(byte);
            if quoted || !byte.is_ascii_whitespace() {
                kept = value.len();
            }
        }
    }
    value.truncate(kept);
    value
}

#[cfg(test)]
#[path = "worktrees_tests.rs"]
mod tests;
