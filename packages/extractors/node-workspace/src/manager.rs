//! Which package manager's rules apply, and which lockfile it reads.

use anyhow::Result;
use projections_extractor_sdk::{Diagnostic, fail, text};
use serde_json::Value;
use std::collections::BTreeSet;

/// The lockfiles a workspace root may hold, in the order they are listed.
pub(crate) const LOCKFILES: [&str; 6] = [
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
];

/// Bun's binary lockfile, which Bun before 1.2 wrote and which isn't read.
pub(crate) const BUN_BINARY: &str = "bun.lockb";

/// The package manager whose rules select workspaces and resolve versions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Manager {
    Npm,
    Pnpm,
    YarnClassic,
    YarnBerry,
    Bun,
}

impl Manager {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Npm => "npm",
            Self::Pnpm => "pnpm",
            Self::YarnClassic => "yarn-classic",
            Self::YarnBerry => "yarn-berry",
            Self::Bun => "bun",
        }
    }

    /// The program that installs with it, as its failures name it: `yarn` for both Yarns.
    pub(crate) fn program(self) -> &'static str {
        match self {
            Self::YarnClassic | Self::YarnBerry => "yarn",
            other => other.name(),
        }
    }

    /// Whether a `workspace:<name>@<range>` dependency installs the workspace package `<name>` under the dependency's
    /// own key, as pnpm and Bun read it. Yarn refuses it (`Workspace not found`), and npm has no `workspace:` protocol.
    pub(crate) fn workspace_aliases(self) -> bool {
        matches!(self, Self::Pnpm | Self::Bun)
    }

    /// The lockfile this manager reads among those present.
    pub(crate) fn lockfile<'a>(self, lockfiles: &[&'a str]) -> Option<&'a str> {
        match self {
            Self::Npm => lockfiles
                .iter()
                .find(|n| **n == "npm-shrinkwrap.json")
                .or_else(|| lockfiles.iter().find(|n| **n == "package-lock.json")),
            Self::Pnpm => lockfiles.iter().find(|n| **n == "pnpm-lock.yaml"),
            Self::YarnClassic | Self::YarnBerry => lockfiles.iter().find(|n| **n == "yarn.lock"),
            Self::Bun => lockfiles.iter().find(|n| **n == "bun.lock"),
        }
        .copied()
    }
}

/// The manager `requested` (`inputs.packageManager`) names, else package.json
/// `packageManager`, else the one whose lockfile is present.
pub(crate) fn detect(
    requested: Option<&str>,
    manifest: &Value,
    lockfiles: &[&str],
    read_text: &dyn Fn(&str) -> Result<Option<String>>,
) -> Result<Manager> {
    if ambiguous(requested, manifest, lockfiles) {
        return Err(fail(
            "Lockfiles for several package managers are present: set packageManager in package.json, or inputs.packageManager",
            Some(Diagnostic::new(format!("The lockfiles present are {}", lockfiles.join(", ")))),
        ));
    }
    let named = |name: &str, version: Option<&str>| named(name, version, lockfiles, read_text);
    if let Some(requested) = requested {
        return named(requested, None);
    }
    if let Some(value) = manifest.get("packageManager").filter(|v| !v.is_null()) {
        let field = text(value, "package.json packageManager").map_err(|error| {
            fail(
                "package.json's packageManager isn't a package manager: set it to one, such as pnpm@9.1.0",
                Some(Diagnostic::new(format!("{error:#}"))),
            )
        })?;
        let (name, version) = field.split_once('@').unwrap_or((field, ""));
        return named(name, Some(version).filter(|v| !v.is_empty()));
    }
    let managers = managers(lockfiles);
    match managers.first() {
        Some(name) => named(name, None),
        None if read_text("pnpm-workspace.yaml")?.is_some() => Ok(Manager::Pnpm),
        None => Ok(Manager::Npm),
    }
}

/// Whether selection needs a package manager because lockfiles name more than one and neither input names one.
pub(crate) fn ambiguous(requested: Option<&str>, manifest: &Value, lockfiles: &[&str]) -> bool {
    requested.is_none() && manifest.get("packageManager").is_none_or(Value::is_null) && managers(lockfiles).len() > 1
}

fn managers<'a>(lockfiles: &[&'a str]) -> BTreeSet<&'a str> {
    lockfiles
        .iter()
        .map(|name| match *name {
            "pnpm-lock.yaml" => "pnpm",
            "yarn.lock" => "yarn",
            "bun.lock" | "bun.lockb" => "bun",
            _ => "npm",
        })
        .collect()
}

fn named(name: &str, version: Option<&str>, lockfiles: &[&str], read_text: &dyn Fn(&str) -> Result<Option<String>>) -> Result<Manager> {
    match name {
        "npm" => Ok(Manager::Npm),
        "pnpm" => Ok(Manager::Pnpm),
        "yarn" => yarn(version, lockfiles, read_text),
        "bun" => Ok(Manager::Bun),
        other => Err(fail(
            "The package manager isn't one this extractor reads: it reads npm, pnpm, yarn and bun",
            Some(Diagnostic::new(format!(
                "Unsupported package manager {other}; expected npm, pnpm, yarn or bun"
            ))),
        )),
    }
}

/// Yarn classic or Berry: by the lockfile's format, else by the declared version.
fn yarn(version: Option<&str>, lockfiles: &[&str], read_text: &dyn Fn(&str) -> Result<Option<String>>) -> Result<Manager> {
    if lockfiles.contains(&"yarn.lock") {
        let lock = read_text("yarn.lock")?.unwrap_or_default();
        return Ok(if lock.lines().any(|l| l.starts_with("__metadata:")) {
            Manager::YarnBerry
        } else {
            Manager::YarnClassic
        });
    }
    Ok(match version.and_then(|v| v.split('.').next()) {
        Some("1") | None => Manager::YarnClassic,
        Some(_) => Manager::YarnBerry,
    })
}
