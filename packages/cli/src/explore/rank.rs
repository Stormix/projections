//! The order explore proposes a repository's libraries below its root in, for an extractor that proposes only
//! [`LIBRARIES_PROPOSED_AT_MOST`] of them. In path order a cap fills with whatever sorts first: a docs site's frozen
//! snippet projects (`docs/versioned_docs/...`) or a test's fixture libraries, leaving out the SDK the repository
//! publishes. So explore ranks them first by what it knows statically of each, most likely published first:
//!
//! 1. outside a directory of projects nobody publishes (tests, fixtures, examples, docs, vendored code:
//!    [`INCIDENTAL_DIRECTORY_WORDS`]);
//! 2. whose manifest names the package (`[project] name`, Composer's `name`), as a published one's does;
//! 3. shallower, fewer directories below the root;
//! 4. larger, more source files;
//!
//! then by path, so the order is the same on every run. The libraries past the cap are listed as not proposed with
//! where they ranked and why ([`past_the_cap`]).

use std::cmp::Reverse;

use super::constants::{INCIDENTAL_DIRECTORY_WORDS, LIBRARIES_PROPOSED_AT_MOST};

/// The ranking, in words, for the cap's message.
const RANKING: &str = "those outside test, fixture, example, docs and vendored directories first, then those whose manifest names them, then shallower ones, then those with more source files";

/// What explore knows of a library below the root, statically, to rank it by.
pub(super) struct Library<'a> {
    /// Its directory, relative to the project.
    pub directory: &'a str,
    /// The package name its manifest declares, if any.
    pub name: Option<String>,
    /// The source files it publishes.
    pub files: usize,
}

impl Library<'_> {
    /// Its place in the ranking: lower first.
    fn key(&self) -> (bool, bool, usize, Reverse<usize>, &str) {
        (
            incidental(self.directory).is_some(),
            self.name.is_none(),
            depth(self.directory),
            Reverse(self.files),
            self.directory,
        )
    }
}

/// The indices of `libraries` in rank order, most likely published first.
pub(super) fn order(libraries: &[Library]) -> Vec<usize> {
    let mut ranked: Vec<usize> = (0..libraries.len()).collect();
    ranked.sort_by(|a, b| libraries[*a].key().cmp(&libraries[*b].key()));
    ranked
}

/// The first directory of `directory`, a `/` path, that holds projects nobody publishes ([`INCIDENTAL_DIRECTORY_WORDS`]),
/// with the path up to it: `docs` for `docs/versioned_docs/version-0.18/quickstart`.
pub(super) fn incidental(directory: &str) -> Option<&str> {
    let mut end = 0;
    for segment in directory.split('/') {
        end += segment.len();
        if incidental_name(segment) {
            return Some(&directory[..end]);
        }
        end += 1;
    }
    None
}

/// Whether a directory named `name` holds projects nobody publishes: its name, or a word in it, is one of
/// [`INCIDENTAL_DIRECTORY_WORDS`].
fn incidental_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    INCIDENTAL_DIRECTORY_WORDS.contains(&name.as_str())
        || name.split(['-', '_', '.']).any(|word| INCIDENTAL_DIRECTORY_WORDS.contains(&word))
}

/// The directories `directory` is below the root.
fn depth(directory: &str) -> usize {
    directory.split('/').filter(|segment| !segment.is_empty()).count()
}

/// `count` and its noun: `one` when it is one, else `many`.
fn counted(count: usize, one: &str, many: &str) -> String {
    if count == 1 {
        format!("1 {one}")
    } else {
        format!("{count} {many}")
    }
}

/// Why `library`, ranked `place` (from 0) of `total`, isn't proposed: where it ranked and why, the ranking, and how to
/// add it.
pub(super) fn past_the_cap(library: &Library, place: usize, total: usize) -> String {
    let mut facts = Vec::new();
    if let Some(under) = incidental(library.directory) {
        facts.push(format!("under {under}/"));
    }
    match &library.name {
        Some(name) => facts.push(format!("named {name:?}")),
        None => facts.push("its manifest names no package".to_owned()),
    }
    facts.push(format!("{} deep", counted(depth(library.directory), "directory", "directories")));
    facts.push(counted(library.files, "source file", "source files"));
    format!(
        "a library past the {LIBRARIES_PROPOSED_AT_MOST} below the root explore proposes, ranked {} of {total} ({}); it proposes {RANKING}: write its definition by hand, with inputs.root {:?}",
        place + 1,
        facts.join(", "),
        library.directory
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library<'a>(directory: &'a str, name: Option<&str>, files: usize) -> Library<'a> {
        Library {
            directory,
            name: name.map(str::to_owned),
            files,
        }
    }

    #[test]
    fn published_looking_libraries_rank_first() {
        let libraries = [
            library("dagql/viztest/python", Some("viztest"), 2),
            library("docs/versioned_docs/version-0.18/app", Some("app"), 1),
            library("integration-tests/client", Some("client"), 9),
            library("sdk/python", Some("acme-sdk"), 40),
            library("sdk/python/codegen", Some("codegen"), 12),
            library("plugins/unnamed", None, 50),
            library("plugins/small", Some("small"), 3),
            library("plugins/large", Some("large"), 30),
        ];
        let ranked: Vec<&str> = order(&libraries).into_iter().map(|index| libraries[index].directory).collect();
        assert_eq!(
            ranked,
            [
                "sdk/python",
                "plugins/large",
                "plugins/small",
                "sdk/python/codegen",
                "dagql/viztest/python",
                "plugins/unnamed",
                "integration-tests/client",
                "docs/versioned_docs/version-0.18/app",
            ]
        );
    }

    #[test]
    fn a_directory_is_incidental_by_its_name_or_a_word_in_it() {
        assert_eq!(incidental("docs/versioned_docs/version-0.18/app"), Some("docs"));
        assert_eq!(incidental("site/versioned_docs/x"), Some("site/versioned_docs"));
        assert_eq!(incidental("packages/Test-Utils"), Some("packages/Test-Utils"));
        assert_eq!(incidental("third_party/lib"), Some("third_party"));
        assert_eq!(incidental("sdk/python"), None);
        assert_eq!(incidental("contest/latest"), None);
        assert_eq!(incidental("pytest-plugin"), None);
    }

    #[test]
    fn the_caps_message_says_where_and_why_a_library_ranked() {
        let reason = past_the_cap(&library("docs/versioned_docs/app", None, 1), 8, 11);
        assert!(
            reason.starts_with(&format!(
                "a library past the {LIBRARIES_PROPOSED_AT_MOST} below the root explore proposes, ranked 9 of 11 (under docs/, its manifest names no package, 3 directories deep, 1 source file); it proposes those outside test"
            )),
            "{reason}"
        );
        assert!(reason.ends_with(": write its definition by hand, with inputs.root \"docs/versioned_docs/app\""));
        let reason = past_the_cap(&library("plugins", Some("p"), 2), 8, 9);
        assert!(reason.contains("(named \"p\", 1 directory deep, 2 source files)"), "{reason}");
    }
}
