//! Projection artifacts: definitions, extraction documents and comparison
//! documents, validated strictly, and read from disk without following links.

mod attribution;
mod builtin;
mod builtin_inputs;
mod comparison;
mod definition;
mod execution;
mod extraction;
mod io;
mod missing;
mod prepare_fields;
mod presentation;
mod relevance;
mod scripted;
mod tokens;
mod values;

pub use attribution::{AttributionNotices, attribution_notices, document_attribution_notices, ordered_notices};
pub use builtin::{BUILTIN_COMPARATORS, BuiltinComparator, builtin_comparator, builtin_comparator_ids, definition_builtin};
pub use comparison::{
    ComparatorFailed, DEFAULT_COMPARATOR, MAX_NOTICE_CHARS, MAX_NOTICES, checked_comparison, comparator_rules, compare_extractions,
    compare_extractions_from, compare_extractions_with, custom_comparator, default_comparator, default_comparator_options,
    default_comparison, load_comparator, notices, override_notice_of, pairing_mismatch, presence_summary, rules_interpreter,
    run_custom_comparator, run_custom_comparator_with_coverage, set_notices, validate_comparison, validate_comparison_with,
};
pub use definition::{COMPARATOR_DOCS, definition_sources, extraction_sources, scope, validate_definition};
pub use execution::validate_execution;
pub use extraction::{extractor_id, validate_extraction};
pub use io::{MAX_ARTIFACT_BYTES, MAX_DOCUMENT_BYTES, MAX_RESPONSE_BYTES, base64, byte_sha256, read_artifact, read_document};
pub use missing::{
    missing_input_clauses, missing_input_notice, missing_input_notices, missing_input_sentences, missing_inputs, revision_name,
    subject_absent,
};
pub(crate) use presentation::presentation_defaults;
pub use presentation::recorded_definition;
pub use relevance::{project_glob_fields, relevance_hints};
pub use values::{FieldError, error_pointer, locate, parse};
pub(crate) use values::{fields, identifier, object, plain_path, text};
