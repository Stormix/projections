//! The build need rule ([`super::imports::needed`]) for a tsconfig's `compilerOptions.types`: the compiler includes
//! each entry by name and fails the whole program (TS2688) on one it can't find, imported or not. An entry is looked up
//! as a package in `node_modules`, `@types/<entry>` first ([`type_packages`]), never through `compilerOptions.paths`;
//! with `typeRoots` set, only under those directories (a `node_modules` one, or one holding a directory per entry). Like an import, one that reaches only a
//! package's build output that no revision has needs that package built. `typeRoots` alone needs nothing: the compiler
//! skips a directory that isn't there.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::imports::{Reached, Reader, TypesEntry, Workspace, split};
use super::tsconfig::{Tsconfig, join};

/// The directory installed packages are in.
const INSTALLED: &str = "node_modules";

/// What an entry's own declaration file under a type root ends with.
const DECLARATION: &str = ".d.ts";

/// The file in an entry's directory under a type root the compiler reads when its manifest names none.
const INDEX: &str = "index.d.ts";

/// The scope the compiler looks up type packages in first, as `@types/<entry>`.
const TYPES_SCOPE: &str = "@types";

/// Where looking up a `compilerOptions.types` entry in one place leads.
enum Lookup<'a> {
    /// To a committed file, or a package an install provides: it resolves at every revision, and the compiler stops.
    Resolved,
    /// Only to build output of the repository's package `name`: `target`, the first file, which the working tree may
    /// have built (`local`).
    Unbuilt { name: &'a str, target: String, local: bool },
    /// Neither: not one of the repository's packages, or nothing there.
    Elsewhere,
}

/// Of `dependencies` (the repository's packages a package depends on, by name), each a `compilerOptions.types` entry of
/// `config` reaches only through build output no revision has (none of it among `listed`), with what it reaches. None
/// for Node, which never reads them: only the compiler (`reader`) fails the whole program on one it can't find.
pub(super) fn unbuilt<'a>(
    project: &Path,
    listed: &BTreeSet<&str>,
    dependencies: &BTreeMap<&'a str, &Workspace>,
    config: &Tsconfig,
    reader: Reader,
) -> Vec<(&'a str, Reached)> {
    let Some(types) = config.types.as_ref().filter(|_| reader == Reader::Compiler) else {
        return Vec::new();
    };
    types
        .entries
        .iter()
        .filter_map(|entry| {
            let lookup = match &config.type_roots {
                Some(roots) => under_roots(project, listed, dependencies, roots, entry),
                None => installed(project, listed, dependencies, entry),
            };
            let Lookup::Unbuilt { name, target, local } = lookup else {
                return None;
            };
            let entry = Some(TypesEntry {
                tsconfig: types.tsconfig.clone(),
                entry: entry.clone(),
            });
            Some((name, Reached { target, local, entry }))
        })
        .collect()
}

/// The packages, with their subpaths, the compiler looks a `compilerOptions.types` entry up as in `node_modules`, in
/// order: `@types/<entry>` (a scoped name mangled: `@acme/types` is `@types/acme__types`), then the entry itself.
pub(super) fn type_packages(entry: &str) -> [String; 2] {
    [format!("{TYPES_SCOPE}/{}", mangled(entry)), entry.to_owned()]
}

/// A scoped package name as `@types` names it: `@acme/types/globals` is `acme__types/globals`, its first `/` replaced.
fn mangled(entry: &str) -> String {
    match entry.strip_prefix('@').and_then(|scoped| scoped.split_once('/')) {
        Some((scope, rest)) => format!("{scope}__{rest}"),
        None => entry.to_owned(),
    }
}

/// Where an `entry` looked up as an installed package leads ([`type_packages`]): to the first of `dependencies` it
/// names, and its files, as an import of it does.
fn installed<'a>(project: &Path, listed: &BTreeSet<&str>, dependencies: &BTreeMap<&'a str, &Workspace>, entry: &str) -> Lookup<'a> {
    type_packages(entry)
        .iter()
        .map(|name| package(project, listed, dependencies, name))
        .find(|lookup| !matches!(lookup, Lookup::Elsewhere))
        .unwrap_or(Lookup::Elsewhere)
}

/// Where `specifier` (`@acme/types/globals`) leads when it names one of `dependencies`: to its files, as an import of
/// it does.
fn package<'a>(project: &Path, listed: &BTreeSet<&str>, dependencies: &BTreeMap<&'a str, &Workspace>, specifier: &str) -> Lookup<'a> {
    let (name, subpath) = split(specifier);
    let Some((name, package)) = dependencies.get_key_value(name) else {
        return Lookup::Elsewhere;
    };
    reached(project, listed, name, package, &subpath)
}

/// Where `subpath` of the package `name` leads: to a committed file, else to its build output.
fn reached<'a>(project: &Path, listed: &BTreeSet<&str>, name: &'a str, package: &Workspace, subpath: &str) -> Lookup<'a> {
    let (targets, reached) = Reader::Compiler.reached(package, subpath);
    let Some(first) = targets.first() else {
        return Lookup::Elsewhere;
    };
    if reached.iter().any(|file| listed.contains(file.as_str())) {
        Lookup::Resolved
    } else {
        Lookup::Unbuilt {
            name,
            target: first.clone(),
            local: reached.iter().any(|file| project.join(file).is_file()),
        }
    }
}

/// Where an `entry` looked up under each of `roots` in turn leads, stopping where it resolves as the compiler does: at
/// a committed file, or at a `node_modules` root where a package that isn't one of `dependencies` is installed (an
/// install provides it at every revision). Else to the first that is build output of one of them: under a `node_modules` root, or where one's entry point
/// is built.
fn under_roots<'a>(
    project: &Path,
    listed: &BTreeSet<&str>,
    dependencies: &BTreeMap<&'a str, &Workspace>,
    roots: &[String],
    entry: &str,
) -> Lookup<'a> {
    let mut first = Lookup::Elsewhere;
    for root in roots {
        let lookup = match installed_name(root, entry) {
            Some(name) if dependencies.contains_key(split(&name).0) => package(project, listed, dependencies, &name),
            // Another package resolves there when it is installed, as the working tree shows.
            Some(name) if installed_under(project, root, &name) => Lookup::Resolved,
            Some(_) => Lookup::Elsewhere,
            None => under_root(project, listed, dependencies, root, entry),
        };
        match lookup {
            Lookup::Resolved => return Lookup::Resolved,
            Lookup::Unbuilt { .. } if matches!(first, Lookup::Elsewhere) => first = lookup,
            Lookup::Unbuilt { .. } | Lookup::Elsewhere => {}
        }
    }
    first
}

/// Where an `entry` looked up under the directory `root` leads, trying what the compiler does in order: its own
/// `.d.ts`, then its directory as a package (what its manifest names, else its `index.d.ts`). Only an entry point one of
/// `dependencies` declares there is its build output: anything else isn't the repository's to build.
fn under_root<'a>(
    project: &Path,
    listed: &BTreeSet<&str>,
    dependencies: &BTreeMap<&'a str, &Workspace>,
    root: &str,
    entry: &str,
) -> Lookup<'a> {
    let (Some(own), Some(directory)) = (join(root, &format!("{entry}{DECLARATION}")), join(root, entry)) else {
        return Lookup::Elsewhere;
    };
    if listed.contains(own.as_str()) {
        return Lookup::Resolved;
    }
    // A package of the repository there resolves as its manifest says, which a committed manifest doesn't prove.
    if let Some((name, package)) = dependencies.iter().find(|(_, package)| package.directory == directory) {
        return reached(project, listed, name, package, ".");
    }
    let index = format!("{directory}/{INDEX}");
    // A committed manifest of another package is taken to name committed declarations.
    if [&index, &format!("{directory}/package.json")]
        .iter()
        .any(|file| listed.contains(file.as_str()))
    {
        return Lookup::Resolved;
    }
    let declared = |target: &String| match target.split_once('*') {
        // A pattern's target: any file it matches.
        Some((before, after)) => own.starts_with(before) && own.ends_with(after),
        None => *target == own || target.starts_with(&format!("{directory}/")),
    };
    let Some((name, target)) = dependencies
        .iter()
        .find_map(|(name, package)| Some((*name, package.entry_points().find(|target| declared(target))?)))
    else {
        return Lookup::Elsewhere;
    };
    let target = if target.contains('*') { own } else { target };
    if listed.contains(target.as_str()) {
        Lookup::Resolved
    } else {
        Lookup::Unbuilt {
            name,
            local: project.join(&target).is_file(),
            target,
        }
    }
}

/// Whether the package `name` is installed in the working tree under the `node_modules` root `root` (its directory there:
/// without the scope a scope root already is).
fn installed_under(project: &Path, root: &str, name: &str) -> bool {
    let scoped = root.rsplit('/').next().is_some_and(|last| last.starts_with('@'));
    let relative = if scoped {
        name.split_once('/').map_or(name, |(_, rest)| rest)
    } else {
        name
    };
    project.join(root).join(relative).is_dir()
}

/// The package name an entry is under a `node_modules` root (`node_modules`, or a scope in one: `node_modules/@acme`,
/// where the compiler mangles a scoped entry under `@types`).
fn installed_name(root: &str, entry: &str) -> Option<String> {
    let (parent, last) = root.rsplit_once('/').unwrap_or(("", root));
    if last == INSTALLED {
        Some(entry.to_owned())
    } else if last == TYPES_SCOPE && parent.rsplit('/').next() == Some(INSTALLED) {
        Some(format!("{last}/{}", mangled(entry)))
    } else if last.starts_with('@') && parent.rsplit('/').next() == Some(INSTALLED) {
        Some(format!("{last}/{entry}"))
    } else {
        None
    }
}

/// What a need for `name`'s build, which `entry` reaches at its build output `target`, says: `about` it (that the
/// working tree has it built, the toolchain its build needs), and where the `package` is.
pub(super) fn message(entry: &TypesEntry, name: &str, target: &str, about: &str, package: &str) -> String {
    let TypesEntry { tsconfig, entry } = entry;
    format!(
        "compilerOptions.types in {tsconfig} names {entry}, of {name}, a package of this repository whose type definitions aren't committed ({target} is build output{about}): every revision a sweep or comparison reads needs {package} built first, so declare a prepare step that builds it in {}, which runs in each revision's workspace (with --trust); compilerOptions.paths doesn't map a types entry",
        super::imports::environment_file()
    )
}
