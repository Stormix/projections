//! The order explore proposes a repository's projects below its root in, for an extractor that proposes only a few of
//! them: [`LIBRARIES_PROPOSED_AT_MOST`] libraries for one that reads a library's public API,
//! [`PROJECTS_PROPOSED_AT_MOST`] projects for one that reads a project's dependencies. In path order a cap fills with
//! whatever sorts first: a docs site's frozen snippet projects (`docs/versioned_docs/...`) or a test's fixture
//! libraries, leaving out the SDK the repository publishes. So explore ranks them first by what it knows statically of
//! each, most likely published first:
//!
//! 1. outside a directory of projects nobody publishes (tests, fixtures, examples, docs, vendored code:
//!    [`INCIDENTAL_DIRECTORY_WORDS`]);
//! 2. whose manifest names the package (`[project] name`, Composer's `name`, a gemspec, Mix's `app`), as a published
//!    one's does;
//! 3. shallower, fewer directories below the root;
//! 4. larger ([`Size`]): a library with more source files, a project that tracks a lockfile;
//!
//! then by path, so the order is the same on every run. The projects past the cap are listed as not proposed with
//! where they ranked, why, and the input to define one with by hand ([`capped`]).

use std::cmp::Reverse;

use super::constants::{INCIDENTAL_DIRECTORY_WORDS, LIBRARIES_PROPOSED_AT_MOST, PROJECTS_PROPOSED_AT_MOST};

/// The ranking's first three criteria, in words, for the cap's message; [`Size::criterion`] is the fourth.
const RANKING: &str =
    "those outside test, fixture, example, docs and vendored directories first, then those whose manifest names them, then shallower ones";

/// What explore knows of a project below the root, statically, to rank it by.
pub(super) struct Project<'a> {
    /// Its directory, relative to the project.
    pub directory: &'a str,
    /// The package name its manifest declares, if any.
    pub name: Option<String>,
    /// How large it is, the ranking's fourth criterion.
    pub size: Size,
    /// The value of the input that names it in a definition written by hand ([`Cap::input`]): its directory, or the
    /// file the extractor reads.
    pub input: &'a str,
}

/// How large a project is, the ranking's fourth criterion: larger first.
#[derive(Clone, Copy)]
pub(super) enum Size {
    /// The source files a library publishes, for an extractor that reads its public API: more first.
    SourceFiles(usize),
    /// Whether a project tracks a lockfile, for an extractor that reads its dependencies: one that does first, since
    /// its picture holds every package it resolves, not only those its manifest declares.
    Lockfile(bool),
}

impl Size {
    /// Larger is higher.
    fn amount(self) -> usize {
        match self {
            Size::SourceFiles(files) => files,
            Size::Lockfile(tracked) => usize::from(tracked),
        }
    }

    /// The criterion, in words, for the cap's message.
    fn criterion(self) -> &'static str {
        match self {
            Size::SourceFiles(_) => "then those with more source files",
            Size::Lockfile(_) => "then those that track a lockfile",
        }
    }

    /// The fact, in words, for the cap's message.
    fn fact(self) -> String {
        match self {
            Size::SourceFiles(files) => counted(files, "source file", "source files"),
            Size::Lockfile(true) => "tracks a lockfile".to_owned(),
            Size::Lockfile(false) => "tracks no lockfile".to_owned(),
        }
    }
}

/// What an extractor's proposer caps: what it calls one of the projects, the most it proposes, and the input that
/// names one in a definition.
pub(super) struct Cap {
    /// One of them, in words: `library`, `project`, `gemspec`.
    pub noun: &'static str,
    /// Proposed at most.
    pub most: usize,
    /// The input that names one: `root`, `lockfile`, `gemspec`.
    pub input: &'static str,
}

/// A public API extractor's cap on the libraries it proposes below the root, each named by `inputs.root`.
pub(super) const LIBRARIES: Cap = Cap {
    noun: "library",
    most: LIBRARIES_PROPOSED_AT_MOST,
    input: "root",
};

/// A dependency extractor's cap on the projects it proposes below the root, each named by `input`.
pub(super) const fn projects(noun: &'static str, input: &'static str) -> Cap {
    Cap {
        noun,
        most: PROJECTS_PROPOSED_AT_MOST,
        input,
    }
}

impl Project<'_> {
    /// Its place in the ranking: lower first.
    fn key(&self) -> (bool, bool, usize, Reverse<usize>, &str) {
        (
            incidental(self.directory).is_some(),
            self.name.is_none(),
            depth(self.directory),
            Reverse(self.size.amount()),
            self.directory,
        )
    }
}

/// The indices of `projects` in rank order, most likely published first.
pub(super) fn order(projects: &[Project]) -> Vec<usize> {
    let mut ranked: Vec<usize> = (0..projects.len()).collect();
    ranked.sort_by(|a, b| projects[*a].key().cmp(&projects[*b].key()));
    ranked
}

/// The indices of `projects` in rank order, each with `None` when `cap` proposes it, else why not ([`past_the_cap`]).
pub(super) fn capped(projects: &[Project], cap: &Cap) -> Vec<(usize, Option<String>)> {
    order(projects)
        .into_iter()
        .enumerate()
        .map(|(place, index)| {
            let reason = (place >= cap.most).then(|| past_the_cap(&projects[index], place, projects.len(), cap));
            (index, reason)
        })
        .collect()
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

/// Why `project`, ranked `place` (from 0) of `total`, isn't proposed under `cap`: where it ranked and why, the
/// ranking, and how to add it.
fn past_the_cap(project: &Project, place: usize, total: usize, cap: &Cap) -> String {
    let mut facts = Vec::new();
    if let Some(under) = incidental(project.directory) {
        facts.push(format!("under {under}/"));
    }
    match &project.name {
        Some(name) => facts.push(format!("named {name:?}")),
        None => facts.push("its manifest names no package".to_owned()),
    }
    facts.push(format!("{} deep", counted(depth(project.directory), "directory", "directories")));
    facts.push(project.size.fact());
    format!(
        "a {} past the {} below the root explore proposes, ranked {} of {total} ({}); it proposes {RANKING}, {}: write its definition by hand, with inputs.{} {:?}",
        cap.noun,
        cap.most,
        place + 1,
        facts.join(", "),
        project.size.criterion(),
        cap.input,
        project.input
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library<'a>(directory: &'a str, name: Option<&str>, files: usize) -> Project<'a> {
        Project {
            directory,
            name: name.map(str::to_owned),
            size: Size::SourceFiles(files),
            input: directory,
        }
    }

    fn project<'a>(directory: &'a str, name: Option<&str>, locked: bool) -> Project<'a> {
        Project {
            directory,
            name: name.map(str::to_owned),
            size: Size::Lockfile(locked),
            input: directory,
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
        let reason = past_the_cap(&library("docs/versioned_docs/app", None, 1), 8, 11, &LIBRARIES);
        assert!(
            reason.starts_with(&format!(
                "a library past the {LIBRARIES_PROPOSED_AT_MOST} below the root explore proposes, ranked 9 of 11 (under docs/, its manifest names no package, 3 directories deep, 1 source file); it proposes those outside test"
            )),
            "{reason}"
        );
        assert!(reason.ends_with(": write its definition by hand, with inputs.root \"docs/versioned_docs/app\""));
        let reason = past_the_cap(&library("plugins", Some("p"), 2), 8, 9, &LIBRARIES);
        assert!(reason.contains("(named \"p\", 1 directory deep, 2 source files)"), "{reason}");
    }

    #[test]
    fn projects_that_track_a_lockfile_rank_before_those_that_dont() {
        let projects = [
            project("docs/snippet", Some("snippet"), true),
            project("tools/unlocked", Some("unlocked"), false),
            project("tools/locked", Some("locked"), true),
            project("services/unnamed", None, true),
        ];
        let ranked: Vec<&str> = order(&projects).into_iter().map(|index| projects[index].directory).collect();
        assert_eq!(ranked, ["tools/locked", "tools/unlocked", "services/unnamed", "docs/snippet"]);
    }

    #[test]
    fn every_project_past_the_cap_says_why_and_how_to_define_it() {
        let directories: Vec<String> = (0..=PROJECTS_PROPOSED_AT_MOST).map(|index| format!("aa/a{index}")).collect();
        let mut found: Vec<Project> = directories.iter().map(|directory| project(directory, None, false)).collect();
        found.push(project("sdk/python", Some("acme"), true));
        let ranked = capped(&found, &projects("project", "root"));
        assert_eq!(ranked.len(), found.len());
        assert_eq!((ranked[0].0, ranked[0].1.is_none()), (found.len() - 1, true));
        let reasons: Vec<&String> = ranked.iter().filter_map(|(_, reason)| reason.as_ref()).collect();
        assert_eq!(reasons.len(), found.len() - PROJECTS_PROPOSED_AT_MOST);
        assert_eq!(
            reasons[0],
            &format!(
                "a project past the {PROJECTS_PROPOSED_AT_MOST} below the root explore proposes, ranked {} of {} (its manifest names no package, 2 directories deep, tracks no lockfile); it proposes {RANKING}, then those that track a lockfile: write its definition by hand, with inputs.root \"aa/a7\"",
                PROJECTS_PROPOSED_AT_MOST + 1,
                found.len()
            )
        );
    }
}
