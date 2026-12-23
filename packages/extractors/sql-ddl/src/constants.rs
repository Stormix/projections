//! The library's limits.

/// How many statements not read [`crate::Database`] lists in `metadata.skipped`; the rest are counted. A pg_dump of a
/// large database holds thousands of functions and triggers, which would otherwise outweigh its tables.
pub const MAX_LISTED_SKIPPED: usize = 500;

/// How many bytes of a SQL file are read, as [`projections_extractor_sdk::Context::read_source`] reads a source.
pub const MAX_SOURCE_BYTES: usize = 32 * 1024 * 1024;

/// The byte order mark a file may start with, which isn't its text.
pub const BYTE_ORDER_MARK: char = '\u{feff}';

/// How many statements not read, and notes, are reported one diagnostic each; the rest are summed up in one.
pub const MAX_DIAGNOSTICS: usize = 20;

/// How many characters of a statement not read are listed: its kind and the start of its text say which it is, and a
/// minified file's one line can hold thousands of statements.
pub const MAX_PREVIEW_CHARS: usize = 160;

/// How many columns of an unknown type [`crate::Database`] lists in `metadata.unknownTypes`; the rest are counted.
pub const MAX_LISTED_UNKNOWN_TYPES: usize = 500;

/// How deep [`crate::types::declarations`] reads string literals and dollar-quoted bodies nested in each other: past
/// this their text is passed over, so pathological quoting can't make it recurse without bound.
pub const MAX_NESTING: usize = 8;

/// How many bytes of a range type's name PostgreSQL keeps before `_multirange` when the name has no `range` in it
/// (`NAMEDATALEN - 12`), so its multirange type's name fits in an identifier.
pub const MULTIRANGE_BASE_BYTES: usize = 52;

/// How many digits a Reylo Migrate migration's name starts with: the UTC time it was written, `yyyymmddhhmmss`.
pub const REYLO_TIMESTAMP_DIGITS: usize = 14;

/// The newest version of Reylo Migrate's lock whose migrations are listed as [`crate::Layout::Reylo`] reads them:
/// version 2 differs from 1 only by a line it doesn't read.
pub const REYLO_LOCK_VERSION: u64 = 2;
