//! Write Projections extractors in Rust: the extractor request and process,
//! repository paths and extraction values. Every built-in extractor is written
//! with this crate and nothing else from Projections; see the README.

pub mod apart;
mod beneath;
mod context;
pub mod contract;
pub mod database;
mod declared_scope;
mod environment;
pub use environment::WINDOWS_BASE;
mod descriptor;
mod entry;
mod generation;
mod lines;
mod network;
pub mod numbers;
mod paths;
pub mod pipeline;
mod process;
pub mod programs;
mod publish;
pub mod redaction;
pub mod relevance;
mod report;
pub mod runner_globs;
mod say;
pub mod schema;
mod source;
#[cfg(any(test, feature = "testing"))]
pub mod testing;
mod tools;
mod values;
mod written;
mod yaml;

pub use beneath::{Link, LinkIdentity, link_beneath, open_beneath, read_link_beneath};
pub use context::{ComparisonRequest, Context, EXTRACTOR_CACHE, Invocation, MAX_REQUEST_BYTES, TOOLCHAIN_CACHES};
pub use contract::{DEFAULT_SCHEMA, PROTOCOL_VERSION};
pub use descriptor::{Access, Descriptor, Determinism, Program, Trust};
pub use entry::{run, run_with, serve, serve_with};
pub use generation::{Basis, Generations, MAX_BASIS_PART_BYTES, MAX_BASIS_PARTS, basis_digest, canonical_json, sha256};
pub use lines::{KeyLines, json_pointer};
pub use network::{Network, NetworkKind, OFFLINE_FROM_SNAPSHOT, OFFLINE_VARIABLES, Offline};
pub use paths::{
    Scratch, basename, canonical, exported_path, glob, globs, parent, path, project_path, read_beneath, read_file, read_json, read_source,
    relative_path, repository_files, repository_path, slashed, windows_reason, without_bom,
};
pub use process::{DEFAULT_STDOUT, Failure, MAX_STDERR, MAX_STDOUT, Output, TooMuchOutput, spawn, spawn_bounded, tool_failure};
/// Token estimates, from the reference estimator: `estimate_tokens(text, version, family)`, the versions it ships and
/// the newest of them. [`Context::estimate_tokens`] takes the version from the definition's `tokens`.
pub use projections_tokens::{
    Estimate as TokenEstimate, TokensError, estimate as estimate_tokens, latest as latest_token_estimator, versions as token_estimators,
};
pub use report::{Diagnostic, Failed, MAX_WARNINGS, Summaries, fail, failure_report, read_failure_report, take_warnings};
pub use source::{FileEntry, within};
#[allow(deprecated)]
pub use tools::{ToolCommand, execute, execute_reporting};
pub use values::{
    LabelFormat, array, database_extraction, exported, extraction, input, key, label_format, label_parts, normalize_extraction, object,
    parse_json, percent, pre_exported_schema, pre_exported_snapshot, relationship, review, stable, strings, text, unique_relationships,
};
pub use written::{Written, written_text};
pub use yaml::{parse_yaml, parse_yaml_documents, parse_yaml_within};
