//! The directories that hold the examined repository, which no Elixir inside runs from: its root, its checkout and,
//! for a commit read from Git objects, its Git directory and every checkout of it.

use projections_extractor_sdk::Context;
use std::path::{Path, PathBuf};

/// The directories holding the examined repository, canonical: its root and the working checkout, where there are any
/// on disk, and, for a commit read from Git objects, its Git directory and every checkout of it. No Elixir inside
/// them runs ([`super::launcher::resolve`]).
pub(super) fn repositories(cx: &Context) -> Vec<PathBuf> {
    let repository = &cx.request()["repository"];
    let mut directories: Vec<PathBuf> = ["root", "checkout"]
        .iter()
        .filter_map(|key| repository[*key].as_str().map(PathBuf::from))
        .collect();
    // A commit read from Git objects has no root or checkout: its Git directory and its checkouts, one of which the
    // run may have started in, are the repository's.
    if let Some(git) = repository["git"]["directory"].as_str().map(Path::new) {
        directories.push(git.to_path_buf());
        directories.extend(checkouts(git));
    }
    directories.iter().filter_map(|directory| directory.canonicalize().ok()).collect()
}

/// The checkouts of the Git directory `git`: the one holding the `.git` it is in or under (a submodule's is in its
/// superproject's `.git/modules`), the one its `core.worktree` names (a submodule's own), and its linked worktrees
/// (each `worktrees/<name>/gitdir` names the `.git` file at the top of one).
fn checkouts(git: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = git
        .ancestors()
        .find(|directory| directory.file_name().is_some_and(|name| name == ".git"))
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .into_iter()
        .collect();
    if let Some(worktree) = std::fs::read(git.join("config")).ok().as_deref().and_then(core_worktree) {
        found.push(git.join(worktree));
    }
    if let Ok(entries) = std::fs::read_dir(git.join("worktrees")) {
        found.extend(entries.flatten().filter_map(|entry| {
            let named = std::fs::read(entry.path().join("gitdir")).ok()?;
            entry.path().join(os_path(named.trim_ascii_end())).parent().map(Path::to_path_buf)
        }));
    }
    found
}

/// The `worktree` of the `[core]` section of a Git config's bytes, as Git writes it for a submodule.
fn core_worktree(config: &[u8]) -> Option<PathBuf> {
    let mut core = false;
    for line in config.split(|byte| *byte == b'\n').map(<[u8]>::trim_ascii) {
        if let Some(header) = line.strip_prefix(b"[") {
            // The section's name runs to its `]`; a comment may follow.
            let name = header.split(|byte| *byte == b']').next().unwrap_or_default();
            core = name.trim_ascii().eq_ignore_ascii_case(b"core");
        } else if core
            && let Some((key, value)) = line.split(|byte| *byte == b'=').collect::<Vec<_>>().split_first()
            && key.trim_ascii().eq_ignore_ascii_case(b"worktree")
        {
            return Some(os_path(&config_value(&value.join(&b'='))));
        }
    }
    None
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

/// A path from the bytes Git wrote for it: as they are on Unix, where a path may be any bytes, else as UTF-8.
fn os_path(bytes: &[u8]) -> PathBuf {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_git_directorys_checkouts_are_its_superprojects_its_core_worktree_and_its_linked_worktrees() {
        let scratch = tempfile::tempdir().unwrap();
        let parent = scratch.path().join("parent");
        // A submodule's Git directory, in its superproject's .git, names its own checkout as core.worktree.
        let module = parent.join(".git/modules/child");
        fs::create_dir_all(&module).unwrap();
        fs::write(
            module.join("config"),
            "[core] # checkout settings\n\tbare = false\n\tworktree = ../../../child\n",
        )
        .unwrap();
        // A linked worktree, whose path Git writes as it is, any bytes on Unix.
        let linked = module.join("worktrees/linked");
        fs::create_dir_all(&linked).unwrap();
        #[cfg(unix)]
        let elsewhere = {
            use std::os::unix::ffi::OsStrExt;
            scratch.path().join(std::ffi::OsStr::from_bytes(b"else\xffwhere"))
        };
        #[cfg(not(unix))]
        let elsewhere = scratch.path().join("elsewhere");
        let mut named = elsewhere.join(".git").into_os_string();
        named.push("\n");
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            fs::write(linked.join("gitdir"), named.as_bytes()).unwrap();
        }
        #[cfg(not(unix))]
        fs::write(linked.join("gitdir"), named.to_string_lossy().as_bytes()).unwrap();
        let found = checkouts(&module);
        assert_eq!(found, [parent.clone(), module.join("../../../child"), elsewhere]);
    }

    #[test]
    fn a_config_value_is_read_as_git_reads_it() {
        for (raw, read) in [
            (r#"../../../child"#, "../../../child"),
            (r#""../project #one""#, "../project #one"),
            (r#"../a\"b\\c ; comment"#, "../a\"b\\c"),
            (r#"  "../spaced  " # comment"#, "../spaced  "),
            (r#"../tab\there"#, "../tab\there"),
        ] {
            assert_eq!(config_value(raw.as_bytes()), read.as_bytes(), "{raw}");
        }
    }
}
