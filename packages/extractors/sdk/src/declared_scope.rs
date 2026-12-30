//! The scope a request declares (`repository.declaredScope`), with its globs as written: the runner's own matcher
//! (packages/cli/src/runtime/scope.rs), so a subject anchor is checked against it as the runner reads it.

use globset::GlobMatcher;

/// The characters that make a scope's path a glob rather than a file or directory, as the runner reads them.
const GLOB_CHARACTERS: &[char] = &['*', '?', '[', '{'];

/// The endings of a glob that hold every path inside the directory the rest of it names, so a subject anchor may name
/// that directory: `notes/**`, `packages/*` and `src/**/*` each hold anything inside theirs.
const COVERING_ENDINGS: &[&str] = &["/**/*", "/**", "/*"];

/// `glob` as a matcher, or `None` when the runner's matcher doesn't compile it, as for alternatives nested past
/// [`crate::runner_globs::MAX_ALTERNATES_DEPTH`]: such an entry names only the path it is.
fn matcher(glob: &str) -> Option<GlobMatcher> {
    crate::runner_globs::matcher(glob)
}

/// Whether the glob `entry` holds everything inside the directory `path`: it ends in one of [`COVERING_ENDINGS`] and
/// the rest of it, as a glob (a path without a wildcard matches only itself), matches `path` (`notes/**` covers
/// `notes`, but not `notesx`).
fn covers(entry: &str, path: &str) -> bool {
    COVERING_ENDINGS
        .iter()
        .filter_map(|ending| entry.strip_suffix(ending))
        .any(|rest| matcher(rest).is_some_and(|rest| rest.is_match(path)))
}

/// Whether `path` (repository-relative) is within `scope` as the runner reads a declared one: it is, or is inside, one
/// of its files or directories, or it or a directory holding it matches one of its globs, or it is a directory one of
/// its globs covers, whose files the revision's listing then holds every one of.
pub(crate) fn within_declared(scope: &[String], path: &str) -> bool {
    scope.iter().any(|entry| {
        if entry.is_empty() || path == entry || path.strip_prefix(entry.as_str()).is_some_and(|rest| rest.starts_with('/')) {
            return true;
        }
        let Some(matcher) = matcher(entry).filter(|_| entry.contains(GLOB_CHARACTERS)) else {
            return false;
        };
        matcher.is_match(path) || covers(entry, path) || path.match_indices('/').any(|(at, _)| matcher.is_match(&path[..at]))
    })
}
