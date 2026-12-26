//! The build needs of one application's package, for a proposal that reads one rather than every package of the
//! repository as `typescript-public-api` does: a NestJS application's, by the build need rule
//! ([`super::imports::needed`]) a script Node runs as it is shares ([`super::scripts`]). And, by the same rule, whether
//! what a failed extraction couldn't find is a package's build output ([`unbuilt_output`]), so its failure says it
//! needs a build rather than an install.

use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

use super::reader::Reader;
use super::tsconfig;
use crate::explore::constants::{MAX_MANIFEST_BYTES, MOST_MANIFESTS_READ};

/// The directory installed packages are in, whose manifests aren't the repository's packages.
pub(super) const INSTALLED: &str = "node_modules";

/// The build needs of the one package in `directory` of the project at `project`, read with `tsconfig`, for what it
/// `imports`: each reader with the specifiers it follows (a NestJS application's, by module system). The repository's
/// packages are found from the manifests among `files`, and `tracked` lists every committed file.
pub(in crate::explore) fn unbuilt_package(
    project: &Path,
    files: &[String],
    tracked: &[String],
    directory: &str,
    tsconfig: Option<&str>,
    imports: &[(Reader, Vec<String>)],
) -> Vec<Value> {
    let path = tsconfig::join(directory, "package.json").unwrap_or_else(|| "package.json".to_owned());
    let Some(manifest) = super::json_text(&project.join(&path)).and_then(|text| serde_json::from_str::<Value>(&text).ok()) else {
        return Vec::new();
    };
    let manifests: Vec<&String> = files
        .iter()
        .filter(|file| file.rsplit('/').next() == Some("package.json"))
        .collect();
    let workspace = super::imports::workspace_packages(project, &manifests);
    let listed: BTreeSet<&str> = tracked.iter().map(String::as_str).collect();
    let config = tsconfig
        .and_then(|path| tsconfig::Tsconfig::read(project, path))
        .unwrap_or_default();
    let mut needs: Vec<super::imports::Need> = Vec::new();
    for (reader, imported) in imports {
        for need in super::imports::needed(project, &listed, &workspace, &manifest, &config, imported, (*reader).into()) {
            if !needs.iter().any(|known| known.name() == need.name()) {
                needs.push(need);
            }
        }
    }
    super::imports::unbuilt(needs, tsconfig)
}

/// What a failed extraction said it couldn't find.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Missing<'a> {
    /// A `compilerOptions.types` entry the compiler couldn't find (TS2688: `@acme/types/globals`), looked up as it
    /// looks one up ([`super::types_entries::type_packages`]).
    TypesEntry(&'a str),
    /// A module the compiler couldn't resolve (TS2307: `@acme/core`).
    Module(&'a str),
    /// A file that isn't there, project-relative (`packages/core/dist/index.js`, or one in an installed package's
    /// directory: `node_modules/@acme/core/dist/index.js`).
    File(&'a str),
}

/// A package of the repository whose build output a failed extraction couldn't find, all as its manifest says (never
/// a path the failure quoted, `.decisions/0034`): its name, its directory, and the output: an entry point, or the
/// directory its entry points are built in.
#[derive(Debug)]
pub(crate) struct UnbuiltOutput {
    name: String,
    directory: String,
    output: String,
}

impl UnbuiltOutput {
    /// What it means for the failure, in place of what installing packages would do: it needs a build, which only a
    /// prepare step makes in each revision's workspace.
    pub(crate) fn note(&self) -> String {
        let Self { name, directory, output } = self;
        let package = if directory.is_empty() { "it" } else { directory.as_str() };
        format!(
            "{output} is build output of {name}, a package of this repository, and isn't built here: no install makes it, so declare a prepare step that builds {package} in {}, which runs in each revision's workspace (with --trust).",
            super::imports::environment_file()
        )
    }
}

/// The first of `missing` that is build output of one of the repository's packages that isn't there, in the revision
/// checked out at `project` whose own files are `files` (project-relative): what the build need rule
/// ([`super::imports::needed`]) says a revision needs built. A types entry or module names a package whose files it
/// reaches, as the compiler resolves it, aren't there (named by the first); a file lies in a directory where a package's
/// build puts an entry point it declares and that the revision doesn't track (named by that directory). Manifests are read only as regular files inside the
/// checkout, never through a link, at most [`MOST_MANIFESTS_READ`] of [`MAX_MANIFEST_BYTES`] each.
pub(crate) fn unbuilt_output(project: &Path, files: &[String], missing: &[Missing<'_>]) -> Option<UnbuiltOutput> {
    let manifests: Vec<&String> = files
        .iter()
        .filter(|file| file.rsplit('/').next() == Some("package.json") && !file.split('/').any(|part| part == INSTALLED))
        .take(MOST_MANIFESTS_READ)
        .collect();
    let workspace = super::imports::read_workspace(&manifests, |manifest| {
        let text = crate::explore::files::whole(project, manifest, MAX_MANIFEST_BYTES)?;
        Some(projections_extractor_sdk::without_bom(&text).to_owned())
    });
    let listed: BTreeSet<&str> = files.iter().map(String::as_str).collect();
    let there = |file: &String| project.join(file).is_file();
    let unbuilt = |specifier: &str| {
        let (name, subpath) = super::imports::split(specifier);
        let package = workspace.get(name)?;
        let (targets, reached) = Reader::Compiler.reached(package, &subpath);
        let first = targets.first()?;
        Some((!reached.iter().any(there)).then(|| UnbuiltOutput {
            name: name.to_owned(),
            directory: package.directory.clone(),
            output: first.clone(),
        }))
    };
    missing.iter().find_map(|missing| match missing {
        // The first of the packages it names that the repository has decides.
        Missing::TypesEntry(entry) => super::types_entries::type_packages(entry)
            .iter()
            .find_map(|name| unbuilt(name))
            .flatten(),
        Missing::Module(specifier) => unbuilt(specifier).flatten(),
        Missing::File(file) => {
            let file = installed_file(&workspace, file).unwrap_or_else(|| (*file).to_owned());
            if project.join(&file).exists() {
                return None;
            }
            let (name, package) = workspace
                .iter()
                .filter(|(_, package)| package.directory.is_empty() || file.starts_with(&format!("{}/", package.directory)))
                .max_by_key(|(_, package)| package.directory.len())?;
            builds(&listed, package, &file).map(|output| UnbuiltOutput {
                name: name.clone(),
                directory: package.directory.clone(),
                output,
            })
        }
    })
}

/// The directory, when `file` (which isn't there) is in one, where `package` builds an entry point it declares, its
/// types or what Node loads (`dist`, for `./dist/index.d.ts`), never the package's own and only one the revision tracks
/// nothing in (none of `listed`).
fn builds(listed: &BTreeSet<&str>, package: &super::imports::Workspace, file: &str) -> Option<String> {
    package.entry_points().find_map(|target| {
        // A pattern's targets are a directory's files: the part before its `*` says which.
        let fixed = target.split('*').next().unwrap_or_default();
        let directory = format!("{}/", tsconfig::parent(fixed));
        let tracked = listed
            .range(directory.as_str()..)
            .next()
            .is_some_and(|tracked| tracked.starts_with(&directory));
        let output = directory != format!("{}/", package.directory) && !tracked && file.starts_with(&directory);
        output.then(|| directory.trim_end_matches('/').to_owned())
    })
}

/// `file` in an installed package's directory (`node_modules/@acme/core/dist/index.js`) as the path in the repository
/// package of that name it links to (`packages/core/dist/index.js`).
fn installed_file(workspace: &std::collections::BTreeMap<String, super::imports::Workspace>, file: &str) -> Option<String> {
    let (_, installed) = file.rsplit_once(&format!("{INSTALLED}/"))?;
    let (name, rest) = super::imports::split(installed);
    let package = workspace.get(name)?;
    tsconfig::join(&package.directory, &rest)
}
