//! Where `projections init` writes the agent skill, and the link or copy Claude
//! Code reads.
//!
//! The skill goes in one skills directory: `--skills-dir`, else the one that
//! already holds it, else an existing skills directory (the one holding the
//! most of the repository's own skills, the most widely read of those that
//! tie), else `.agents/skills`; `--no-skill` writes none. Agents that read several directories would
//! see two copies, so `init` never writes one beside another: it removes a copy
//! it wrote elsewhere and reports one it didn't. Claude Code reads only
//! `.claude/skills`, so `--claude` links (or, on Windows, copies) the skill
//! there, and later runs keep that copy in sync. Projections manages only the
//! `projections` skill, and only while its front matter records the version
//! that wrote it; other skills are never touched. Which agents read which
//! directory, from each vendor's documentation: docs/setup/agent-skills.md.

use anyhow::{Context, Result, ensure};
use std::{fs, io, path::Path};

use super::{NAME, VERSION_KEY, written_by};

/// The repository skills directories agents read, the most widely read first,
/// and the agents that read each.
pub const DIRECTORIES: &[(&str, &[&str])] = &[
    (".agents/skills", &["GitHub Copilot", "OpenAI Codex", "Cursor", "Gemini CLI"]),
    (".claude/skills", &["Claude Code", "GitHub Copilot", "Cursor"]),
    (".github/skills", &["GitHub Copilot"]),
];
/// Directories a single agent reads, which `--skills-dir` may name.
const SINGLE_AGENT_DIRECTORIES: &[(&str, &[&str])] = &[(".cursor/skills", &["Cursor"]), (".gemini/skills", &["Gemini CLI"])];
pub const DEFAULT: &str = ".agents/skills";
pub const CLAUDE: &str = ".claude/skills";
pub(super) const FILE: &str = "SKILL.md";

/// How `--claude` puts the skill in `.claude/skills`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Claude {
    /// A link where the platform makes one without special rights, else a copy (Windows).
    Auto,
    Link,
    Copy,
}

#[derive(Clone, Debug, Default)]
pub struct Options {
    /// `--no-skill`: write, update or remove nothing.
    pub skip: bool,
    /// `--skills-dir`, relative to the repository root.
    pub directory: Option<String>,
    pub claude: Option<Claude>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    Created,
    Updated,
    Unchanged,
    /// Left as it is, and why.
    Kept(String),
    /// A link created to this target.
    Linked(String),
    /// A copy init wrote elsewhere, removed so agents see one skill.
    Removed,
}

/// One place the skill is, relative to the repository root.
#[derive(Debug)]
pub struct Placement {
    pub path: String,
    pub action: Action,
    /// The agents that read it there.
    pub agents: Vec<&'static str>,
}

#[derive(Debug, Default)]
pub struct Installed {
    /// The skills directory chosen.
    pub directory: String,
    pub placements: Vec<Placement>,
    pub notes: Vec<String>,
}

/// The skills directory: `--skills-dir`, else the one `choose` picks.
fn skills_directory(root: &Path, options: &Options, notes: &mut Vec<String>) -> Result<String> {
    match &options.directory {
        Some(directory) => normalize(directory),
        None => Ok(choose(root, notes)),
    }
}

/// Writes or updates the skill, and Claude Code's link or copy.
pub fn install(root: &Path, options: &Options) -> Result<Installed> {
    let contents = super::skill();
    let mut installed = Installed::default();
    let directory = skills_directory(root, options, &mut installed.notes)?;
    let skill = format!("{directory}/{NAME}");
    let action = write_owned(root, &skill, &contents)?;
    let agents = readers(root, &directory);
    if agents.is_empty() {
        installed.notes.push(format!(
            "No agent reads {directory} by default; point yours at it, or use --skills-dir {DEFAULT}"
        ));
    } else {
        let missing: Vec<&str> = DIRECTORIES[0].1.iter().copied().filter(|agent| !agents.contains(agent)).collect();
        if !missing.is_empty() {
            installed.notes.push(format!(
                "{} {} read {directory}; --skills-dir {DEFAULT} moves the skill where they do",
                and_list(&missing),
                if missing.len() == 1 { "doesn't" } else { "don't" }
            ));
        }
    }
    installed.placements.push(Placement {
        path: format!("{skill}/{FILE}"),
        action,
        agents: agents.clone(),
    });
    let deferred = remove_duplicates(root, &skill, None, &mut installed)?;
    if agents.contains(&"Claude Code") {
        if options.claude.is_some() {
            installed.notes.push(format!("Claude Code already reads {directory}"));
        }
    } else if let Some(placement) = claude::mirror(root, &skill, options.claude, &contents, &mut installed.notes)? {
        installed.placements.push(placement);
    } else {
        installed.notes.push(format!(
            "Claude Code reads only {CLAUDE}: projections init --claude {} the skill there",
            if cfg!(windows) { "copies" } else { "links" }
        ));
    }
    // A copy the mirror linked into is removed once the mirror no longer does.
    if !deferred.is_empty() {
        remove_duplicates(root, &skill, Some(&deferred), &mut installed)?;
    }
    installed.directory = directory;
    Ok(installed)
}

/// "A, B and C".
pub fn and_list(items: &[&str]) -> String {
    match items {
        [] => String::new(),
        [only] => (*only).to_owned(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// `--skills-dir` as a relative path with `/` separators, inside the repository.
fn normalize(directory: &str) -> Result<String> {
    let directory = directory.replace('\\', "/");
    let directory = directory.trim_start_matches("./").trim_end_matches('/');
    ensure!(
        !directory.is_empty()
            && !Path::new(directory).is_absolute()
            && !directory.starts_with('/')
            && !directory.contains(':')
            && directory.split('/').all(|part| !part.is_empty() && part != "." && part != ".."),
        "--skills-dir must be a directory inside the repository, relative to its root (for example {DEFAULT})"
    );
    Ok(directory.to_owned())
}

/// The known skills directory that already holds the skill. A `.claude/skills`
/// copy beside another is Claude Code's mirror, so it comes last.
pub(super) fn existing_skill(root: &Path) -> Option<&'static str> {
    [DEFAULT, ".github/skills", CLAUDE]
        .into_iter()
        .find(|directory| real_directory(root, &format!("{directory}/{NAME}")) && root.join(directory).join(NAME).join(FILE).is_file())
}

/// Whether every component of `relative` is a directory, not a symlink.
pub(super) fn real_directory(root: &Path, relative: &str) -> bool {
    let mut path = root.to_path_buf();
    relative.split('/').all(|part| {
        path.push(part);
        fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_dir() && !metadata.is_symlink())
    })
}

/// The agents that read `directory`: its own and those of the known directories
/// that resolve to it (`.claude/skills` may be a link to `.agents/skills`).
fn readers(root: &Path, directory: &str) -> Vec<&'static str> {
    let target = root.join(directory).canonicalize().ok();
    let mut agents = Vec::new();
    for (known, readers) in DIRECTORIES.iter().chain(SINGLE_AGENT_DIRECTORIES) {
        if *known == directory || (target.is_some() && root.join(known).canonicalize().ok() == target) {
            for agent in *readers {
                if !agents.contains(agent) {
                    agents.push(*agent);
                }
            }
        }
    }
    agents
}

/// Line endings aside, whether a skill file already holds `contents`.
fn same(existing: &str, contents: &str) -> bool {
    existing.replace("\r\n", "\n") == contents
}

/// What `write_owned` does with `<skill>/SKILL.md`.
enum Plan {
    Create,
    Update,
    /// Nothing to write: it is up to date, or someone else's.
    Leave(Action),
}

/// What `write_owned` would do, writing nothing.
fn plan(root: &Path, skill: &str, contents: &str) -> Result<Plan> {
    if fs::symlink_metadata(root.join(skill)).is_ok_and(|metadata| metadata.is_symlink()) {
        return Ok(Plan::Leave(Action::Kept(format!(
            "{skill} is a symlink, which init doesn't write through"
        ))));
    }
    let path = root.join(skill).join(FILE);
    if fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_symlink()) {
        // A symlink to nothing is in the way of a new file; one to a file is never written through, since it may lead
        // out of the repository.
        ensure!(path.exists(), "{skill}/{FILE} is a symlink to nothing; remove it");
        return Ok(Plan::Leave(Action::Kept(format!(
            "{skill}/{FILE} is a symlink, which init doesn't write through"
        ))));
    }
    match fs::read_to_string(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Plan::Create),
        Err(error) => Err(error).with_context(|| format!("Cannot read {skill}/{FILE}")),
        Ok(existing) if written_by(&existing).is_none() => Ok(Plan::Leave(Action::Kept(format!(
            "it has no metadata.{VERSION_KEY}, so it isn't Projections' to update"
        )))),
        Ok(existing) if same(&existing, contents) => Ok(Plan::Leave(Action::Unchanged)),
        Ok(_) => Ok(Plan::Update),
    }
}

/// Writes `<skill>/SKILL.md` unless someone else's skill is there.
pub(super) fn write_owned(root: &Path, skill: &str, contents: &str) -> Result<Action> {
    match plan(root, skill, contents)? {
        Plan::Create => {
            crate::scaffold::create(root, &format!("{skill}/{FILE}"), contents)?;
            Ok(Action::Created)
        }
        Plan::Update => {
            ensure!(real_directory(root, skill), "{skill} must be a directory, not a symlink");
            fs::write(root.join(skill).join(FILE), contents).with_context(|| format!("Cannot write {skill}/{FILE}"))?;
            Ok(Action::Updated)
        }
        Plan::Leave(action) => Ok(action),
    }
}

pub(super) fn only_the_skill_file(directory: &Path) -> bool {
    fs::read_dir(directory).is_ok_and(|mut entries| entries.all(|entry| entry.is_ok_and(|entry| entry.file_name() == FILE)))
}

mod check;
mod choose;
mod claude;
mod duplicates;
mod text;

use duplicates::{duplicates, remove_duplicates};

pub use check::check;
use choose::choose;
pub use text::text;
#[cfg(test)]
mod tests;
