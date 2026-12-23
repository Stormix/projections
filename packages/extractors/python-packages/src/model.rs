//! What the manifests and lockfiles say, read into one shape for every
//! manager: locked packages, and the dependencies projects declare.

use serde_json::Value;
use std::collections::BTreeMap;

/// One dependency as a manifest or lockfile records it.
#[derive(Clone, Debug, Default)]
pub struct Dependency {
    /// The normalized package name.
    pub name: String,
    /// The exact version, when the lockfile names which of several locked copies it means (uv).
    pub version: Option<String>,
    /// The requested version specifier as written (`>=1.2,<2`, Poetry's `^1.2`).
    pub specifier: Option<String>,
    /// Extras requested of the target (`httpx[http2]`).
    pub extras: Vec<String>,
    /// The environment marker, recorded but not evaluated.
    pub marker: Option<String>,
    /// The source of the locked copy it means, when the lockfile names one (uv, where one name and version can be
    /// locked from several sources), in the form [`Locked::source`] takes.
    pub source: Option<String>,
    /// That source as the lockfile writes it, credentials and all, when a reader keeps it (uv): only to tell which
    /// locked copy the dependency means (see [`Locked::lockfile_source`]), never written out.
    pub lockfile_source: Option<String>,
}

/// One locked (or, for requirements files, pinned) package.
#[derive(Debug, Default)]
pub struct Locked {
    /// The normalized name.
    pub name: String,
    /// The name as the lockfile writes it.
    pub label: String,
    /// Its locked version; empty when the lockfile records none.
    pub version: String,
    /// Where it comes from: a registry URL, `git+…`, or a local path. The built-in readers store a URL here without
    /// its credentials, before Poetry's or PDM's `@<commit>` is added, so what compares, matches or names copies never
    /// depends on one.
    pub source: Option<String>,
    /// Its source as the lockfile writes it, credentials and all, when a reader keeps it (uv): only to tell which copy
    /// a dependency means, so copies whose sources differ only in their credentials stay apart, never written out.
    pub lockfile_source: Option<String>,
    /// Its own dependencies, installed whenever it is.
    pub dependencies: Vec<Dependency>,
    /// The dependencies each of its extras adds.
    pub extras: BTreeMap<String, Vec<Dependency>>,
    /// The requirements files pinning it, in the order they were read: its evidence, and its dependencies'. Empty for
    /// a lockfile's package, whose evidence is the lockfile.
    pub files: Vec<String>,
}

impl Locked {
    /// Whether this is the copy `dependency` names by its source, if it names one: by the sources as the lockfile
    /// writes them where it keeps those (uv), so copies whose sources differ only in their credentials stay apart.
    pub fn named_by(&self, dependency: &Dependency) -> bool {
        match (&dependency.lockfile_source, &self.lockfile_source) {
            (Some(wanted), Some(locked)) => wanted == locked,
            _ => dependency.source.is_none() || self.source == dependency.source,
        }
    }
}

/// `dependencies`, an extra's `optionalDependencies`, or a dependency group's `devDependencies`.
pub const DEPENDENCIES: &str = "dependencies";
/// An extra's dependencies.
pub const OPTIONAL: &str = "optionalDependencies";
/// A dependency group's dependencies.
pub const DEV: &str = "devDependencies";

/// A dependency a project declares.
#[derive(Clone, Debug)]
pub struct Declaration {
    /// [`DEPENDENCIES`], [`OPTIONAL`] or [`DEV`].
    pub kind: &'static str,
    /// The extra (`optionalDependencies`) or dependency group (`devDependencies`) declaring it.
    pub group: Option<String>,
    /// The requirements file declaring it.
    pub file: Option<String>,
    /// What it depends on.
    pub dependency: Dependency,
    /// The pinned package a requirements file names, as an index into the lockfile's packages; `None` for a range.
    pub pinned: Option<usize>,
    /// Where it is declared, as extraction evidence.
    pub evidence: Value,
}

impl Declaration {
    /// Whether it is a requirements file's range (`name>=1.2`): declared with its specifier, and resolved by no lockfile.
    pub fn declares_range(&self) -> bool {
        self.file.is_some() && self.pinned.is_none()
    }

    /// What it depends on, for a lockfile to resolve: none for a requirements file's range, which points at the package
    /// by its name without a version, even beside a pin of that name, whose environment can differ.
    pub fn resolvable(&self) -> Option<&Dependency> {
        (!self.declares_range()).then_some(&self.dependency)
    }

    /// Whether `lockfile` leaves it unresolved when no locked package is its target: a lockfile was read, and it isn't
    /// a requirements file's range, which nothing resolves without one.
    pub fn unresolved_in(&self, lockfile: Option<&Lockfile>) -> bool {
        lockfile.is_some() && !self.declares_range()
    }
}

/// A lockfile, or the requirements files standing in for one.
#[derive(Default)]
pub struct Lockfile {
    /// The lockfile's path, or the first requirements file's.
    pub path: String,
    /// The lockfile's format version, as it records it.
    pub version: Option<Value>,
    /// Every locked (or pinned) package.
    pub packages: Vec<Locked>,
    /// What the lockfile records each project it locks declaring (uv), by normalized project name.
    pub projects: BTreeMap<String, Vec<Declaration>>,
    /// What the lockfile records the root declaring when the root has no name: a virtual uv workspace
    /// root's dependency groups, or a requirements file's direct requirements.
    pub root: Vec<Declaration>,
    /// Requirement lines that aren't in the graph, `[file, line]`.
    pub skipped: Vec<Value>,
}
