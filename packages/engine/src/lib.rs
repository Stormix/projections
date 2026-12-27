//! The shared Projections Engine: strict JSON, extraction validation and
//! canonicalization, and comparison integrity, for native and Wasm hosts.

pub mod attribution;
mod canonical;
pub mod change_counts;
mod comparison;
pub mod context;
mod data_rules;
#[cfg(all(target_arch = "wasm32", feature = "abi"))]
mod memory;
pub mod model;
pub mod pairing;
mod parse;
pub mod presence;
pub mod review;
pub mod revision;
mod validate;
pub mod volatility;
#[cfg(all(target_arch = "wasm32", feature = "abi"))]
mod wasm;

use std::cmp::Ordering;

pub use change_counts::{ChangeCounts, CountedChange, change_counts};
pub use data_rules::{DATA_RULES, DataRule, Field, FieldType, Record, VOCABULARIES};
pub use model::{
    Change, Collection, Comparison, Context, Correspondence, Counts, Datum, Entity, Extraction, Fields, Group, ItemRef, Number,
    Relationship, Reverse, Side, Status, Step, StepKind,
};
pub use pairing::{Pairing, extraction_definition, pairing};
pub use parse::{
    DeferredJson, attribution as attribution_of, attribution_json, canonical, canonicalize, check_comparison, content, content_value,
    count_changes, diagnostic_response, handle, normalize, parse_json, revision as validate_revision, semantic, validate_comparison,
};
pub use presence::{Presence, PresenceChange, SidePresence, Transition, presence_change};
/// The Engine's formally verified decisions (see `VERIFICATION.md`).
pub use projections_engine_verified as verified;
pub use review::{Review, review};
pub use validate::{MAX_ENTITIES, MAX_EXTRACTION_BYTES, MAX_RELATIONSHIPS, SCHEMAS};

/// The two collections, in the order every pass runs over them.
pub const COLLECTIONS: [&str; 2] = ["entities", "relationships"];

/// Engine request ABI version, independent of the wire protocol version.
pub const ABI_VERSION: u32 = 0;
pub const PROTOCOL_VERSION: u32 = 0;
/// Room for a raw artifact at its ceiling ([`MAX_JSON_BYTES`]) escaped as a JSON
/// string, which at most doubles it (each `"`, `\` and whitespace control character
/// becomes two bytes), and the request's other fields.
pub const MAX_REQUEST_BYTES: usize = 2 * MAX_JSON_BYTES + 1024 * 1024;
/// Room for a saved document at its ceiling, parsed.
pub const MAX_RESPONSE_BYTES: usize = 384 * 1024 * 1024;
/// A raw saved artifact: room for a comparison of two extractions at their
/// ceiling ([`MAX_EXTRACTION_BYTES`]) and 64 MiB more.
pub const MAX_JSON_BYTES: usize = 2 * MAX_EXTRACTION_BYTES + 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub code: String,
    pub path: String,
    pub message: String,
}

impl Diagnostic {
    pub fn new(code: &str, path: &str, message: &str) -> Self {
        Self {
            code: code.to_owned(),
            path: path.to_owned(),
            message: message.to_owned(),
        }
    }
}

impl std::fmt::Display for Diagnostic {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let path = if self.path.is_empty() { "/" } else { &self.path };
        write!(formatter, "{} at {path}: {}", self.code, self.message)
    }
}

pub type Failure = Vec<Diagnostic>;

pub fn fail(code: &str, path: &str, message: &str) -> Failure {
    vec![Diagnostic::new(code, path, message)]
}

pub fn pointer(path: &str, key: &str) -> String {
    format!("{path}/{}", key.replace('~', "~0").replace('/', "~1"))
}

/// A JSON Pointer that is built only when a diagnostic names it: a pointer already built, and the keys and indices
/// below it, borrowed from the readers' stack. Readers walk every value of a large extraction, and almost none fail,
/// so building each value's pointer up front (`pointer`) was most of their work. `render` builds what `pointer` would.
#[derive(Clone, Copy)]
pub(crate) enum Path<'a> {
    Built(&'a str),
    Key(&'a Path<'a>, &'a str),
    Index(&'a Path<'a>, usize),
}

impl<'a> Path<'a> {
    pub(crate) fn key<'b>(&'b self, key: &'b str) -> Path<'b> {
        Path::Key(self, key)
    }

    pub(crate) fn index<'b>(&'b self, index: usize) -> Path<'b> {
        Path::Index(self, index)
    }
}

/// Where a value is, as a diagnostic reports it: a JSON Pointer built (`str`) or still to build (`Path`).
pub(crate) trait JsonPointer {
    fn render(&self) -> String;
}

impl JsonPointer for str {
    fn render(&self) -> String {
        self.to_owned()
    }
}

impl JsonPointer for String {
    fn render(&self) -> String {
        self.clone()
    }
}

impl JsonPointer for Path<'_> {
    fn render(&self) -> String {
        match self {
            Path::Built(path) => (*path).to_owned(),
            Path::Key(parent, key) => pointer(&parent.render(), key),
            Path::Index(parent, index) => pointer(&parent.render(), &index.to_string()),
        }
    }
}

/// `fail` at a pointer built or still to build.
pub(crate) fn fail_at(code: &str, path: &(impl JsonPointer + ?Sized), message: &str) -> Failure {
    fail(code, &path.render(), message)
}

/// Orders IDs by UTF-16 code units, as JavaScript and RFC 8785 do.
pub fn utf16_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `bytes` in whole mebibytes, for messages: `128 MiB`.
pub(crate) fn mib(bytes: usize) -> String {
    format!("{} MiB", bytes / (1024 * 1024))
}
