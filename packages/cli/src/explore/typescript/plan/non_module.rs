//! Confidently non-module export subpaths, using the extractor's candidacy rules.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::{Expansion, Export, Package, Sources, Tsconfig, entries, manifest};
use crate::explore::constants::MAX_ENTRY_SOURCE_BYTES;

/// Subpaths whose condition branches all certainly resolve only to scripts.
pub(super) fn omitted(
    project: &Path,
    config: &Tsconfig,
    covered: &[&String],
    listed: &BTreeSet<&str>,
    package: &Package,
    fixed: &[&Export],
    found: &[Sources],
) -> BTreeSet<String> {
    let mut classified = BTreeMap::new();
    for (export, sources) in fixed.iter().zip(found) {
        let is_non_module = non_module(project, config, covered, listed, package, export, sources);
        classified
            .entry(export.subpath.clone())
            .and_modify(|all: &mut bool| *all &= is_non_module)
            .or_insert(is_non_module);
    }
    classified
        .into_iter()
        .filter_map(|(subpath, is_non_module)| is_non_module.then_some(subpath))
        .collect()
}

/// Pattern subpaths whose matched program files are all certainly scripts, with no possible module match.
#[allow(clippy::too_many_arguments)]
pub(super) fn omitted_patterns(
    project: &Path,
    config: &Tsconfig,
    typed: &[&String],
    covered: &[&String],
    listed: &BTreeSet<&str>,
    package: &Package,
    patterns: &[&Export],
    expanded: &[Expansion],
) -> BTreeSet<String> {
    let keys = manifest::subpath_keys(package.manifest);
    let mut classified = BTreeMap::new();
    for (export, expansion) in patterns.iter().zip(expanded) {
        let matches: Vec<Vec<String>> = export
            .targets
            .iter()
            .map(|target| {
                std::iter::once(target.clone())
                    .chain(super::expansion::source_patterns(config, typed, target))
                    .flat_map(|pattern| entries::expand(&export.subpath, &pattern, covered.iter().map(|file| file.as_str())))
                    .filter(|(subpath, _)| entries::owns(&keys, export, subpath))
                    .map(|(_, file)| file)
                    .collect()
            })
            .collect();
        let sources = Sources {
            files: matches.iter().flatten().cloned().collect(),
            alone: true,
            missing: None,
        };
        let is_non_module = !expansion.matched
            && export.subpath.contains('*')
            && export.targets.iter().all(|target| target.contains('*'))
            && matches.iter().all(|files| !files.is_empty())
            && non_module(project, config, covered, listed, package, export, &sources);
        classified
            .entry(export.subpath.clone())
            .and_modify(|all: &mut bool| *all &= is_non_module)
            .or_insert(is_non_module);
    }
    classified
        .into_iter()
        .filter_map(|(subpath, is_non_module)| is_non_module.then_some(subpath))
        .collect()
}

/// Whether one branch certainly resolves only to scripts, with no declaration or explicit types to stand in for it.
fn non_module(
    project: &Path,
    config: &Tsconfig,
    covered: &[&String],
    listed: &BTreeSet<&str>,
    package: &Package,
    export: &Export,
    sources: &Sources,
) -> bool {
    let Some(exports) = package.manifest.get("exports") else {
        return false;
    };
    let value = exports.get(export.subpath.as_str()).unwrap_or(exports);
    if !config.module_syntax_required()
        || manifest::has_types_condition(value)
        || !package.types_versions.targets(&export.subpath, package.version).is_empty()
        || sources.files.is_empty()
        || sources.missing.is_some()
    {
        return false;
    }
    let has_declaration = |path: &str| {
        manifest::alternatives(path)
            .iter()
            .any(|candidate| entries::declaration(candidate) && listed.contains(candidate.as_str()))
    };
    if export
        .targets
        .iter()
        .any(|target| entries::declaration(target) || has_declaration(target))
    {
        return false;
    }
    sources.files.iter().all(|file| {
        [".js", ".ts"].iter().any(|extension| file.ends_with(extension))
            && covered.contains(&file)
            && !has_declaration(file)
            && crate::explore::files::whole(project, file, MAX_ENTRY_SOURCE_BYTES).is_some_and(|text| manifest::certainly_not_module(&text))
    })
}
