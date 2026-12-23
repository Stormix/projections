//! What a package's `typescript-public-api` proposal reads: of its tsconfig files, the one whose `include` covers its
//! entry points, and, when the extractor wouldn't find an entry point in that tsconfig's program by itself, the
//! source each subpath comes from, named in `inputs.entrypoints` for the person adopting it to check.

use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::choice::{self, Rank};
use super::entries::{self, Export};
use super::imports::Need;
use super::tsconfig::{self, Tsconfig};
use projections_extractor_catalog::candidacy::typescript_public_api::{
    self as manifest,
    types_versions::{TypesVersions, Version},
};

mod adopted;
mod expansion;
mod non_module;
pub(super) use adopted::adopted;
use expansion::{Expansion, MODULE_SYNTAX, expansion, module};

/// What a package's proposal reads (`inputs`), what it still needs, how many sources its tsconfig includes, its entry
/// points' sources, and, when it needs nothing, each subpath's sources (`subpaths`), which name it among several
/// packages' entry points.
pub(super) struct Plan {
    pub inputs: Value,
    pub needs: Vec<Value>,
    pub sources: usize,
    /// The source files its entry points come from.
    pub entries: Vec<String>,
    /// Each subpath and its source, when it needs nothing.
    pub subpaths: Vec<(String, String)>,
    /// The repository's other packages its tsconfig's program needs built first.
    pub builds: Vec<Need>,
    /// Every code export was confidently identified as a non-module.
    pub non_modules_only: bool,
}

/// The package a plan is for.
pub(super) struct Package<'a> {
    pub directory: &'a str,
    pub manifest: &'a Value,
    pub exports: &'a [Export],
    /// Whether it exports data or styles (`./package.json`), which the extractor would read by itself.
    pub skipped: bool,
    /// What its `typesVersions` maps subpaths to, and the compiler version their ranges are read against.
    pub types_versions: TypesVersions,
    pub version: Version,
}

/// What choosing a package's tsconfig reads beyond the files detection lists.
pub(super) struct Program<'a> {
    /// Every file Git lists, those in directories detection skips by name (`vendor`, `test`) too: the compiler
    /// resolves the package's imports to them as to any other.
    pub listed: &'a BTreeSet<&'a str>,
    /// The repository's other packages the package, read with a tsconfig, needs built first for the bare specifiers
    /// its program imports ([`super::imports::needed`]).
    pub builds: &'a dyn Fn(&Tsconfig, &[String]) -> Vec<Need>,
}

/// Where an export's source was found.
struct Sources {
    files: Vec<String>,
    /// Whether the extractor finds them in the tsconfig's program by itself, from the targets alone.
    alone: bool,
    /// A target of several (an `import` and a `require` condition) that has no source.
    missing: Option<String>,
}

/// A target's source, with whether the extractor finds it by itself: a committed file the tsconfig includes that the
/// extractor tries for the target, else a committed source it includes, one it builds the target from, or any
/// committed file the target names.
fn resolve(config: &Tsconfig, covered: &[&String], listed: &BTreeSet<&str>, target: &str) -> Option<(String, bool)> {
    if let Some(file) = entries::discoverable(target).into_iter().find(|file| covered.contains(&file)) {
        return Some((file, true));
    }
    let committed = entries::committed(listed, target);
    committed
        .iter()
        .find(|file| covered.contains(file))
        .cloned()
        .or_else(|| {
            config
                .sources_of(target, covered)
                .into_iter()
                .find(|source| listed.contains(source.as_str()))
        })
        .or_else(|| committed.into_iter().next())
        .map(|file| (file, false))
}

/// An export's sources: its targets', else the first `typesVersions` maps its subpath to, else the same path under `src/`.
fn sources(config: &Tsconfig, covered: &[&String], listed: &BTreeSet<&str>, package: &Package, export: &Export) -> Sources {
    let found: Vec<Option<(String, bool)>> = export
        .targets
        .iter()
        .map(|target| resolve(config, covered, listed, target))
        .collect();
    if found.iter().any(Option::is_some) {
        let mut files = Vec::new();
        for (file, _) in found.iter().flatten() {
            if !files.contains(file) {
                files.push(file.clone());
            }
        }
        return Sources {
            files,
            alone: found.iter().all(|item| item.as_ref().is_some_and(|(_, alone)| *alone)),
            missing: export
                .targets
                .iter()
                .zip(&found)
                .find(|(_, item)| item.is_none())
                .map(|(target, _)| target.clone()),
        };
    }
    if let Some(file) = package
        .types_versions
        .targets(&export.subpath, package.version)
        .iter()
        .filter_map(|target| tsconfig::join(package.directory, target))
        .find_map(|target| resolve(config, covered, listed, &target).map(|(file, _)| file))
    {
        return Sources {
            files: vec![file],
            alone: false,
            missing: None,
        };
    }
    // Each condition's own source where convention puts it, so none is dropped.
    let conventional: Vec<Option<String>> = export
        .targets
        .iter()
        .map(|target| entries::conventional(listed, package.directory, target))
        .collect();
    let mut files: Vec<String> = Vec::new();
    for file in conventional.iter().flatten() {
        if !files.contains(file) {
            files.push(file.clone());
        }
    }
    Sources {
        missing: (!files.is_empty())
            .then(|| {
                export
                    .targets
                    .iter()
                    .zip(&conventional)
                    .find(|(_, file)| file.is_none())
                    .map(|(target, _)| target.clone())
            })
            .flatten(),
        files,
        alone: false,
    }
}

/// Whether a tsconfig's program holds more than its entry points need: tests, a tooling directory, or sources outside
/// the directory the entry points share.
fn broader(config: &Tsconfig, covered: &[&String], found: &[Sources], expanded: &[Expansion]) -> bool {
    let sources: Vec<&String> = found
        .iter()
        .flat_map(|sources| &sources.files)
        .chain(
            expanded
                .iter()
                .flat_map(|expansion| expansion.subpaths.iter().map(|(_, file)| file)),
        )
        .collect();
    if sources.is_empty() {
        return false;
    }
    let shared = tsconfig::common_directory(&sources);
    let within = |file: &str| shared.is_empty() || file.starts_with(&format!("{shared}/"));
    covered.iter().any(|file| choice::test(file) || !within(file)) || config.includes_directory(&manifest::rules().patterns.tooling)
}

/// A configuration need, in words.
fn need(message: String) -> Value {
    json!({"kind": "configuration", "message": message})
}

/// The tsconfig a package's proposal reads, as [`choice`] chooses it, and its entry points when the extractor wouldn't
/// find them in its program by itself; `program` is what the compiler resolves its imports among.
pub(super) fn plan(project: &Path, files: &[String], listed: &BTreeSet<&str>, package: &Package, program: &Program) -> Option<Plan> {
    planned(project, files, listed, package, program, None)
}

/// [`plan`], reading `only` when given rather than the tsconfig [`choice`] chooses.
fn planned(
    project: &Path,
    files: &[String],
    listed: &BTreeSet<&str>,
    package: &Package,
    program: &Program,
    only: Option<Tsconfig>,
) -> Option<Plan> {
    let name = package.manifest["name"].as_str().unwrap_or_default();
    // Every subpath key the manifest declares, and whether `null` excludes it: which key a pattern's match is Node's.
    let keys = manifest::subpath_keys(package.manifest);
    let (mut fixed, mut patterns): (Vec<&Export>, Vec<&Export>) = package
        .exports
        .iter()
        .filter(|export| export.wildcard() || !super::bundle::undeclared(project, name, export, MODULE_SYNTAX.as_ref()))
        .partition(|export| !export.wildcard());
    let graph = super::imports::Graph::new(project, program.listed, package.directory);
    let imports = |file: &str| graph.imports(file);
    let evaluate = |config: Tsconfig| {
        let covered = config.covers(files);
        let found: Vec<Sources> = fixed
            .iter()
            .map(|export| sources(&config, &covered, listed, package, export))
            .collect();
        let expanded: Vec<Expansion> = patterns
            .iter()
            .map(|export| expansion(project, &config, &covered, listed, export, &keys))
            .collect();
        let reached = found
            .iter()
            .filter(|sources| sources.files.iter().any(|file| covered.contains(&file)))
            .count()
            + expanded
                .iter()
                .filter(|expansion| expansion.subpaths.iter().any(|(_, file)| covered.contains(&file)))
                .count();
        let entry_sources = found.iter().flat_map(|sources| &sources.files).chain(
            expanded
                .iter()
                .flat_map(|expansion| expansion.subpaths.iter().map(|(_, file)| file)),
        );
        let checked = choice::program(&config, &imports, program.listed, entry_sources);
        let unresolved = checked.unresolved.len();
        let builds = (program.builds)(&config, &checked.bare);
        (
            Rank::of(&config, &covered, reached, unresolved, builds.len()),
            config,
            (found, expanded, covered, builds),
        )
    };
    let chosen = only.is_none();
    let mut ranked: Vec<_> = only
        .map_or_else(|| choice::candidates(project, files, package.directory), |config| vec![config])
        .into_iter()
        .map(evaluate)
        .collect();
    if chosen {
        let known: Vec<&str> = ranked.iter().map(|(_, config, _)| config.path.as_str()).collect();
        let entry_sources = ranked.iter().flat_map(|(_, _, (found, expanded, _, _))| {
            found.iter().flat_map(|sources| &sources.files).chain(
                expanded
                    .iter()
                    .flat_map(|expansion| expansion.subpaths.iter().map(|(_, file)| file)),
            )
        });
        let nearest = choice::nearest_to(project, listed, package.directory, entry_sources, &known);
        ranked.extend(nearest.into_iter().map(evaluate));
    }
    let (config, (mut found, mut expanded, covered, builds)) = choice::best(ranked)?;
    // Drop a subpath only if every one of its condition branches is certainly a non-module.
    let mut program_sources = covered.clone();
    program_sources.extend(config.covers_scripts(files));
    let mut omitted = non_module::omitted(project, &config, &program_sources, listed, package, &fixed, &found);
    omitted.extend(non_module::omitted_patterns(
        project,
        &config,
        &covered,
        &program_sources,
        listed,
        package,
        &patterns,
        &expanded,
    ));
    let non_modules_only = !omitted.is_empty() && fixed.iter().chain(&patterns).all(|export| omitted.contains(&export.subpath));
    let (kept, sources): (Vec<_>, Vec<_>) = fixed
        .into_iter()
        .zip(found)
        .filter(|(export, _)| !omitted.contains(&export.subpath))
        .unzip();
    fixed = kept;
    found = sources;
    let (kept, sources): (Vec<_>, Vec<_>) = patterns
        .into_iter()
        .zip(expanded)
        .filter(|(export, _)| !omitted.contains(&export.subpath))
        .unzip();
    patterns = kept;
    expanded = sources;
    let mut inputs = json!({"tsconfig": config.path});
    let mut needs = Vec::new();
    // A skipped data export (`./package.json`) is one more the extractor would try to read by itself, and a tsconfig
    // broader than the entry points would check its tests and scripts too, which may not compile on their own.
    // A subpath left out (`undeclared`) is one the extractor would otherwise read from the manifest by itself.
    let explicit = package.skipped
        || !omitted.is_empty()
        || fixed.len() + patterns.len() != package.exports.len()
        || found.iter().any(|sources| !sources.alone)
        || expanded.iter().any(|expansion| !expansion.alone)
        || broader(&config, &covered, &found, &expanded);
    let fix = "set inputs.entrypoints to its source files";
    let mut unmatched = Vec::new();
    for (export, expansion) in patterns.iter().zip(&expanded) {
        if !expansion.matched {
            unmatched.push(need(format!(
                "its pattern export {} matches no committed source: {fix}",
                export.label()
            )));
        }
    }
    // Exclusions that leave a package of patterns no match at all leave the extractor no entry point.
    if fixed.is_empty()
        && expanded.iter().any(|expansion| expansion.matched)
        && expanded.iter().all(|expansion| expansion.subpaths.is_empty())
    {
        needs.push(need(format!(
            "its package.json excludes every module its pattern exports match (with null), so the extractor finds no entry point: {fix}"
        )));
    }
    // A pattern's match that is a fixed export's own source (`./index` beside `.`) is that export, spelled again.
    let fixed_files: BTreeSet<String> = found.iter().flat_map(|sources| sources.files.iter().cloned()).collect();
    for expansion in &mut expanded {
        expansion.subpaths.retain(|(_, file)| !fixed_files.contains(file));
    }
    // A pattern that reaches most of the package's modules (`./*`) makes each of them an entry point, internal ones
    // too, in a program few machines hold: its matches are left out, under every condition it is reached through, and
    // the proposal names its other exports, so the extractor doesn't expand the pattern by itself. The person adopting
    // it names the modules that are the API.
    let mut reach: BTreeMap<&str, BTreeSet<String>> = BTreeMap::new();
    for (export, expansion) in patterns.iter().zip(&expanded) {
        let modules = reach.entry(export.subpath.as_str()).or_default();
        modules.extend(expansion.subpaths.iter().map(|(_, file)| file.clone()));
    }
    reach.retain(|_, modules| modules.len() > MOST_PATTERN_ENTRIES);
    for (export, expansion) in patterns.iter().zip(expanded.iter_mut()) {
        if reach.contains_key(export.subpath.as_str()) {
            expansion.subpaths.clear();
        }
    }
    let capped: Vec<Value> = reach
        .iter()
        .map(|(subpath, modules)| {
            let modules = modules.len();
            need(format!(
                "its pattern export {subpath} reaches {modules} modules, more than the {MOST_PATTERN_ENTRIES} entry points a proposal reads as one public API, so the proposal leaves them out: to read the ones that are its API, name them in inputs.entrypoints"
            ))
        })
        .collect();
    let explicit = explicit || !capped.is_empty();
    for (export, sources) in fixed.iter().zip(&found) {
        if sources.files.is_empty() {
            let target = export.targets.first().map_or("", String::as_str);
            needs.push(need(format!(
                "its entry point {target} isn't committed, and {} doesn't build it from a source file it includes: {fix}",
                config.path
            )));
        } else if let Some(target) = &sources.missing {
            needs.push(need(format!(
                "its export {} names {target}, which has no source: {fix}",
                export.label()
            )));
        } else if explicit && sources.files.len() > 1 {
            needs.push(need(format!(
                "its export {} has several sources ({}), which one entry point can't name: {fix}",
                export.label(),
                sources.files.join(", ")
            )));
        }
    }
    // Exports of data or styles alone (`./package.json`) give the extractor no entry point, so none is proposed.
    if fixed.is_empty() && patterns.is_empty() {
        needs.push(need(format!(
            "its package.json exports no code, only data or styles (such as ./package.json), so the extractor finds no entry point by itself: {fix}"
        )));
    }
    needs.extend(unmatched);
    let mut subpaths = Vec::new();
    if needs.is_empty() {
        for (export, sources) in fixed.iter().zip(&found) {
            subpaths.extend(sources.files.iter().map(|file| (export.subpath.clone(), file.clone())));
        }
        subpaths.extend(expanded.iter().flat_map(|expansion| expansion.subpaths.iter().cloned()));
    }
    if explicit && needs.is_empty() {
        // Each subpath's condition branches, of which those reaching their own sources are entries, by label.
        let labelled = |branches: Vec<(&str, &[String], Vec<&str>)>| -> Vec<(String, String)> {
            let mut subpaths: Vec<&str> = Vec::new();
            for (subpath, _, _) in &branches {
                if !subpaths.contains(subpath) {
                    subpaths.push(subpath);
                }
            }
            let mut found: Vec<(String, String)> = Vec::new();
            for subpath in subpaths {
                let reached: Vec<&(&str, &[String], Vec<&str>)> = branches.iter().filter(|branch| branch.0 == subpath).collect();
                let sources: Vec<(&[String], BTreeSet<&str>)> = reached
                    .iter()
                    .map(|(_, conditions, files)| (*conditions, files.iter().copied().collect()))
                    .collect();
                for (label, (_, _, files)) in entries::labels(subpath, &sources).into_iter().zip(reached) {
                    if let Some(label) = label.filter(|label| !found.iter().any(|(other, _)| other == label)) {
                        found.push((label, files[0].to_owned()));
                    }
                }
            }
            found
        };
        let fixed: Vec<(&str, &[String], Vec<&str>)> = fixed
            .iter()
            .zip(&found)
            .map(|(export, sources)| {
                let files = sources.files.iter().map(String::as_str).collect();
                (export.subpath.as_str(), export.conditions.as_slice(), files)
            })
            .collect();
        let pairs: Vec<(&&Export, &Expansion)> = patterns.iter().zip(&expanded).collect();
        let concrete = labelled(
            pairs
                .iter()
                .flat_map(|(export, expansion)| {
                    expansion
                        .subpaths
                        .iter()
                        .map(|(subpath, file)| (subpath.as_str(), export.conditions.as_slice(), vec![file.as_str()]))
                })
                .collect(),
        );
        // A pattern export is one entry, its pattern, which the extractor expands as it expands the export's own: a
        // package exposing every module (`./*`) would otherwise list each, and report each declaration through every
        // module re-exporting it. That holds where each match is labelled with its export's conditions, as the
        // extractor labels a pattern entry's; otherwise its matches are listed, so the same API keeps its IDs.
        let compact: Vec<(String, String)> = pairs
            .iter()
            .filter(|(_, expansion)| !expansion.subpaths.is_empty())
            .map(|(export, expansion)| (export.label(), expansion.pattern.clone()))
            .collect();
        let expanded_compact: BTreeSet<(String, String)> = pairs
            .iter()
            .flat_map(|(export, expansion)| {
                expansion
                    .subpaths
                    .iter()
                    .map(|(subpath, file)| (entries::label(subpath, &export.conditions), file.clone()))
            })
            .collect();
        let faithful = expanded_compact.len() == concrete.len() && concrete.iter().all(|pair| expanded_compact.contains(pair));
        let written: Vec<&Export> = pairs
            .iter()
            .filter(|(_, expansion)| faithful && !expansion.subpaths.is_empty())
            .map(|(export, _)| **export)
            .collect();
        let mut entrypoints = Map::new();
        for (label, file) in labelled(fixed).into_iter().chain(if faithful { compact } else { concrete }) {
            entrypoints.entry(label).or_insert_with(|| json!(file));
        }
        // A written pattern would reach what a key the map doesn't name under its label takes from it (a `null`, a data
        // export), so each such key is written as a `null` too, labelled as the pattern is.
        let proposed: BTreeSet<String> = entrypoints.keys().cloned().collect();
        for label in entries::exclusions(&keys, &written, &proposed) {
            entrypoints.entry(label).or_insert(Value::Null);
        }
        inputs["entrypoints"] = Value::Object(entrypoints);
    }
    needs.extend(capped);
    // The modules a capped pattern reaches still say whether the package has an API to read.
    let entries = found
        .iter()
        .flat_map(|sources| sources.files.iter().cloned())
        .chain(
            expanded
                .iter()
                .flat_map(|expansion| expansion.subpaths.iter().map(|(_, file)| file.clone())),
        )
        .chain(reach.into_values().flatten())
        .collect();
    Some(Plan {
        inputs,
        needs,
        sources: config.program_size(files),
        entries,
        subpaths,
        builds,
        non_modules_only,
    })
}

/// The most entry points one pattern export may add to a proposal; past it, they are left for the person to name.
const MOST_PATTERN_ENTRIES: usize = 64;

/// The time a proposal sets when its project needs longer than `typescript-public-api`'s default: two minutes, for a
/// cold module cache, and a tenth of a second more for each source its tsconfig includes, in whole seconds up to the
/// most a definition may set. `None` when the default is enough, so the proposal leaves it to the default.
pub(super) fn timeout(sources: usize) -> Option<u64> {
    let milliseconds = 120_000 + 100 * u64::try_from(sources).unwrap_or(u64::MAX / 200);
    let milliseconds = milliseconds.div_ceil(1000).saturating_mul(1000).min(300_000);
    let default = crate::extractors::default_timeout_ms(super::EXTRACTOR).unwrap_or_default();
    (milliseconds > default).then_some(milliseconds)
}
