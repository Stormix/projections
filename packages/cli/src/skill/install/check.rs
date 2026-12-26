//! What `init` checks, writing nothing, before it writes anything: that
//! `install` can write the skill where it goes, and Claude Code's copy where it
//! keeps one, so an invocation init rejects leaves the working tree as it was.
//! Each check follows the decisions `install` and `claude::mirror` make.

use anyhow::{Context, Result, ensure};
use std::{fs, io, path::Path};

mod place;

use super::{CLAUDE, Claude, FILE, Options, Plan, duplicates, only_the_skill_file, plan, real_directory, skills_directory};
use crate::skill::{NAME, written_by};
use place::{resolved, same_place};

/// Checks that `install` can write the skill: `--skills-dir` is a directory
/// inside the repository, and the skill, and Claude Code's copy where install
/// keeps one, can be made or updated. Returns the skill file's path, relative
/// to the root.
pub fn check(root: &Path, options: &Options) -> Result<String> {
    let contents = crate::skill::skill();
    let directory = skills_directory(root, options, &mut Vec::new())?;
    let skill = format!("{directory}/{NAME}");
    check_owned(root, &skill, &contents)?;
    if !claude_reads(root, &directory)? {
        // A skill beside Claude Code's copy's file (`.claude/skills/projections/custom`) is no conflict; one under it is.
        let mirror_file = format!("{CLAUDE}/{NAME}/{FILE}");
        ensure!(
            !inside(&skill, &mirror_file),
            "--skills-dir must not be inside {mirror_file}, Claude Code's copy of the skill"
        );
        mirror(root, &skill, options.claude, &contents)?;
    }
    Ok(format!("{skill}/{FILE}"))
}

/// Checks that `write_owned` can write `<skill>/SKILL.md`.
fn check_owned(root: &Path, skill: &str, contents: &str) -> Result<()> {
    match plan(root, skill, contents)? {
        Plan::Create => creatable(root, skill),
        Plan::Update => {
            ensure!(real_directory(root, skill), "{skill} must be a directory, not a symlink");
            Ok(())
        }
        Plan::Leave(_) => Ok(()),
    }
}

/// Whether `scaffold::create` can make `relative`: every part of it that exists
/// is a directory, not a symlink or a file.
fn creatable(root: &Path, relative: &str) -> Result<()> {
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            return Ok(());
        };
        ensure!(
            metadata.is_dir() && !metadata.is_symlink(),
            "{} must be a directory, not a symlink",
            path.display()
        );
    }
    Ok(())
}

/// Whether `path` is inside `directory`, letter case aside: Windows and macOS take `.CLAUDE` and `.claude` for one
/// folder, so a path inside one only in case is inside there.
fn inside(path: &str, directory: &str) -> bool {
    path.to_lowercase().starts_with(&format!("{}/", directory.to_lowercase()))
}

/// Whether Claude Code will read `directory` once the skill is in it: it is
/// `.claude/skills`, or both lead to the same place. A `.claude/skills` that
/// will lead nowhere (a link through a directory that won't exist) isn't read,
/// so its copy is checked as install will make it. Where the skills directory's
/// place can't be told, it counts as yes, so nothing that would work is
/// rejected; a symlink loop, or more links than the system follows, is an
/// error, since install can't read through it either.
fn claude_reads(root: &Path, directory: &str) -> Result<bool> {
    if directory == CLAUDE {
        return Ok(true);
    }
    let Some(directory) = resolved(&root.join(directory), None)? else {
        return Ok(true);
    };
    // Install makes the skill's own directory, so a `..` that steps out of it resolves.
    let skill = directory.join(NAME);
    Ok(resolved(&root.join(CLAUDE), Some(&skill))?.is_some_and(|claude| same_place(&claude, &directory)))
}

/// Checks that `claude::mirror` can do what it decides to.
fn mirror(root: &Path, skill: &str, claude: Option<Claude>, contents: &str) -> Result<()> {
    let mirror = format!("{CLAUDE}/{NAME}");
    let path = root.join(&mirror);
    let metadata = match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error).with_context(|| format!("Cannot read {mirror}")),
        // Install removes that copy as a duplicate before it looks.
        Ok(_) if removed(root, skill, &path) => None,
        Ok(metadata) => Some(metadata),
    };
    let Some(metadata) = metadata else {
        // `ensure_directory`, then a new link or copy.
        return match claude {
            Some(_) => creatable(root, CLAUDE),
            None => Ok(()),
        };
    };
    ensure!(real_directory(root, CLAUDE), "{CLAUDE} must be a directory, not a symlink");
    // A link or a file is kept, or replaced by a new copy.
    if metadata.is_symlink() || metadata.is_file() {
        return Ok(());
    }
    // A file that links to the skill's, which install writes first, leads there by then.
    if leads_to_skill(root, skill, contents, &path.join(FILE))? {
        return Ok(());
    }
    let owned = fs::read_to_string(path.join(FILE))
        .ok()
        .and_then(|text| written_by(&text))
        .is_some();
    if owned && claude == Some(Claude::Link) && only_the_skill_file(&path) {
        return Ok(());
    }
    check_owned(root, &mirror, contents).with_context(|| format!("Claude Code's copy of {skill}"))
}

/// Whether `file` is a symlink to nothing yet that leads to the skill's file once install has written it: only when
/// install writes it (a skill it leaves, such as one through a link, stays missing).
fn leads_to_skill(root: &Path, skill: &str, contents: &str, file: &Path) -> Result<bool> {
    if !fs::symlink_metadata(file).is_ok_and(|metadata| metadata.is_symlink()) || file.exists() {
        return Ok(false);
    }
    if matches!(plan(root, skill, contents)?, Plan::Leave(_)) {
        return Ok(false);
    }
    let skill = root.join(skill);
    let (Some(target), Some(written)) = (resolved(file, Some(&skill))?, resolved(&skill.join(FILE), Some(&skill))?) else {
        return Ok(false);
    };
    Ok(same_place(&target, &written))
}

/// Whether `path` is a copy of the skill install removes as a duplicate. One
/// the new skill goes inside then holds more than its own file, so it stays. A
/// symlink at `path` itself stays too: install removes the copy it leads to,
/// not the link.
fn removed(root: &Path, skill: &str, path: &Path) -> bool {
    if fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_symlink()) {
        return false;
    }
    let Ok(path) = path.canonicalize() else {
        return false;
    };
    duplicates(root, skill).iter().any(|(other, removable, _)| {
        *removable && !inside(skill, other) && root.join(other).canonicalize().is_ok_and(|other| other == path)
    })
}
