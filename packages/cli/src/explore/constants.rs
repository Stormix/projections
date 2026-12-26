//! The limits and word lists explore's proposers share.

/// Maximum bytes read from an entry point when checking whether it is a module.
pub(super) const MAX_ENTRY_SOURCE_BYTES: u64 = 256 * 1024;

/// The largest root manifest or setuptools file (`setup.py`, `setup.cfg`) read: they are a few kilobytes, and each is
/// read whole.
pub(super) const MAX_SETUP: u64 = 4 * 1024 * 1024;

/// Libraries below the root an extractor that reads one library at a time proposes at most (`python-public-api`,
/// `php-public-api`): a repository of many (a monorepo of plugins) lists the rest as not proposed, so a sweep doesn't
/// try them all. Which ones are proposed is [`super::rank`]'s order, not path order.
pub(super) const LIBRARIES_PROPOSED_AT_MOST: usize = 8;

/// Largest Prisma schema or manifest explore reads when proposing schema files.
pub(super) const MAX_PRISMA_DISCOVERY_FILE_BYTES: u64 = 32 * 1024 * 1024;

/// Projects below the root an extractor that reads one project's dependencies at a time proposes at most
/// (`python-dependencies`, `bundler-dependencies`, `mix-dependencies`; `bundler-dependencies`' gemspecs apart from its
/// lockfiles): a monorepo of many lists the rest as not proposed, so a sweep doesn't try them all. Which ones are
/// proposed is [`super::rank`]'s order, not path order.
pub(super) const PROJECTS_PROPOSED_AT_MOST: usize = 8;

/// Directories of test fixtures and test data whose files never propose a projection, named in any ASCII case:
/// `testdata`, the `testData` Kotlin and IntelliJ projects keep golden files in, and `Fixtures`.
pub(super) const FIXTURE_DIRECTORIES: &[&str] = &["testdata", "fixtures", "__fixtures__", "test-fixtures", "test_fixtures"];

/// Words that name a directory of projects nobody publishes: tests, fixtures, examples, demos, documentation (a docs
/// site's frozen snippets, `versioned_docs`), benchmarks and vendored code. A library under one ranks after every other
/// ([`super::rank`]). A directory matches when its name, or one of the words `-`, `_` or `.` separate in it, is one of
/// these: `integration-tests`, `versioned_docs`.
pub(super) const INCIDENTAL_DIRECTORY_WORDS: &[&str] = &[
    "test",
    "tests",
    "testing",
    "testdata",
    "e2e",
    "fixture",
    "fixtures",
    "example",
    "examples",
    "sample",
    "samples",
    "demo",
    "demos",
    "doc",
    "docs",
    "documentation",
    "website",
    "benchmark",
    "benchmarks",
    "vendor",
    "vendored",
    "third_party",
];

/// The most package manifests of a revision read to tell whether what a failed extraction couldn't find is one of its
/// packages' build output ([`super::typescript::unbuilt_output`]): a monorepo's packages, not every manifest of a
/// vendored tree.
pub(super) const MOST_MANIFESTS_READ: usize = 5_000;

/// The largest package manifest read for that, in bytes: a manifest is a few kilobytes.
pub(super) const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;

/// The largest environment file (`.github/projections/environment.json`) explore reads for its prepare steps, in
/// bytes: one declares a few steps.
pub(super) const MAX_ENVIRONMENT_BYTES: u64 = 1024 * 1024;
