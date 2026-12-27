//! Which fields a matched pair skips, against a made-up rule table: the
//! built-in schemas' marked fields are tested through extractions.

use super::{Fields, Presentation, Side};
use crate::data_rules::{DataRule, Field, FieldType};
use crate::model::{Collection, Fields as Data, ItemRef};
use projections_engine_verified::content::Skip;

const fn field(name: &'static str, presentation: bool) -> Field {
    Field {
        name,
        field_type: FieldType::String,
        required: false,
        presentation,
    }
}

static RULES: &[DataRule] = &[
    DataRule {
        schema: "graph/v0",
        vocabulary: None,
        collection: "entities",
        kinds: Some(&["service"]),
        fields: &[field("shown", true), field("fact", false)],
    },
    DataRule {
        schema: "graph/v0",
        vocabulary: Some("scenarios/v0"),
        collection: "entities",
        kinds: None,
        fields: &[field("styled", true)],
    },
];

fn item<'a>(kind: &'a str, data: &'a Data) -> ItemRef<'a> {
    ItemRef {
        collection: Collection::Entities,
        id: "a",
        kind,
        label: Some("A"),
        endpoints: None,
        data,
        label_format: None,
        label_parts: None,
        previous_ids: None,
        configured_ids: None,
        evidence: None,
        confidence: None,
    }
}

fn side(vocabularies: &[&'static str], declared: &[&str]) -> Side {
    Side {
        schema: "graph/v0",
        vocabularies: vocabularies.to_vec(),
        declared: declared
            .iter()
            .map(|field| Presentation {
                collection: Collection::Entities,
                kinds: None,
                field: (*field).to_owned(),
            })
            .collect(),
    }
}

/// The top-level fields a pair skips, sorted.
fn skipped(fields: &Fields, kinds: [&str; 2]) -> Vec<String> {
    let data = Data::new();
    let mut skip = Skip::new();
    fields.skip_with(RULES, &mut skip, &item(kinds[0], &data), &item(kinds[1], &data));
    skip.below.into_keys().collect()
}

#[test]
fn a_field_the_schema_marks_is_skipped_for_its_kinds_only() {
    let fields = Fields {
        before: side(&[], &[]),
        after: side(&[], &[]),
    };
    assert_eq!(skipped(&fields, ["service", "service"]), ["shown"]);
    assert!(skipped(&fields, ["queue", "queue"]).is_empty());
}

#[test]
fn a_field_is_presentation_only_where_it_is_for_both_versions() {
    let marked = Fields {
        before: side(&[], &[]),
        after: side(&[], &[]),
    };
    assert!(
        skipped(&marked, ["service", "queue"]).is_empty(),
        "a kind change leaves the mark behind"
    );
    let declared = Fields {
        before: side(&[], &[]),
        after: side(&[], &["shown"]),
    };
    assert_eq!(skipped(&declared, ["service", "queue"]), ["shown"], "marked before, declared after");
}

#[test]
fn a_vocabularys_mark_applies_only_where_it_is_declared() {
    let declared = Fields {
        before: side(&["scenarios/v0"], &[]),
        after: side(&["scenarios/v0"], &[]),
    };
    assert_eq!(skipped(&declared, ["queue", "queue"]), ["styled"]);
    let undeclared = Fields {
        before: side(&[], &[]),
        after: side(&[], &[]),
    };
    assert!(skipped(&undeclared, ["queue", "queue"]).is_empty());
}

#[test]
fn an_extraction_declared_field_is_skipped_only_when_both_sides_declare_it() {
    let both = Fields {
        before: side(&[], &["display", "before-only"]),
        after: side(&[], &["display", "after-only"]),
    };
    assert_eq!(skipped(&both, ["queue", "queue"]), ["display"]);
}
