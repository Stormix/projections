//! An `execution.scope` that names globs as well as files and directories (`adapters/*/package.json`,
//! `**/build.gradle.kts`, `packages/features/**/tasker/trigger`): what the extractor may read, exactly, and still right
//! when a matching file or directory is added. Each revision's own files resolve a scope's globs to the paths they
//! match there ([`expand`]), so everything that holds a scope to paths (the extractor's request, the SDKs' read filter,
//! a sparse workspace, `check`'s verification copy and the scope's cache key) reads only those, whichever SDK version an
//! extractor bundles. A path is within a scope when a path it names, or a glob, holds it ([`within`]).

use globset::GlobMatcher;

/// The characters that make a scope's path a glob, as relevance hints write them.
const GLOB_CHARACTERS: &[char] = &['*', '?', '[', '{'];

/// The endings of a glob that hold every path inside the directory the rest of it names, so a subject anchor may name
/// that directory: `notes/**`, `packages/*` and `src/**/*` each hold anything inside theirs.
#[cfg(test)]
const COVERING_ENDINGS: &[&str] = &["/**/*", "/**", "/*"];

/// What a scope whose globs match nothing in a revision names there, unless the revision holds it ([`nothing`]): a path
/// no reader finds, so every reader of the scope reads nothing. An empty list of paths would read as no scope, the
/// whole revision, to Git's pathspecs.
pub const NOTHING: &str = ".projections-scope-matches-nothing";

/// Whether a scope's path is a glob rather than a file or directory.
pub fn is_glob(path: &str) -> bool {
    path.contains(GLOB_CHARACTERS)
}

/// Whether a scope's path can be one: no `\\` or NUL, and a glob that compiles.
pub fn valid(path: &str) -> bool {
    !path.contains(['\\', '\0']) && (!is_glob(path) || matcher(path).is_some())
}

/// A scope's glob as a matcher: `*` and `?` stay within one path segment, `**` spans any. `None` for a glob that
/// doesn't compile, which then names only the path it is, as one whose alternatives nest past
/// [`projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH`] (globset would panic compiling some of those).
pub fn matcher(glob: &str) -> Option<GlobMatcher> {
    projections_extractor_sdk::runner_globs::matcher(glob)
}

/// Whether `path` is within `scope` (repository-relative, as `effective_scope` gives it): it is, or is inside, one of
/// its files or directories, or it or a directory holding it matches one of its globs.
pub fn within(scope: &[String], path: &str) -> bool {
    scope.iter().any(|entry| within_entry(entry, path))
}

/// Whether `path` is within one scope entry, as the path it names (a built-in's inferred `db/[tenant]/schema.prisma`
/// is one), else as a glob: see [`within`].
fn within_entry(entry: &str, path: &str) -> bool {
    if inside(entry, path) {
        return true;
    }
    let Some(matcher) = matcher(entry).filter(|_| is_glob(entry)) else {
        return false;
    };
    matcher.is_match(path) || path.match_indices('/').any(|(at, _)| matcher.is_match(&path[..at]))
}

/// Whether `path` is within `scope` (as declared) for a subject anchor, the reference the SDKs' anchor checks port:
/// it is ([`within`]), or it is a directory one of its globs covers ([`covers`]), whose files the revision's listing
/// then holds every one of.
#[cfg(test)]
pub fn holds_anchor(scope: &[String], path: &str) -> bool {
    within(scope, path) || scope.iter().any(|entry| covers(entry, path))
}

/// Whether the glob `entry` holds everything inside the directory `path`: it ends in one of [`COVERING_ENDINGS`] and
/// the rest of it, as a glob (a path without a wildcard matches only itself), matches `path` (`notes/**` and `notes/*`
/// cover `notes`, `src/**/*.rs` doesn't cover `src`, and neither covers `notesx`).
#[cfg(test)]
fn covers(entry: &str, path: &str) -> bool {
    is_glob(entry)
        && matcher(entry).is_some()
        && COVERING_ENDINGS
            .iter()
            .filter_map(|ending| entry.strip_suffix(ending))
            .any(|rest| matcher(rest).is_some_and(|rest| rest.is_match(path)))
}

/// Whether `path` is `entry` or inside it, both taken as the paths they name.
fn inside(entry: &str, path: &str) -> bool {
    entry.is_empty() || path == entry || path.strip_prefix(entry).is_some_and(|rest| rest.starts_with('/'))
}

/// [`NOTHING`], or, should a revision hold a path by that name, a longer one it doesn't.
fn nothing(files: &[String]) -> String {
    let mut name = NOTHING.to_owned();
    while files.iter().any(|file| inside(&name, file)) {
        name.push('-');
    }
    name
}

/// `scope` as the paths a revision whose files are `files` (repository-relative) holds: its files and directories as
/// they are, and each glob as the paths it matches there, a directory it matches named once for everything in it
/// rather than file by file. Sorted, each once; a path inside another left out. A glob that matches nothing adds
/// nothing, so a scope whose globs all do is [`NOTHING`]: the extractor reads nothing, never everything.
pub fn expand(scope: &[String], files: &[String]) -> Vec<String> {
    let mut paths: Vec<String> = Vec::new();
    for entry in scope {
        // A path that looks like a glob but names what the revision holds is that path, as one a built-in infers.
        if !is_glob(entry) || files.iter().any(|file| inside(entry, file)) {
            paths.push(entry.clone());
            continue;
        }
        let Some(matcher) = matcher(entry) else { continue };
        for file in files {
            // The outermost directory holding it that matches, else the file itself.
            let directory = file
                .match_indices('/')
                .map(|(at, _)| &file[..at])
                .find(|directory| matcher.is_match(directory));
            if let Some(matched) = directory.or_else(|| matcher.is_match(file).then_some(file.as_str())) {
                paths.push(matched.to_owned());
            }
        }
    }
    let held: std::collections::BTreeSet<String> = paths.into_iter().collect();
    // A path inside another is the other's: one of its directories is held too.
    let outermost: Vec<String> = held
        .iter()
        .filter(|path| !path.match_indices('/').any(|(at, _)| held.contains(&path[..at])))
        .cloned()
        .collect();
    if outermost.is_empty() {
        return vec![nothing(files)];
    }
    outermost
}

/// A resolved `scope` with the build outputs the extractor is given (`{path}`, repository-relative): in its scope (they
/// must be), though Git, which resolved its globs, doesn't hold them.
pub fn with_outputs(scope: &[String], outputs: &[serde_json::Value]) -> Vec<String> {
    let mut paths = scope.to_vec();
    let given = outputs.iter().filter_map(|output| output["path"].as_str());
    paths.extend(given.filter(|path| !within(scope, path)).map(str::to_owned));
    paths.sort();
    paths
}

#[cfg(test)]
mod corpus;

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|path| (*path).to_owned()).collect()
    }

    #[test]
    fn a_scopes_globs_resolve_to_the_paths_a_revision_holds() {
        let files = strings(&[
            "adapters/bun/package.json",
            "adapters/bun/src/index.ts",
            "adapters/deno/package.json",
            "app/build.gradle.kts",
            "core/data/build.gradle.kts",
            "jsr.json",
            "packages/features/billing/tasker/trigger/run.ts",
            "packages/features/billing/tasker/trigger/nested/deep.ts",
            "packages/features/mail/tasker/trigger/send.ts",
            "packages/features/mail/index.ts",
            "settings.gradle.kts",
            "src/index.ts",
            "src/hono.ts",
            "src/router/index.ts",
        ]);
        // hono: files matched one by one, and plain paths as they are.
        assert_eq!(
            expand(&strings(&["jsr.json", "adapters/*/package.json", "src/*.ts"]), &files),
            strings(&[
                "adapters/bun/package.json",
                "adapters/deno/package.json",
                "jsr.json",
                "src/hono.ts",
                "src/index.ts"
            ])
        );
        // nowinandroid: `**` at any depth, the root's included.
        assert_eq!(
            expand(&strings(&["settings.gradle.kts", "**/build.gradle.kts"]), &files),
            strings(&["app/build.gradle.kts", "core/data/build.gradle.kts", "settings.gradle.kts"])
        );
        // cal.com: a directory a glob matches is named once, and holds everything in it.
        assert_eq!(
            expand(&strings(&["packages/features/**/tasker/trigger"]), &files),
            strings(&["packages/features/billing/tasker/trigger", "packages/features/mail/tasker/trigger"])
        );
        // A glob that matches nothing reads nothing; a path inside another is the other's.
        assert_eq!(expand(&strings(&["**/*.kt"]), &files), [NOTHING]);
        assert_eq!(expand(&strings(&["src", "src/*.ts"]), &files), strings(&["src"]));
        // Paths it resolves to are taken as named, brackets and all: `src/[id]` holds nothing of `src/i`.
        let routes = strings(&["src/[id]/page.tsx", "src/i/page.tsx", "db/[tenant]/schema.prisma"]);
        assert_eq!(
            expand(&strings(&["src/*/page.tsx"]), &routes),
            strings(&["src/[id]/page.tsx", "src/i/page.tsx"])
        );
        // A path a built-in infers is the path it names, though it reads as a glob.
        assert_eq!(
            expand(&strings(&["db/[tenant]/schema.prisma"]), &routes),
            strings(&["db/[tenant]/schema.prisma"])
        );
        assert!(within(&strings(&["db/[tenant]/schema.prisma"]), "db/[tenant]/schema.prisma"));
        // Matching nothing names a path the revision doesn't hold.
        let held = strings(&[NOTHING]);
        assert_eq!(expand(&strings(&["**/*.kt"]), &held), [format!("{NOTHING}-")]);
    }

    #[test]
    fn a_path_is_within_a_scope_by_its_paths_or_globs() {
        let scope = strings(&["jsr.json", "adapters/*/package.json", "packages/features/**/tasker/trigger"]);
        assert!(within(&scope, "jsr.json"));
        assert!(within(&scope, "adapters/node/package.json"));
        assert!(!within(&scope, "adapters/node/src/index.ts"));
        assert!(within(&scope, "packages/features/new/tasker/trigger/run.ts"));
        assert!(!within(&scope, "packages/features/new/index.ts"));
        assert!(within(&strings(&["src"]), "src/a/b.ts"));
        // Build outputs the extractor is given join the paths its globs matched.
        let outputs = [
            serde_json::json!({"path": "ignored/report.txt"}),
            serde_json::json!({"path": "src/x.ts"}),
        ];
        assert_eq!(with_outputs(&strings(&["src"]), &outputs), strings(&["ignored/report.txt", "src"]));
        assert!(!within(&strings(&["src"]), "srcs/a.ts"));
    }

    #[test]
    fn alternatives_nested_too_deep_name_only_the_path_they_are() {
        let nested = |depth: usize| format!("{}x{}", "{a,".repeat(depth), "}".repeat(depth));
        let files = strings(&["a", "x", "y"]);
        let deepest = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH);
        assert!(valid(&deepest));
        assert_eq!(expand(std::slice::from_ref(&deepest), &files), strings(&["a", "x"]));
        assert!(within(std::slice::from_ref(&deepest), "x/y.txt"));
        // One deeper, globset would panic compiling it: a definition can't declare it, and it matches only itself.
        let past = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH + 1);
        assert!(!valid(&past));
        assert_eq!(expand(std::slice::from_ref(&past), &files), [NOTHING]);
        assert_eq!(
            expand(std::slice::from_ref(&past), std::slice::from_ref(&past)),
            std::slice::from_ref(&past)
        );
        assert!(!within(std::slice::from_ref(&past), "x") && within(std::slice::from_ref(&past), &past));
        assert!(!holds_anchor(std::slice::from_ref(&past), "a"));
    }
}
