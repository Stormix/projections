//! The runner's own install of a commit's Node packages. When the repository
//! declares no prepare steps, a trusted extractor that reads the project's
//! installed Node packages examines a commit in a workspace, and a JavaScript
//! lockfile governing the project differs from the working tree's, the
//! workspace installs that commit's packages with scripts disabled before the
//! extractor runs. Each install is a prepare step recorded in the workspace, so
//! it runs again only when its lockfile changes. A lockfile that matches the
//! working tree's borrows the working tree's installation instead.

use std::collections::BTreeSet;
use std::path::Path;

use serde_json::Value;

use super::{Runner, revision::Revision};
use crate::environment::{Environment, Step};

/// JavaScript lockfiles, in the order one is chosen when a directory holds
/// several. npm reads `npm-shrinkwrap.json` in preference to `package-lock.json`.
pub(crate) const LOCKFILES: [&str; 6] = [
    "bun.lock",
    "bun.lockb",
    "pnpm-lock.yaml",
    "yarn.lock",
    "npm-shrinkwrap.json",
    "package-lock.json",
];

/// Programs that run a custom extractor on the project's Node packages.
const NODE_PROGRAMS: [&str; 6] = ["node", "npx", "tsx", "ts-node", "bun", "bunx"];

/// What an install receives besides the variables every prepare step does:
/// package managers' registries, caches and certificates.
const VARIABLES: [&str; 14] = [
    "NPM_CONFIG_REGISTRY",
    "npm_config_registry",
    "NPM_CONFIG_USERCONFIG",
    "npm_config_userconfig",
    "NPM_CONFIG_CACHE",
    "npm_config_cache",
    "YARN_REGISTRY",
    "YARN_NPM_REGISTRY_SERVER",
    "YARN_CACHE_FOLDER",
    "PNPM_HOME",
    "BUN_INSTALL",
    "BUN_INSTALL_CACHE_DIR",
    "COREPACK_HOME",
    "NODE_EXTRA_CA_CERTS",
];

/// The longest an install may run: fifteen minutes.
const TIMEOUT_MS: u64 = 900_000;

/// The installs a commit needs: one prepare step per lockfile that governs
/// the project, and the ones among them that differ from the working tree's.
pub(super) struct Install {
    pub(super) environment: Environment,
    /// Each step's lockfile, in step order.
    lockfiles: Vec<String>,
    /// The `packageManager` each step's `package.json` declares (`yarn@4.5.0`), in step order.
    declared: Vec<Option<String>>,
    pub(super) differing: Vec<String>,
}

impl Install {
    /// The commands it runs, each with its lockfile: `npm ci --ignore-scripts … (package-lock.json)`.
    pub(super) fn commands(&self) -> String {
        self.environment
            .prepare
            .iter()
            .zip(&self.lockfiles)
            .map(|(step, lockfile)| format!("{} ({lockfile})", step.run.join(" ")))
            .collect::<Vec<_>>()
            .join("; ")
    }

    /// Records the last install that ran (its `outcomes` say so) in the leased workspace whose prepare runs `records`
    /// holds, once they all succeeded ([`super::lending::retained`]). Only the last: one that ran after another may
    /// have rewritten what the earlier installed (a root workspace install, a nested package's `node_modules`), as
    /// running any step forgets what was recorded before it.
    pub(super) fn record(
        &self,
        examined: &Revision,
        outcomes: &[Value],
        records: Option<&crate::environment::Records>,
    ) -> anyhow::Result<()> {
        super::lending::retained::installed(records, self.recorded(examined, outcomes).as_slice())
    }

    /// The directory of the last step that ran, with the lockfile and the blob `examined` holds of it.
    fn recorded(&self, examined: &Revision, outcomes: &[Value]) -> Option<super::lending::retained::Install> {
        let ran = |step: &Step| {
            outcomes
                .iter()
                .any(|outcome| outcome["id"] == step.id.as_str() && outcome["status"] == "succeeded")
        };
        let (step, lockfile) = self.environment.prepare.iter().zip(&self.lockfiles).rfind(|(step, _)| ran(step))?;
        let (_, blob) = examined.entries.get(lockfile)?;
        Some(super::lending::retained::Install {
            directory: if step.directory == "." {
                String::new()
            } else {
                step.directory.clone()
            },
            lockfile: lockfile.clone(),
            blob: blob.clone()?,
        })
    }

    /// Whether any step would run: one whose last run in `records` isn't current for its key in `keys`. A workspace
    /// that already holds the commit's install runs none, so it needs no network.
    pub(super) fn due(&self, keys: &std::collections::BTreeMap<String, String>, records: &crate::environment::Records) -> bool {
        let recorded = records.load();
        self.environment
            .prepare
            .iter()
            .any(|step| !crate::environment::current(&recorded["steps"][&step.id], &keys[&step.id]))
    }

    /// The first package manager a step runs that isn't on `path` (the search path installs run with): what is
    /// missing and how to get it, said the same way wherever it is missing.
    /// Only a step that will run needs its package manager: the first due one (whose last run in `records` isn't
    /// current for its key in `keys`) and every step after it, which runs after it.
    pub(super) fn unavailable(
        &self,
        path: Option<&std::ffi::OsStr>,
        keys: &std::collections::BTreeMap<String, String>,
        records: &crate::environment::Records,
    ) -> Option<String> {
        let recorded = records.load();
        let due = |step: &Step| !crate::environment::current(&recorded["steps"][&step.id], &keys[&step.id]);
        self.environment
            .prepare
            .iter()
            .zip(&self.declared)
            .skip_while(|(step, _)| !due(step))
            // Found as the step's run, which is trusted, finds it ([`super::trusted`]).
            .find(|(step, _)| path.is_none_or(|path| super::trusted(&step.run[0], path).is_none()))
            .map(|(step, declared)| {
                let program = Path::new(&step.run[0])
                    .file_stem()
                    .and_then(|name| name.to_str())
                    .unwrap_or(&step.run[0]);
                super::install_report::unavailable(program, declared.as_deref())
            })
    }
}

/// Whether `definition`'s extractor reads the project's installed Node
/// packages: a built-in that uses the project's TypeScript, or a custom
/// command that Node or Bun runs.
pub(crate) fn reads_node_packages(definition: &Value) -> bool {
    match &definition["extractor"] {
        Value::String(id) => crate::extractors::reads_node_packages(id),
        extractor => extractor["command"][0].as_str().is_some_and(|program| {
            Path::new(program)
                .file_stem()
                .and_then(|name| name.to_str())
                .is_some_and(|name| NODE_PROGRAMS.contains(&name))
        }),
    }
}

/// The command that installs `lockfile`'s packages with scripts disabled.
/// Yarn 2 and later (a `.yarnrc.yml` beside the lockfile) take other flags.
pub(super) fn command(lockfile: &str, berry: bool) -> Vec<String> {
    let name = lockfile.rsplit('/').next().unwrap_or(lockfile);
    let argv: &[&str] = match name {
        "bun.lock" | "bun.lockb" => &["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
        "pnpm-lock.yaml" => &["pnpm", "install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"],
        "yarn.lock" if berry => &["yarn", "install", "--immutable", "--mode=skip-build"],
        "yarn.lock" => &[
            "yarn",
            "install",
            "--frozen-lockfile",
            "--ignore-scripts",
            "--prefer-offline",
            "--non-interactive",
        ],
        _ => &["npm", "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"],
    };
    argv.iter().map(|part| (*part).to_owned()).collect()
}

/// `directory` (repository-relative) and each directory above it, up to the root (`""`).
fn ancestors(directory: &str) -> impl Iterator<Item = &str> {
    let mut next = Some(directory.trim_end_matches('/'));
    std::iter::from_fn(move || {
        let current = next?;
        next = (!current.is_empty()).then(|| current.rsplit_once('/').map_or("", |(parent, _)| parent));
        Some(current)
    })
}

fn joined(directory: &str, name: &str) -> String {
    if directory.is_empty() {
        name.to_owned()
    } else {
        format!("{directory}/{name}")
    }
}

/// The directories whose packages an extraction of `examined` reads: the
/// project's, and those of the files and directories its inputs name.
fn directories(examined: &Revision, definition: &Value) -> BTreeSet<String> {
    fn strings<'a>(value: &'a Value, found: &mut Vec<&'a str>) {
        match value {
            Value::String(text) => found.push(text),
            Value::Array(items) => items.iter().for_each(|item| strings(item, found)),
            Value::Object(fields) => fields.values().for_each(|item| strings(item, found)),
            _ => {}
        }
    }
    let mut directories = BTreeSet::from([crate::project::prefix().trim_end_matches('/').to_owned()]);
    let mut found = Vec::new();
    strings(&definition["inputs"], &mut found);
    for text in found {
        let Ok(mut path) = crate::project::resolve(text) else {
            continue;
        };
        // A module named with its class (`nestjs-di`'s `src/app.module.ts#AppModule`).
        if !examined.entries.contains_key(&path)
            && let Some((file, _)) = text.rsplit_once('#')
            && let Ok(file) = crate::project::resolve(file)
            && examined.entries.contains_key(&file)
        {
            path = file;
        }
        if path.is_empty() {
            continue;
        }
        if examined.entries.contains_key(&path) {
            directories.insert(path.rsplit_once('/').map_or("", |(parent, _)| parent).to_owned());
        } else {
            let inside = format!("{path}/");
            let index = examined.files.partition_point(|file| file.as_str() < inside.as_str());
            if examined.files.get(index).is_some_and(|file| file.starts_with(&inside)) {
                directories.insert(path);
            }
        }
    }
    directories
}

/// The lockfiles that govern an extraction of `examined`: for each directory
/// it reads, the nearest JavaScript lockfile at or above it.
fn governing(examined: &Revision, definition: &Value) -> Vec<String> {
    let mut lockfiles = BTreeSet::new();
    for directory in directories(examined, definition) {
        let nearest = ancestors(&directory).find_map(|directory| {
            LOCKFILES
                .iter()
                .map(|name| joined(directory, name))
                .find(|path| examined.entries.contains_key(path))
        });
        lockfiles.extend(nearest);
    }
    lockfiles.into_iter().collect()
}

/// A prepare step ID for the install in `directory`, unique among `taken`.
fn step_id(directory: &str, taken: &mut BTreeSet<String>) -> String {
    let base: String = if directory.is_empty() {
        "node-install".into()
    } else {
        let safe: String = directory
            .chars()
            .map(|character| {
                if character.is_ascii_alphanumeric() || "._-".contains(character) {
                    character
                } else {
                    '-'
                }
            })
            .collect();
        format!("node-install-{safe}").chars().take(90).collect()
    };
    let mut id = base.clone();
    let mut number = 2;
    while !taken.insert(id.clone()) {
        id = format!("{base}-{number}");
        number += 1;
    }
    id
}

impl Runner {
    /// Records that `failure`'s commit couldn't install its own Node packages, for the command to say once.
    pub(super) fn install_failed(&self, failure: super::InstallFailure) {
        self.install_failures
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .push(failure);
    }

    /// The install an extraction of `examined` with `definition` needs before
    /// it can read the project's Node packages, given the lockfiles that
    /// differ from the working tree's: none unless its extractor reads them
    /// and a lockfile governing it is among those that differ.
    pub(super) fn node_install(&self, examined: &Revision, definition: &Value, differing: &[String]) -> Option<Install> {
        if !reads_node_packages(definition) {
            return None;
        }
        // Only those that concern it ([`super::borrowing`]): a renderer's beside what it reads is Projections' own.
        let reads = super::borrowing::Reads::of(definition);
        let mut lockfiles = governing(examined, definition);
        lockfiles.retain(|lockfile| reads.concerns(lockfile));
        let changed: Vec<String> = lockfiles.iter().filter(|path| differing.contains(path)).cloned().collect();
        if changed.is_empty() {
            return None;
        }
        let mut taken = BTreeSet::new();
        let declared = lockfiles
            .iter()
            .map(|lockfile| self.declared_manager(examined, lockfile.rsplit_once('/').map_or("", |(parent, _)| parent)))
            .collect();
        let prepare = lockfiles
            .iter()
            .map(|lockfile| {
                let directory = lockfile.rsplit_once('/').map_or("", |(parent, _)| parent);
                let berry = lockfile.ends_with("yarn.lock") && self.yarn_berry(examined, directory, lockfile);
                // A bare package manager (`npm`, a `.cmd` shim on Windows) is found as the step runs.
                let run = command(lockfile, berry);
                Step {
                    id: step_id(directory, &mut taken),
                    run,
                    // Keys are globs; the lockfile's path is literal.
                    key: vec![globset::escape(lockfile)],
                    directory: if directory.is_empty() { ".".into() } else { directory.to_owned() },
                    environment: VARIABLES.iter().map(|name| (*name).to_owned()).collect(),
                    timeout_ms: TIMEOUT_MS,
                }
            })
            .collect();
        Some(Install {
            environment: Environment {
                path: "the runner's install of the commit's Node packages".into(),
                prepare,
                toolchain: Vec::new(),
                strategy: None,
                devcontainer: None,
            },
            lockfiles,
            declared,
            differing: changed,
        })
    }

    /// The `packageManager` the `package.json` in `directory` declares (`yarn@4.5.0`), if any.
    fn declared_manager(&self, examined: &Revision, directory: &str) -> Option<String> {
        let manifest = joined(directory, "package.json");
        examined
            .entries
            .contains_key(&manifest)
            .then(|| self.read_file(examined, &manifest, 16 * 1024 * 1024).ok())
            .flatten()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .and_then(|manifest| manifest["packageManager"].as_str().map(str::to_owned))
    }

    /// Whether the `yarn.lock` in `directory` is Yarn 2 or later's: by the
    /// lockfile's format, else by the `packageManager` its `package.json`
    /// declares, else by a `.yarnrc.yml` beside it.
    fn yarn_berry(&self, examined: &Revision, directory: &str, lockfile: &str) -> bool {
        if let Ok(bytes) = self.read_file(examined, lockfile, 256 * 1024 * 1024) {
            return String::from_utf8_lossy(&bytes).lines().any(|line| line.starts_with("__metadata:"));
        }
        match self
            .declared_manager(examined, directory)
            .as_deref()
            .and_then(|value| value.strip_prefix("yarn@"))
        {
            Some(version) => !version.starts_with("1."),
            None => examined.entries.contains_key(&joined(directory, ".yarnrc.yml")),
        }
    }
}

#[cfg(test)]
mod tests;
