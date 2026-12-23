//! Which of the declared `tsconfig`, `tsconfigs` and `entrypoints` the examined revision has ([`present_inputs`]).

use anyhow::{Result, ensure};
use projections_extractor_sdk::Context;
use serde_json::Value;

use crate::{failure, manifest};

/// The request with only the declared `tsconfig`, `tsconfigs` and `entrypoints`
/// the examined revision has, or `None` when it has none of them (the project
/// predates them). They are the anchors of its subject ([`Context::subject_exists`],
/// and [`Context::subject_found`] for an entry point pattern); each one it lacks is
/// recorded as a missing input: a path it doesn't have, or an entry point pattern
/// (`src/*.ts`) that matches none of its files. A path it can't examine (outside the project or the definition's scope)
/// fails, saying which input to fix.
pub fn present_inputs(cx: &Context) -> Result<Option<Value>> {
    present(cx).map_err(|error| {
        failure::failing(
            "A tsconfig or entry point the definition names can't be read: name paths within the project and the definition's scope",
            None,
            error,
        )
    })
}

/// [`present_inputs`], failing with the error that stopped it.
fn present(cx: &Context) -> Result<Option<Value>> {
    let mut request = cx.request().clone();
    // A definition without inputs (one `explore` proposes) has none to leave out; indexing would add `inputs: null`.
    let Some(inputs) = request["projection"]["definition"]
        .get_mut("inputs")
        .filter(|inputs| inputs.is_object())
    else {
        return Ok(Some(request));
    };
    let (mut declared, mut present) = (0, 0);
    let mut keep = |cx: &Context, value: &Value| -> Result<bool> {
        let Some(path) = value.as_str() else {
            return Ok(true);
        };
        declared += 1;
        let exists = if path.contains('*') {
            pattern_exists(cx, path)?
        } else {
            cx.subject_exists(path)?
        };
        present += usize::from(exists);
        Ok(exists)
    };
    if let Some(tsconfig) = inputs.get("tsconfig").cloned()
        && !keep(cx, &tsconfig)?
    {
        inputs.as_object_mut().map(|inputs| inputs.remove("tsconfig"));
    }
    let empty = |value: &Value| value.as_array().is_some_and(Vec::is_empty) || value.as_object().is_some_and(serde_json::Map::is_empty);
    for name in ["tsconfigs", "entrypoints"] {
        // Entry points written empty name nothing to leave out, and are kept for the helper to reject.
        let written_empty = name == "entrypoints" && inputs.get(name).is_some_and(empty);
        match inputs.get_mut(name) {
            Some(Value::Array(items)) => {
                let mut kept = vec![];
                for mut item in items.drain(..) {
                    // A package's subpath map, among several packages' entry points.
                    if let Value::Object(entries) = &mut item {
                        if keep_map(entries, |value| keep(cx, value))? {
                            kept.push(item);
                        }
                    } else if keep(cx, &item)? {
                        kept.push(item);
                    }
                }
                *items = kept;
            }
            Some(Value::Object(entries)) => {
                keep_map(entries, |value| keep(cx, value))?;
            }
            _ => {}
        }
        if !written_empty && inputs.get(name).is_some_and(empty) {
            inputs.as_object_mut().map(|inputs| inputs.remove(name));
        }
    }
    Ok((declared == 0 || present > 0).then_some(request))
}

/// Keeps the entries of a subpath map of `inputs.entrypoints` that `keep` finds present, with its `null`s, which exclude
/// subpaths, and a `null` for each it doesn't, while it still names a source: its `null`s alone, once the sources it named are gone, are no entry points.
/// A map that named no source, or still holds a value that is neither, is kept for the helper to reject. Whether the
/// map is kept.
fn keep_map(entries: &mut serde_json::Map<String, Value>, mut keep: impl FnMut(&Value) -> Result<bool>) -> Result<bool> {
    let named = names_source(entries);
    let mut kept = serde_json::Map::new();
    for (key, value) in std::mem::take(entries) {
        // A subpath whose source is missing stays out, so a pattern beside it doesn't reach it from another file.
        let value = if keep(&value)? { value } else { Value::Null };
        kept.insert(key, value);
    }
    let whole = !named || holds_entry(&kept);
    if whole {
        *entries = kept;
    }
    Ok(whole)
}

/// Whether a subpath map of `inputs.entrypoints` names a source path, rather than only `null`s that exclude subpaths.
fn names_source(entries: &serde_json::Map<String, Value>) -> bool {
    entries.values().any(Value::is_string)
}

/// Whether a subpath map of `inputs.entrypoints` holds anything but `null`s: a source path, or a value the helper
/// rejects.
fn holds_entry(entries: &serde_json::Map<String, Value>) -> bool {
    entries.values().any(|value| !value.is_null())
}

/// Whether an entry point pattern (`src/*.ts`) matches one of the revision's files, recording it as an anchor of the
/// subject, and as a missing input when it matches none. It is normalized as a path is (`./src/./*.ts` is `src/*.ts`, and `..` reaches a sibling
/// project), as the extractor resolves it.
fn pattern_exists(cx: &Context, pattern: &str) -> Result<bool> {
    let normalized = cx.repository_path(pattern)?;
    // The directory it names before its first `*` must be in a declared scope, or hold some of it: a pattern that can
    // reach nothing the extractor may examine is an error, as a path outside it is, not absence.
    if let Some(scope) = cx.scope() {
        let fixed = &normalized[..normalized.find('*').unwrap_or(normalized.len())];
        let directory = fixed.rsplit_once('/').map_or("", |(directory, _)| directory);
        let under = |path: &str, parent: &str| parent.is_empty() || path == parent || path.starts_with(&format!("{parent}/"));
        ensure!(
            scope.iter().any(|item| under(directory, item) || under(item, directory)),
            "{} read {normalized}, outside its declared scope ({}); declare it in the definition's scope",
            cx.extractor(),
            scope.join(", ")
        );
    }
    // A declaration counts through the module it declares too (`lib/*.js` reaches `lib/one.d.ts`), as the extractor
    // matches it.
    let exists = cx
        .repository_files()?
        .iter()
        .any(|file| pattern_matches(&normalized, file) || manifest::patterns::pattern_star(&normalized, file).is_some());
    // Matched with Node's subpath patterns rather than the SDK's glob grammar (subject_matches), so anchored directly.
    cx.subject_found(pattern, exists);
    Ok(exists)
}

/// Whether `file` matches `pattern` as Node's subpath patterns match: every `*` stands for the same text, which may
/// span directories.
pub(crate) fn pattern_matches(pattern: &str, file: &str) -> bool {
    let pieces: Vec<&str> = pattern.split('*').collect();
    let (Some(first), Some(last)) = (pieces.first(), pieces.last()) else {
        return false;
    };
    let fixed: usize = pieces.iter().map(|piece| piece.len()).sum();
    if pieces.len() < 2 || file.len() <= fixed || !file.starts_with(first) || !file.ends_with(last) {
        return false;
    }
    let extra = file.len() - fixed;
    extra.is_multiple_of(pieces.len() - 1)
        && file
            .get(first.len()..first.len() + extra / (pieces.len() - 1))
            .is_some_and(|star| pieces.join(star) == file)
}
