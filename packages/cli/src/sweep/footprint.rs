//! What a projection reads, as far as a sweep can tell without extracting it: its relevance hints, where its changes
//! usually come from, within its `execution.scope` when it has one; else its scope; else its built-in extractor's
//! default hints; else anywhere.

use serde_json::Value;

/// What a projection reads, relative to the repository, as far as a sweep can tell without extracting it.
#[derive(Clone, Debug)]
pub enum Footprint {
    /// Its `execution.scope`: all its extractor is given, so a change that touches none of these can't change it. Its
    /// paths may be globs ([`crate::runtime::scope`]).
    Scope(Vec<String>),
    /// Its relevance hints: the files that likely change it, though it may read others; within its scope, when it has
    /// one, which bounds the changes sampled outside the hints.
    Hints(globset::GlobSet, Option<Vec<String>>),
    /// It may read anywhere: every change touches it.
    Anywhere,
}

impl Footprint {
    /// Whether a change of `files` touches it.
    pub fn touched(&self, files: &[String]) -> bool {
        match self {
            Self::Scope(paths) => files.iter().any(|file| crate::runtime::scope::within(paths, file)),
            // A hint naming a directory holds everything in it.
            Self::Hints(hints, _) => files
                .iter()
                .any(|file| hints.is_match(file) || file.match_indices('/').any(|(at, _)| hints.is_match(&file[..at]))),
            Self::Anywhere => true,
        }
    }

    /// Whether a change of `files` can change it at all: one that touches its scope, when it has one. A sweep samples
    /// the changes outside its hints only from these.
    pub fn reachable(&self, files: &[String]) -> bool {
        match self {
            Self::Scope(paths) | Self::Hints(_, Some(paths)) => files.iter().any(|file| crate::runtime::scope::within(paths, file)),
            Self::Hints(_, None) | Self::Anywhere => true,
        }
    }
}

/// What a projection of `definition` reads ([`Footprint`]), in this order:
///
/// 1. its definition's own `relevance`: where its changes usually come from, which steers its sample even when it has
///    an `execution.scope` (lobsters' `user-lifecycle` reads all of `app` and `lib`, but changes with two files), the
///    scope then bounding the changes sampled outside them;
/// 2. its `execution.scope`, all its extractor is given;
/// 3. its built-in extractor's default hints for its inputs ([`crate::extractors::relevance`]);
/// 4. anywhere.
///
/// Hints that leave the repository name nothing in it (so hints that all do are touched by no change), and one that
/// holds the whole repository is no hint.
pub fn footprint(definition: &Value) -> Footprint {
    let scope = crate::runtime::definition_scope(definition).map(|scope| {
        scope
            .iter()
            .map(|path| crate::project::resolve(path).ok())
            .collect::<Option<Vec<String>>>()
    });
    // A scope that leaves the repository bounds nothing.
    let scope = scope.map(Option::unwrap_or_default);
    let bounded = scope.clone().filter(|paths| !paths.is_empty());
    if let Some(hints) = definition["relevance"].as_array() {
        let hints: Vec<String> = hints.iter().filter_map(Value::as_str).map(str::to_owned).collect();
        return hinted(&hints, bounded);
    }
    if scope.is_some() {
        return bounded.map_or(Footprint::Anywhere, Footprint::Scope);
    }
    hinted(&crate::extractors::relevance(definition), None)
}

/// A footprint of relevance `hints`, within `scope` when it has one ([`Footprint::Hints`]).
fn hinted(hints: &[String], scope: Option<Vec<String>>) -> Footprint {
    if hints.is_empty() {
        return scope.map_or(Footprint::Anywhere, Footprint::Scope);
    }
    // Hints that all leave the repository still hint: no change in it touches them.
    let hints: Vec<String> = hints.iter().filter_map(|hint| crate::project::resolve(hint).ok()).collect();
    if hints.iter().any(|hint| hint.is_empty() || hint == "**") {
        return scope.map_or(Footprint::Anywhere, Footprint::Scope);
    }
    let mut set = globset::GlobSetBuilder::new();
    for hint in &hints {
        // A hint that isn't a glob names nothing; the definition's validation says why.
        if let Ok(glob) = projections_extractor_sdk::runner_globs::or_literal(hint) {
            set.add(glob);
        }
    }
    set.build().map_or(Footprint::Anywhere, |set| Footprint::Hints(set, scope))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hint_whose_alternatives_nest_too_deep_touches_only_the_path_it_names() {
        let nested = |depth: usize| format!("{}x{}", "{a,".repeat(depth), "}".repeat(depth));
        let touched = |hint: &str, file: &str| hinted(&[hint.to_owned()], None).touched(&[file.to_owned()]);
        let deepest = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH);
        assert!(touched(&deepest, "a") && touched(&deepest, "x/y.ts") && !touched(&deepest, "y"));
        let past = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH + 1);
        assert!(touched(&past, &past) && !touched(&past, "a") && !touched(&past, "x"));
    }
}
