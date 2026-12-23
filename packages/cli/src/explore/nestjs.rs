//! `nestjs-di` proposals name the application's bootstrap file when it isn't `src/main.ts`, and say what the extractor
//! needs installed first. The extractor loads TypeScript from the bootstrap file's directory (`src/main.ts`'s by
//! default, else the repository's root), so an application in a workspace package (`server/src/main.ts`) whose
//! TypeScript is installed there, and not at the root, needs `inputs.entry` set to be found at all: until it is, the
//! proposal needs that configuration, and judges what is installed by the application's package, not the root.
//!
//! Loading the application imports the repository's own packages as Node resolves them, through their `package.json`
//! entry points: one whose entry point is build output that isn't committed needs building first at every revision,
//! which the build need rule `typescript-public-api` proposals use too says, judged by what the loader loads
//! ([`root`]).

use serde_json::{Value, json};

use super::committed::{Committed, EVERY_REVISION, Fit};
use super::policies::Policy;
use super::steps::Toolchain;
use std::path::Path;

mod root;

pub(super) const EXTRACTOR: &str = "nestjs-di";
/// `nestjs-routes` reads controllers' source without running anything.
pub(super) const ROUTES: &str = "nestjs-routes";

/// Proposed only for a project that depends on Nest, with what it needs.
pub(super) const POLICIES: &[Policy] = &[
    Policy::template(EXTRACTOR)
        .applies(|scan, matched| !excluded(scan.id, scan.root, scan.listing.files, matched))
        .prepare(|definition, scan, matched, adopted| {
            prepare(definition, scan.id, scan.root, scan.listing, matched, scan.committed, adopted)
        })
        .toolchain(Toolchain::Node),
    Policy::template(ROUTES)
        .applies(|scan, matched| !excluded(scan.id, scan.root, scan.listing.files, matched))
        .prepare(|definition, scan, matched, adopted| routes(scan.root, scan.listing.every, matched, adopted.unwrap_or(definition))),
];

/// The oldest `@nestjs/core` with the preview mode and serialized graph the extractor reads.
const MINIMUM_NEST: [u32; 2] = [9, 3];
/// Source files read for a `NestFactory` call at most, and for a computed global prefix beyond the files beside the
/// applications' bootstrap files.
const MOST_READ: usize = 2_000;
/// Largest TypeScript source considered when looking for a bootstrap file or a computed global prefix.
const MAX_SOURCE_BYTES: u64 = 256 * 1024;

/// A computed prefix needs the value the static route reader cannot infer. The bootstrap files beside the `matched`
/// controllers (those that call `NestFactory`, as [`bootstraps`] finds them) and every file in their directories, where
/// an application's `setGlobalPrefix` usually is, are read first, however many there are; then the other files the
/// extractor reads, [`MOST_READ`] at most. When that leaves some unread and none read sets a computed prefix, the need
/// says how many went unread rather than nothing.
fn routes(root: &Path, files: &[String], matched: &[(&str, &String)], definition: &Value) -> Option<Vec<Value>> {
    use projections_extractor_catalog::candidacy::nestjs_routes;

    let inputs = &definition["inputs"];
    if inputs["globalPrefix"].is_string() {
        return None;
    }
    let project = crate::project::directory(root);
    let scope = crate::runtime::effective_scope(definition);
    let read = |file: &&String| {
        nestjs_routes::source_file(file)
            && selected(file, inputs.get("sources"))
            && scope
                .as_ref()
                .is_none_or(|scope| crate::runtime::scope::within(scope, &crate::project::path(file)))
    };
    let bootstrapping = bootstraps(&project, files, matched);
    let applications: std::collections::BTreeSet<&str> = bootstrapping.iter().map(|file| directory(file)).collect();
    let (first, rest): (Vec<&String>, Vec<&String>) = files.iter().filter(read).partition(|file| applications.contains(directory(file)));
    let unread = rest.len().saturating_sub(MOST_READ);
    let computed = first
        .iter()
        .chain(rest.iter().take(MOST_READ))
        .filter_map(|file| super::files::whole(&project, file, MAX_SOURCE_BYTES).map(|source| (file, source)))
        .filter(|(_, source)| source.contains("setGlobalPrefix"))
        .find_map(|(file, source)| nestjs_routes::computed_global_prefix(&source).ok()?.then_some(file));
    if let Some(file) = computed {
        return Some(vec![json!({"kind": "configuration", "message": format!(
            "{file} sets a computed global prefix: set inputs.globalPrefix to its value if it applies to every application, so routes can be resolved"
        )})]);
    }
    (unread > 0).then(|| {
        let total = first.len() + rest.len();
        vec![json!({"kind": "configuration", "message": format!(
            "explore read {} of the {total} TypeScript files nestjs-routes reads and found no computed global prefix, leaving {unread} unread: if routes come out unresolved because the global prefix is computed, set inputs.globalPrefix to its value",
            total - unread
        )})]
    })
}

/// Whether the route extractor reads `file` from its explicit selections, or by discovery.
fn selected(file: &str, sources: Option<&Value>) -> bool {
    use projections_extractor_catalog::candidacy::nestjs_routes;

    let Some(sources) = sources else {
        return nestjs_routes::discovered_source(file);
    };
    let selections: Vec<&str> = match sources {
        Value::String(selection) => vec![selection],
        Value::Array(selections) => selections.iter().filter_map(Value::as_str).collect(),
        _ => return false,
    };
    selections.iter().any(|selection| {
        let selection = selection.trim_start_matches("./").trim_end_matches('/');
        if selection.contains(['*', '?']) {
            return projections_extractor_sdk::glob(selection).is_ok_and(|glob| glob.is_match(file));
        }
        if file == selection {
            return true;
        }
        let prefix = if selection == "." { String::new() } else { format!("{selection}/") };
        file.strip_prefix(&prefix).is_some_and(nestjs_routes::discovered_source)
    })
}

/// Whether the project in the repository at `root`, whose `files` hold the detected modules or controllers `matched`
/// (pattern, file), lacks NestJS: no `package.json` depends on `@nestjs/core` (or, for `nestjs-routes`, which reads
/// only the decorators, `@nestjs/common`) and no file beside them calls `NestFactory`. An Angular application's
/// `@NgModule` classes are `*.module.ts` files too, and an AngularJS application's controllers `*.controller.ts` files.
pub(super) fn excluded(extractor: &str, root: &Path, files: &[String], matched: &[(&str, &String)]) -> bool {
    let packages: &[&str] = match extractor {
        EXTRACTOR => &["@nestjs/core"],
        ROUTES => &["@nestjs/core", "@nestjs/common"],
        _ => return false,
    };
    let project = crate::project::directory(root);
    let depends = files
        .iter()
        .filter(|file| *file == "package.json" || file.ends_with("/package.json"))
        .any(|manifest| {
            let Ok(text) = std::fs::read_to_string(project.join(manifest)) else {
                return false;
            };
            let Ok(parsed) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else {
                return false;
            };
            ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
                .iter()
                .any(|section| packages.iter().any(|package| parsed[section].get(package).is_some()))
        });
    !depends && bootstraps(&project, files, matched).is_empty()
}

/// Prepares the `nestjs-di` `definition` (the extractor `id`) for the project in the repository at `root`, whose
/// files `listing` lists, among them the detected modules `matched` (pattern, file): sets `inputs.entry` to the one file outside
/// `src/main.ts` that calls `NestFactory`, and returns what the proposal needs. The `adopted` definition's own
/// `inputs.module` or `inputs.entry`, when it has one, names the application instead, and its `inputs.snapshot` needs
/// nothing installed. `None` for another extractor.
pub(super) fn prepare(
    definition: &mut Value,
    id: &str,
    root: &Path,
    listing: &super::Listing,
    matched: &[(&str, &String)],
    committed: &Committed,
    adopted: Option<&Value>,
) -> Option<Vec<Value>> {
    if id != EXTRACTOR {
        return None;
    }
    let files = listing.files;
    let inputs = adopted.map(|adopted| &adopted["inputs"]);
    if inputs.is_some_and(|inputs| inputs.get("snapshot").is_some()) {
        return Some(Vec::new());
    }
    let project = crate::project::directory(root);
    let mut needs = Vec::new();
    // The extractor reads the root module's file for `inputs.module`, else the bootstrap file.
    let configured = inputs.and_then(|inputs| {
        inputs["module"]
            .as_str()
            .and_then(|module| module.split('#').next())
            .or_else(|| inputs["entry"].as_str())
            .filter(|file| !file.is_empty())
    });
    let entry = if let Some(configured) = configured {
        Some(configured.to_owned())
    } else if files.iter().any(|file| file == "src/main.ts") {
        Some("src/main.ts".to_owned())
    } else {
        let found = bootstraps(&project, files, matched);
        match found.as_slice() {
            [one] => {
                if !definition["inputs"].is_object() {
                    definition["inputs"] = json!({});
                }
                definition["inputs"]["entry"] = json!(one);
                Some(one.clone())
            }
            [] => {
                needs.push(json!({"kind": "configuration", "message":
                    "no file beside its modules or in their package calls NestFactory: set inputs.entry to the application's main file, or inputs.module to \"<file>#<module class>\""}));
                None
            }
            several => {
                needs.push(json!({"kind": "configuration", "message": format!(
                    "several files call NestFactory ({}): set inputs.entry to the application's main file",
                    several.iter().take(5).cloned().collect::<Vec<_>>().join(", "))}));
                None
            }
        }
    };
    // As the extractor resolves them: TypeScript from the bootstrap file's directory, `@nestjs/core` from the package
    // that holds it. Without a bootstrap file, the configuration need is what to do first, and the packages that then
    // matter are those of the application its modules are in; the repository's root, where an unconfigured run would
    // look, may have no TypeScript that any install puts there.
    let application = entry
        .as_deref()
        .map(|entry| package(files, entry))
        .or_else(|| application(files, matched));
    let start = entry.as_deref().map(directory).or(application).unwrap_or("");
    needs.extend(super::typescript::installed(
        &project,
        start,
        committed,
        adopted.unwrap_or(&*definition),
    ));
    if let Some(application) = application {
        needs.extend(core(&project, application, committed));
        needs.extend(root::unbuilt(
            &project,
            files,
            listing.every,
            application,
            entry.as_deref(),
            matched,
            inputs,
        ));
    }
    Some(needs)
}

/// The directory of `file`, `""` at the root.
fn directory(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(directory, _)| directory)
}

/// The directory of the package that holds `entry`: the nearest with a `package.json` among `files`, else the root.
fn package<'a>(files: &[String], entry: &'a str) -> &'a str {
    let mut package = entry;
    loop {
        package = directory(package);
        if package.is_empty() || files.iter().any(|file| *file == format!("{package}/package.json")) {
            return package;
        }
    }
}

/// The one package that holds every `matched` module, if they are in one.
fn application<'a>(files: &[String], matched: &[(&str, &'a String)]) -> Option<&'a str> {
    let packages: std::collections::BTreeSet<&str> = matched.iter().map(|(_, file)| package(files, file)).collect();
    (packages.len() == 1).then(|| packages.into_iter().next()).flatten()
}

/// The source files that call `NestFactory`, as the extractor finds its bootstrap file: no declarations, tests or
/// `node_modules`. Those in the directories of the `matched` modules or above them, or, when none is, anywhere in the
/// one package that holds the modules (a `workers/` directory beside them), as the extractor searches every file.
fn bootstraps(project: &Path, files: &[String], matched: &[(&str, &String)]) -> Vec<String> {
    let directories: std::collections::BTreeSet<&str> = matched
        .iter()
        .flat_map(|(_, file)| {
            let mut directory = file.rsplit_once('/').map_or("", |(directory, _)| directory);
            let mut found = vec![directory];
            while let Some((parent, _)) = directory.rsplit_once('/') {
                directory = parent;
                found.push(directory);
            }
            // The root too: an application at the top of the repository may bootstrap from `main.ts` there.
            found.push("");
            found
        })
        .collect();
    let beside = calling(project, files, |directory| directories.contains(directory));
    match application(files, matched) {
        Some(package) if beside.is_empty() => calling(project, files, |directory| {
            package.is_empty() || directory == package || directory.starts_with(&format!("{package}/"))
        }),
        _ => beside,
    }
}

/// The source files in the directories `searched` accepts that call `NestFactory`: no declarations, tests or
/// `node_modules`, reading [`MOST_READ`] at most, each only as a regular file inside the project and no larger than
/// [`MAX_SOURCE_BYTES`].
fn calling(project: &Path, files: &[String], searched: impl Fn(&str) -> bool) -> Vec<String> {
    files
        .iter()
        .filter(|file| {
            let (directory, name) = file.rsplit_once('/').unwrap_or(("", file));
            searched(directory)
                && !directory.split('/').any(|part| part == "node_modules")
                && [".ts", ".tsx", ".mts", ".cts"].iter().any(|extension| name.ends_with(extension))
                && !name.ends_with(".d.ts")
                && ![".spec.", ".test.", ".e2e-spec."].iter().any(|kind| name.contains(kind))
        })
        .take(MOST_READ)
        .filter(|file| super::files::whole(project, file, MAX_SOURCE_BYTES).is_some_and(|text| text.contains("NestFactory.")))
        .cloned()
        .collect()
}

/// Why the application's own `@nestjs/core`, resolved from the package at `directory`, can't run the extractor, in
/// the working tree or in every revision a sweep or comparison reads: each installs its own Node packages from its
/// lockfile, so a version older than the preview mode that the last commit's manifests declare stays a need, with a
/// note that every revision needs the install, even when the working tree has a newer one.
fn core(project: &Path, directory: &str, committed: &Committed) -> Option<Value> {
    let older = |(major, minor): (u32, u32)| major < MINIMUM_NEST[0] || (major == MINIMUM_NEST[0] && minor < MINIMUM_NEST[1]);
    let here = core_here(project, directory, older);
    let minimum = [u64::from(MINIMUM_NEST[0]), u64::from(MINIMUM_NEST[1]), 0];
    let Some(install) = committed.install(directory, "@nestjs/core") else {
        return here;
    };
    let only_here = |what: &str| match &here {
        None => format!("{what} only in this working tree: {EVERY_REVISION}"),
        Some(_) => EVERY_REVISION.to_owned(),
    };
    if !install.installed() {
        return Some(json!({"kind": "install", "message": format!(
            "the application's own @nestjs/core isn't in {}: add it ({})",
            install.source, only_here("installed"))}));
    }
    if install.package != "@nestjs/core" || install.fit(minimum, [u64::MAX; 3]) != Some(Fit::Below) {
        return here;
    }
    Some(json!({"kind": "install", "message": format!(
        "the application's @nestjs/core is {} in {}, older than {}.{}, which has the preview mode the extractor reads: upgrade it ({})",
        install.written, install.source, MINIMUM_NEST[0], MINIMUM_NEST[1], only_here("upgraded"))}))
}

/// Why the `@nestjs/core` installed for `directory` in the working tree can't run the extractor: none is installed, or
/// it is `older` than the preview mode.
fn core_here(project: &Path, directory: &str, older: impl Fn((u32, u32)) -> bool) -> Option<Value> {
    let Some(manifest) = super::typescript::package(project, directory, "@nestjs/core") else {
        return Some(json!({"kind": "install", "message": format!(
            "the application's own @nestjs/core isn't installed: run {}",
            super::typescript::install_command(project, directory))}));
    };
    let version: Vec<u32> = manifest["version"]
        .as_str()?
        .split(['.', '-'])
        .take(2)
        .map_while(|part| part.parse().ok())
        .collect();
    let (major, minor) = (*version.first()?, version.get(1).copied().unwrap_or(0));
    older((major, minor)).then(|| {
        json!({"kind": "install", "message": format!(
            "the application's @nestjs/core is {}, older than {}.{}, which has the preview mode the extractor reads: upgrade it",
            manifest["version"].as_str().unwrap_or_default(), MINIMUM_NEST[0], MINIMUM_NEST[1])})
    })
}

#[cfg(test)]
mod tests;
