//! The copies of the skill in the other directories agents read, which init removes when it wrote them, so agents
//! that read several see one skill.

use anyhow::{Context, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

use super::{Action, CLAUDE, DIRECTORIES, FILE, Installed, NAME, Placement, only_the_skill_file, real_directory};
use crate::skill::written_by;

/// The copies of the skill in the other known directories (not Claude Code's
/// mirror), each with whether it is one init wrote alone in its directory,
/// which `remove_duplicates` removes, rather than only reports, and whether
/// Claude Code's mirror links into it (the mirror, or its file, a symlink to
/// it): that one stays, since removing it would leave the link leading nowhere.
pub(super) fn duplicates(root: &Path, skill: &str) -> Vec<(String, bool, bool)> {
    let chosen = root.join(skill).canonicalize().ok();
    let mirror = root.join(CLAUDE).join(NAME);
    let linked: Vec<PathBuf> = [mirror.join(FILE), mirror]
        .into_iter()
        .filter(|path| fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_symlink()))
        .filter_map(|path| path.canonicalize().ok())
        .collect();
    let mut duplicates = Vec::new();
    for (directory, _) in DIRECTORIES {
        let other = format!("{directory}/{NAME}");
        if *directory == CLAUDE || other == skill || !real_directory(root, &other) {
            continue;
        }
        if chosen.is_some() && root.join(&other).canonicalize().ok() == chosen {
            continue;
        }
        let owned = fs::read_to_string(root.join(&other).join(FILE))
            .ok()
            .and_then(|text| written_by(&text))
            .is_some();
        let kept = root
            .join(&other)
            .canonicalize()
            .is_ok_and(|place| linked.iter().any(|target| target.starts_with(&place)));
        let removable = owned && only_the_skill_file(&root.join(&other)) && !kept;
        duplicates.push((other, removable, kept));
    }
    duplicates
}

/// Removes copies init wrote in the other known directories (not Claude Code's
/// mirror), and notes others' copies, so agents that read several see one skill.
/// Before the mirror is made (`only` none), a copy it links into is left for
/// after, since making it may replace that link (`--claude link`): those are
/// returned, for a pass over `only` them once it is made.
pub(super) fn remove_duplicates(root: &Path, skill: &str, only: Option<&[String]>, installed: &mut Installed) -> Result<Vec<String>> {
    let mut deferred = Vec::new();
    for (other, removable, linked) in duplicates(root, skill) {
        if only.is_none() && linked {
            deferred.push(other);
        } else if only.is_some_and(|only| !only.contains(&other)) {
            continue;
        } else if removable {
            fs::remove_file(root.join(&other).join(FILE)).with_context(|| format!("Cannot remove {other}/{FILE}"))?;
            fs::remove_dir(root.join(&other)).with_context(|| format!("Cannot remove {other}"))?;
            installed.placements.push(Placement {
                path: format!("{other}/{FILE}"),
                action: Action::Removed,
                agents: Vec::new(),
            });
        } else {
            installed.notes.push(format!(
                "{other} also holds a projections skill, so agents that read both directories see two; remove one"
            ));
        }
    }
    Ok(deferred)
}
