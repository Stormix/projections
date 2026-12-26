//! `typescript-public-api` proposals: one per package that declares its public API (`exports`, `types` or `typings`)
//! beside a tsconfig. Of its tsconfig files (and those a solution tsconfig references), the proposal reads the one
//! whose `include` covers its entry points, so a build-scripts tsconfig or a repository-wide solution isn't chosen.
//! When an entry point is build output that isn't committed and the tsconfig doesn't map it back to source, the
//! proposal names its source entry points, or says it needs them. A repository with no such package gets the
//! extractor's one proposal, marked as needing configuration. Each says when the repository's own TypeScript, which
//! the extractor uses, isn't installed or is TypeScript 7's native compiler without the compiler API.

use projections_extractor_sdk::without_bom;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;

use super::committed::Committed;
use super::{EXAMPLES, candidate, slug};

mod builds;
mod bundle;
mod choice;
mod entries;
mod generated;
mod group;
mod imports;
mod install;
mod plan;
pub(super) mod prepare;
mod reader;
mod runtime;
mod scripts;
mod source_text;
mod types_entries;

pub(super) use prepare::steps as prepare_steps;
pub(super) mod tsconfig;

use super::policies::{Outcome, Policy};
use super::steps::Toolchain;
pub(super) use builds::unbuilt_package;
pub(crate) use builds::{Missing, unbuilt_output};
use group::{Proposed, group};
pub(super) use imports::Reader;
use imports::{placeholder_module, unbuilt, workspace_packages};
pub(super) use install::{install_command, installed};
use plan::{Package, Program, plan, timeout};
use projections_extractor_catalog::candidacy::typescript_public_api::types_versions::{TypesVersions, Version};
pub(super) use runtime::Mode;
pub(super) use scripts::{test_source, unbuilt_script};
pub(crate) use source_text::{computed_imports, file_url_imports, other_resolution, specifiers, string_contents};

pub(super) const EXTRACTOR: &str = "typescript-public-api";

/// Proposed per package, grouped where packages build together ([`candidates`]).
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .propose(|scan, matched| {
        let pattern = matched.first().map_or("", |(pattern, _)| *pattern);
        let listing = scan.listing;
        Outcome::of(candidates(
            scan.root,
            scan.descriptor,
            listing.files,
            listing.every,
            scan.committed,
            scan.authored,
            pattern,
            matched.len(),
        ))
    })
    .toolchain(Toolchain::Node)];

/// The proposals for `files` (paths relative to the project in the repository at `root`), which the descriptor's
/// detection `pattern` matched `count` of; `tracked` is every file Git lists, generated and vendored ones too. The
/// packages' proposals, those that can share one picture as one ([`group`]).
#[allow(clippy::too_many_arguments)]
pub(super) fn candidates(
    root: &Path,
    descriptor: &Value,
    files: &[String],
    tracked: &[String],
    committed: &Committed,
    authored: &[&Value],
    pattern: &str,
    count: usize,
) -> Vec<Value> {
    let project = crate::project::directory(root);
    let (proposed, empty) = packages(root, descriptor, files, tracked, committed, authored);
    let mut found = group(descriptor, proposed);
    if found.is_empty() && empty == 0 {
        let basis = json!({
            "pattern": pattern,
            "count": count,
            "examples": files
                .iter()
                .filter(|file| file.rsplit('/').next().is_some_and(|name| name.starts_with("tsconfig") && name.ends_with(".json")))
                .take(EXAMPLES)
                .collect::<Vec<_>>(),
        });
        let mut proposal = candidate(descriptor, EXTRACTOR, basis, adopted(authored), descriptor["template"].clone());
        let mut need = json!({"kind": "configuration", "message":
            "no package declares its public API (exports, types or typings) beside a tsconfig.json: set inputs.tsconfig, or inputs.entrypoints"});
        // With no manifest declaring one at all, every extraction of the working tree fails as the extractor can't
        // identify it; one that declares it may still extract (a private package, say). Older revisions may declare one,
        // so a sweep still tries it, and the extractor fails fast where none does.
        if !declares_api(&project, tracked) {
            need["fails"] = json!(true);
        }
        let mut needs = vec![need];
        needs.extend(installed(&project, "", committed, &proposal["definition"]));
        proposal["needs"] = json!(needs);
        found.push(proposal);
    }
    found
}

/// Each package's own proposal: one per package that declares its public API beside a tsconfig; and how many packages
/// were left out because their entry points export nothing.
fn packages(
    root: &Path,
    descriptor: &Value,
    files: &[String],
    tracked: &[String],
    committed: &Committed,
    authored: &[&Value],
) -> (Vec<Proposed>, usize) {
    let project = crate::project::directory(root);
    let listed: BTreeSet<&str> = files.iter().map(String::as_str).collect();
    let tracked_listed: BTreeSet<&str> = tracked.iter().map(String::as_str).collect();
    let mut seen = std::collections::BTreeSet::new();
    let manifests: Vec<&String> = files
        .iter()
        .filter(|file| file.rsplit('/').next() == Some("package.json"))
        .collect();
    let depended = workspace_dependencies(&project, &manifests);
    let workspace = workspace_packages(&project, &manifests);
    // Packages left out because their entry points export nothing: the repository has an API, just none to read.
    let mut empty = 0;
    // Tracked files detection left out only for the name of a directory they are in (`fixtures`, `test`): never one
    // left out for another reason, a scaffolding template's (judged with every manifest) or one `.gitattributes` marks,
    // which isn't under such a directory, nor an installed package.
    let name_skipped = super::templates::without(
        &project,
        tracked
            .iter()
            .filter(|file| super::ignored(file) && !file.contains("node_modules/"))
            .cloned()
            .collect(),
    );
    let found: Vec<Proposed> = manifests
        .into_iter()
        .filter_map(|manifest| {
            let directory = manifest.strip_suffix("package.json").unwrap_or_default().trim_end_matches('/');
            let text = json_text(&project.join(manifest))?;
            let value: Value = serde_json::from_str(&text).ok()?;
            if ["exports", "types", "typings"].iter().all(|field| value.get(*field).is_none()) {
                return None;
            }
            // A private package nothing in the repository depends on (an app, a test suite) has no API anyone imports.
            if value["private"] == true && !value["name"].as_str().is_some_and(|name| depended.contains(name)) {
                return None;
            }
            let (exports, skipped) = entries::exports(text.as_bytes(), directory);
            let package = Package {
                directory,
                manifest: &value,
                exports: &exports,
                skipped,
                types_versions: TypesVersions::of(text.as_bytes()),
                version: version(&project, directory),
            };
            // A pattern export names its directory itself, so the files under it are the package's even where detection
            // leaves a directory of that name out (`./lib/fixtures/*` to `src/lib/fixtures/*`).
            let named = exposed_by_patterns(&exports, &name_skipped);
            let (planned, planned_listed): (std::borrow::Cow<[String]>, std::borrow::Cow<BTreeSet<&str>>) = if named.is_empty() {
                (std::borrow::Cow::Borrowed(files), std::borrow::Cow::Borrowed(&listed))
            } else {
                (
                    std::borrow::Cow::Owned(files.iter().chain(&named).cloned().collect()),
                    std::borrow::Cow::Owned(listed.iter().copied().chain(named.iter().map(String::as_str)).collect()),
                )
            };
            let builds = |config: &tsconfig::Tsconfig, imported: &[String]| {
                imports::needed(
                    &project,
                    &tracked_listed,
                    &workspace,
                    &value,
                    config,
                    imported,
                    Reader::Compiler.into(),
                )
            };
            let program = Program {
                listed: &tracked_listed,
                builds: &builds,
            };
            let plan = plan(&project, &planned, &planned_listed, &package, &program)?;
            // Entry points that only say they are modules (`export {}`, for a package imported by deep paths) give
            // the extractor nothing to read, however long it takes.
            if !plan.entries.is_empty() && plan.entries.iter().all(|file| placeholder_module(&project, file)) {
                empty += 1;
                return None;
            }
            let name = value["name"]
                .as_str()
                .unwrap_or(if directory.is_empty() { "root" } else { directory });
            let id = unique(&mut seen, slug(name.rsplit('/').next().unwrap_or(name)), &slug(directory));
            let adopted = super::named::adopted_among(authored, &id, EXTRACTOR, &plan.inputs);
            if plan.non_modules_only && adopted.is_null() {
                empty += 1;
                return Some(Proposed {
                    proposal: super::not_proposed::entry(
                        &id,
                        EXTRACTOR,
                        directory,
                        "its exported entry points are scripts with no module syntax or declarations for the extractor to read",
                    ),
                    name: name.to_owned(),
                    entries: Vec::new(),
                    sources: 0,
                });
            }
            let mut definition = descriptor["template"].clone();
            definition["id"] = json!(id);
            definition["title"] = json!(format!("{}: {name}", descriptor["title"].as_str().unwrap_or(EXTRACTOR)));
            definition["inputs"] = plan.inputs.clone();
            if let Some(timeout) = timeout(plan.sources) {
                definition["execution"]["timeoutMs"] = json!(timeout);
            }
            // As `named::recount` counts it, before grouping, so an adopted package keeps its own proposal.
            let adopted = adopted.as_str();
            // An adopted package's needs are its definition's: the extractor reads that definition's inputs.
            let own_definition = authored
                .iter()
                .find(|item| adopted.is_some_and(|adopted| item["id"] == adopted))
                .copied();
            let own = own_definition.map(|own| &own["inputs"]);
            let tsconfig = own
                .and_then(|inputs| inputs.get("tsconfig"))
                .unwrap_or(&plan.inputs["tsconfig"])
                .clone();
            let plan = match own {
                Some(inputs) => plan::adopted(&project, &planned, &planned_listed, &package, &program, plan, inputs),
                None => plan,
            };
            let basis = json!({"pattern": "**/package.json", "count": 1, "examples": [manifest], "file": manifest, "project": directory});
            // The definition the extractor runs with: its prepare steps are the ones that run.
            let runs = own_definition.cloned().unwrap_or_else(|| definition.clone());
            let mut proposal = candidate(descriptor, &id, basis, adopted, definition);
            let mut needs: Vec<Value> = plan.needs;
            needs.extend(installed(&project, directory, committed, &runs));
            needs.extend(unbuilt(plan.builds, tsconfig.as_str()));
            needs.extend(generated::ungenerated(&project, tracked, directory, &value, &plan.entries));
            proposal["needs"] = json!(needs);
            Some(Proposed {
                proposal,
                name: name.to_owned(),
                entries: plan.subpaths,
                sources: plan.sources,
            })
        })
        .collect();
    (found, empty)
}

/// The files among those detection skipped by directory name (`skipped`) that a package's pattern exports name by
/// their targets' fixed start: the package exposes their directory itself.
fn exposed_by_patterns(exports: &[entries::Export], skipped: &[String]) -> Vec<String> {
    let starts: Vec<&str> = exports
        .iter()
        .filter(|export| export.wildcard())
        .flat_map(|export| &export.targets)
        .filter_map(|target| target.find('*').map(|star| &target[..star]))
        .filter(|start| !start.is_empty())
        .collect();
    skipped
        .iter()
        .filter(|file| starts.iter().any(|start| file.starts_with(start)))
        .cloned()
        .collect()
}

/// The repository's packages that another of its packages depends on, in any kind of dependency: names a workspace
/// manifest declares and a different one depends on, never an installed package that happens to share a name.
fn workspace_dependencies(project: &Path, manifests: &[&String]) -> BTreeSet<String> {
    let read: Vec<Value> = manifests
        .iter()
        .filter_map(|manifest| serde_json::from_str::<Value>(&json_text(&project.join(manifest))?).ok())
        .collect();
    let names: BTreeSet<&str> = read.iter().filter_map(|value| value["name"].as_str()).collect();
    read.iter()
        .flat_map(|value| {
            let own = value["name"].as_str();
            ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
                .iter()
                .filter_map(|field| value[*field].as_object())
                .flat_map(|dependencies| dependencies.keys())
                .filter(|name| names.contains(name.as_str()) && Some(name.as_str()) != own)
                .cloned()
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The first of `<extractor>-<name>`, `<extractor>-<directory>`, `<extractor>-<directory>-2`, … not yet `seen`.
fn unique(seen: &mut std::collections::BTreeSet<String>, name: String, directory: &str) -> String {
    let mut candidates = [name, directory.to_owned()]
        .into_iter()
        .chain((2..).map(|number| format!("{directory}-{number}")))
        .map(|suffix| format!("{EXTRACTOR}-{suffix}"));
    loop {
        let id = candidates.next().unwrap_or_default();
        if seen.insert(id.clone()) {
            return id;
        }
    }
}

/// The text of the JSON file (a package manifest, a tsconfig) at `path`, as Node and the TypeScript compiler read it:
/// without a leading byte order mark. `None` when it can't be read as UTF-8.
/// Whether any package manifest of `tracked` (project-relative), outside `node_modules`, declares a public API
/// (`exports`, `types` or `typings`), as the extractor judges before building any program (`declaresApi`). One that
/// isn't a JSON object counts as declaring one, as there, so its own error is reported.
fn declares_api(project: &Path, tracked: &[String]) -> bool {
    tracked
        .iter()
        .filter(|file| file.rsplit('/').next() == Some("package.json") && !file.split('/').any(|part| part == "node_modules"))
        .any(
            |manifest| match json_text(&project.join(manifest)).and_then(|text| serde_json::from_str::<Value>(&text).ok()) {
                Some(Value::Object(fields)) => ["exports", "types", "typings"].iter().any(|field| fields.contains_key(*field)),
                _ => true,
            },
        )
}

fn json_text(path: &Path) -> Option<String> {
    std::fs::read_to_string(path).ok().map(|text| without_bom(&text).to_owned())
}

fn adopted<'a>(authored: &[&'a Value]) -> Option<&'a str> {
    authored
        .iter()
        .find(|item| item["extractor"] == EXTRACTOR || item["id"] == EXTRACTOR)
        .and_then(|item| item["id"].as_str())
}

/// The version of the TypeScript compiler API the extractor would load for `directory`, else the oldest it supports.
fn version(project: &Path, directory: &str) -> Version {
    let installed = |name: &str| {
        let manifest = package(project, directory, name)?;
        let mut parts = manifest["version"].as_str()?.split(['.', '-']).map(|part| part.parse::<u32>().ok());
        let major = parts.next()??;
        (major < 7).then(|| [major, parts.next().flatten().unwrap_or(0), parts.next().flatten().unwrap_or(0)])
    };
    installed("typescript")
        .or_else(|| installed("@typescript/typescript6"))
        .unwrap_or([5, 0, 0])
}

/// The manifest of `package` installed for `directory` (project-relative), found as Node resolves it.
pub(super) fn package(project: &Path, directory: &str, package: &str) -> Option<Value> {
    project
        .join(directory)
        .ancestors()
        .take_while(|ancestor| ancestor.starts_with(project))
        .find_map(|ancestor| json_text(&ancestor.join("node_modules").join(package).join("package.json")))
        .map(|text| serde_json::from_str(&text).unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests;
