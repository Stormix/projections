//! What a command says about the commits whose own Node packages couldn't be installed, and about a package manager
//! that isn't on `PATH`, so each is said once rather than per extraction.

use serde_json::Value;
use std::path::Path;

/// A commit whose own Node packages couldn't be installed, so its extraction borrowed the working tree's.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstallFailure {
    pub commit: String,
    /// The package manager that isn't on `PATH` and how to get it, when that is why: nothing ran.
    pub unavailable: Option<String>,
    /// How the install failed, as one line: `Prepare step node-install (yarn install --immutable) failed: exited with exit status: 1`.
    pub failure: String,
    /// What it said first about why ([`crate::environment::error_first`]).
    pub said: Vec<String>,
    pub log: Option<std::path::PathBuf>,
}

impl InstallFailure {
    /// The failure of `commit`'s install with `error`, and the reason its limitation gives in a line: how it failed,
    /// what it said first, and its log.
    pub(super) fn of(commit: &str, error: &anyhow::Error) -> (Self, String) {
        let (failure, said, log) = match error.downcast_ref::<crate::environment::StepFailure>() {
            Some(step) => (
                format!("Prepare step {} ({}) failed: {}", step.id, step.run, step.failure),
                step.said.clone(),
                Some(step.log.clone()),
            ),
            None => (
                format!("{error:#}")
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .trim_end_matches(':')
                    .to_owned(),
                Vec::new(),
                None,
            ),
        };
        let mut reason = failure.clone();
        if let Some(first) = said.first() {
            reason.push_str(&format!(": {first}"));
        }
        if let Some(log) = &log {
            reason.push_str(&format!(". Its log is {}", log.display()));
        }
        let reported = Self {
            commit: commit.to_owned(),
            unavailable: None,
            failure,
            said,
            log,
        };
        (reported, reason)
    }
}

/// What a command says once about `failures`: for each package manager that isn't on `PATH`, which and how to get it,
/// with the commits it couldn't install; for each other failure, why (error first) and its log, with the commits
/// that failed the same way.
pub fn install_notices(failures: &[InstallFailure]) -> Vec<String> {
    let mut groups: Vec<(&InstallFailure, Vec<&str>)> = Vec::new();
    for failure in failures {
        let same = |other: &&InstallFailure| {
            other.unavailable == failure.unavailable && other.failure == failure.failure && other.said.first() == failure.said.first()
        };
        match groups.iter_mut().find(|(first, _)| same(first)) {
            Some((_, commits)) if !commits.contains(&failure.commit.as_str()) => commits.push(&failure.commit),
            Some(_) => {}
            None => groups.push((failure, vec![&failure.commit])),
        }
    }
    groups
        .into_iter()
        .map(|(failure, commits)| {
            let named: Vec<String> = commits.iter().map(|commit| super::code(&super::short(commit))).collect();
            let which = match named.len() {
                1 => format!("commit {}", named[0]),
                _ => format!("commits {}", named.join(", ")),
            };
            match &failure.unavailable {
                Some(unavailable) => format!(
                    "{unavailable}. Without it, {which} couldn't install {} own Node packages, so {} the working tree's (approximate).",
                    if commits.len() == 1 { "its" } else { "their" },
                    if commits.len() == 1 { "it borrowed" } else { "they borrowed" },
                ),
                None => {
                    let mut text = format!(
                        "Installing the own Node packages of {which} failed, so the working tree's were borrowed (approximate). {}:",
                        failure.failure
                    );
                    for line in &failure.said {
                        text.push_str(&format!("\n  {line}"));
                    }
                    let logs: Vec<String> = failures
                        .iter()
                        .filter(|other| {
                            commits.contains(&other.commit.as_str())
                                && other.failure == failure.failure
                                && other.said.first() == failure.said.first()
                        })
                        .filter_map(|other| other.log.as_ref().map(|log| log.display().to_string()))
                        .collect::<std::collections::BTreeSet<_>>()
                        .into_iter()
                        .collect();
                    match logs.len() {
                        0 => {}
                        1 => text.push_str(&format!("\n  Its log: {}", logs[0])),
                        _ => text.push_str(&format!("\n  Their logs: {}", logs.join(", "))),
                    }
                    text
                }
            }
        })
        .collect()
}

/// What to do about a package manager `program` that isn't on `PATH`, given the `packageManager` its project
/// declares, if any: `yarn isn't on PATH (package.json declares packageManager yarn@4.5.0): enable Corepack …`.
pub(crate) fn unavailable(program: &str, declared: Option<&str>) -> String {
    let declares = declared.map_or_else(String::new, |declared| {
        format!(" (package.json declares packageManager {declared})")
    });
    let remedy = match program {
        "yarn" | "pnpm" => format!(
            "run `corepack enable` so `{program}` is the version package.json names (Node.js 25 and later don't include Corepack: `npm install --global corepack` first), or install {program}"
        ),
        "npm" | "npx" => "install Node.js, which includes npm".to_owned(),
        "bun" | "bunx" => "install Bun (https://bun.sh)".to_owned(),
        _ => format!("install {program}"),
    };
    format!("{program} isn't on PATH{declares}: {remedy}")
}

/// Each package manager that isn't on `PATH` though a lockfile governing an extraction with `definition` in the
/// checkout at `root` names it, with how to get it: for the project's directory and each file or directory its inputs
/// name, the nearest JavaScript lockfile at or above it, as a commit's own install chooses them.
pub(crate) fn unavailable_for(root: &Path, definition: &Value) -> Vec<String> {
    fn strings<'a>(value: &'a Value, found: &mut Vec<&'a str>) {
        match value {
            Value::String(text) => found.push(text),
            Value::Array(items) => items.iter().for_each(|item| strings(item, found)),
            Value::Object(fields) => fields.values().for_each(|item| strings(item, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    strings(&definition["inputs"], &mut found);
    let mut directories = vec![crate::project::directory(root)];
    for text in found {
        // A module named with its class (`src/app.module.ts#AppModule`) is its file.
        let path = text.split_once('#').map_or(text, |(file, _)| file);
        let Ok(path) = crate::project::resolve(path) else {
            continue;
        };
        let path = root.join(path);
        if path.is_dir() {
            directories.push(path);
        } else if path.is_file() {
            directories.extend(path.parent().map(Path::to_path_buf));
        }
    }
    let mut missing: Vec<String> = directories.iter().filter_map(|directory| unavailable_in(root, directory)).collect();
    missing.sort();
    missing.dedup();
    missing
}

/// The package manager that installs the packages of the project in `directory` (absolute) of the checkout at
/// `root`, when it isn't on `PATH`: what is missing and how to get it. It is the one the nearest JavaScript lockfile at
/// or above `directory` names. `None` when there is no lockfile or its package manager is on `PATH`.
fn unavailable_in(root: &Path, directory: &Path) -> Option<String> {
    let path = std::env::var_os("PATH");
    let mut current = directory;
    loop {
        if let Some(name) = super::install::LOCKFILES.iter().find(|name| current.join(name).is_file()) {
            let declared = std::fs::read(current.join("package.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                .and_then(|manifest| manifest["packageManager"].as_str().map(str::to_owned));
            let berry = *name == "yarn.lock"
                && declared
                    .as_deref()
                    .and_then(|declared| declared.strip_prefix("yarn@"))
                    .is_some_and(|version| !version.starts_with("1."));
            let program = super::install::command(name, berry).swap_remove(0);
            // As the install, which is trusted, finds it ([`super::trusted`]).
            let found = path.as_deref().is_some_and(|path| super::trusted(&program, path).is_some());
            return (!found).then(|| unavailable(&program, declared.as_deref()));
        }
        if current == root {
            return None;
        }
        current = current.parent().filter(|parent| parent.starts_with(root))?;
    }
}
