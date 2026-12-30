//! The extractor SDKs' `well-formed` conformance cases (`packages/schemas/fixtures/sdk/well-formed.json`), generated
//! from the Engine: each case's extraction is read as the Engine reads one (strict JSON, then the extraction), and its
//! first diagnostic, kind and path, is recorded beside the shared message a harness says for it. The cases cover only
//! the structure every harness promises: closed fields, number and nesting bounds, `missingInputs`, and the shape of
//! `volatile` and `presentation`. Schema names, vocabularies, bases, tolerances and what volatile declarations mean are
//! the Engine's to check, so no case is about them, and a case whose first diagnostic is one fails here.
//!
//! `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-sdk --test well_formed` rewrites the file. Without
//! it, the test fails when the Engine's first diagnostic for any case is no longer the one the file records.

use projections_engine::{Diagnostic, normalize, parse_json};
use projections_extractor_sdk::contract::messages::{
    EXTRACTION_UNKNOWN_FIELD, WELL_FORMED_DECLARATIONS, WELL_FORMED_ITEM_FIELD, WELL_FORMED_MISSING_INPUT, WELL_FORMED_MISSING_INPUT_COUNT,
    WELL_FORMED_MISSING_INPUT_TWICE, WELL_FORMED_NESTING, WELL_FORMED_NUMBER,
};
use serde_json::{Value, json};

/// The most missing inputs an extraction names.
const MAX_MISSING_INPUTS: usize = 256;

/// The most Unicode scalar values one missing input has.
const MAX_MISSING_INPUT_SCALARS: usize = 1024;

/// The deepest a value nests, the document being level 0.
const MAX_DEPTH: usize = 50;

/// How deep an entity's `data` is: the document, `entities`, the entity, then `data`.
const DATA_DEPTH: usize = 3;

/// The largest safe integer, which JavaScript's numbers hold exactly.
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// An extraction's optional fields, as the shared message for a field it doesn't have lists them.
const OPTIONAL_FIELDS: &str = "metadata, missingInputs, presence, presentation, vocabularies, volatile";

/// A well-formed extraction each case changes.
fn base() -> Value {
    json!({
        "protocolVersion": 0,
        "schema": "graph/v0",
        "entities": [
            {"id": "api", "kind": "service", "label": "api"},
            {"id": "db", "kind": "service", "label": "db"}
        ],
        "relationships": [{"id": "calls:api->db", "kind": "calls", "from": "api", "to": "db"}]
    })
}

/// The base extraction with `fields` set on the document.
fn with(fields: Value) -> Value {
    let mut extraction = base();
    for (key, value) in fields.as_object().expect("fields are an object") {
        extraction[key] = value.clone();
    }
    extraction
}

/// The base extraction with `fields` set on the entity `api` (`/entities/0`) as well as on the document.
fn with_entity(entity: Value, fields: Value) -> Value {
    let mut extraction = with(fields);
    for (key, value) in entity.as_object().expect("fields are an object") {
        extraction["entities"][0][key] = value.clone();
    }
    extraction
}

/// The base extraction whose `api` entity's evidence is at `location`. Numbers past the safe integers in an item's
/// `data` or the `metadata` are written exactly (`{"exactNumber": "<text>"}`, decision 0064), so the bound is checked
/// where nothing is written that way.
fn located(location: Value, fields: Value) -> Value {
    with_entity(
        json!({"evidence": [{"kind": "source", "source": "src/api.ts", "location": location}]}),
        fields,
    )
}

/// A value at `depth` below an entity's `data` field's value: objects, or arrays, around a number.
fn nested(depth: usize, arrays: bool) -> Value {
    (0..depth - DATA_DEPTH - 1).fold(json!(1), |inner, _| if arrays { json!([inner]) } else { json!({"a": inner}) })
}

/// The base extraction whose `api` entity's data holds a number `depth` levels down.
fn nesting(depth: usize, arrays: bool) -> Value {
    with_entity(json!({"data": {"a": nested(depth, arrays)}}), json!({}))
}

/// `count` distinct missing inputs.
fn paths(count: usize) -> Vec<Value> {
    (0..count).map(|index| json!(format!("src/{index}.ts"))).collect()
}

/// `text` repeated `count` times.
fn repeated(text: &str, count: usize) -> String {
    text.repeat(count)
}

/// The cases: an ID each, and the extraction a harness reads.
fn cases() -> Vec<(&'static str, Value)> {
    let full = MAX_MISSING_INPUT_SCALARS;
    let mut over_with_duplicate = paths(MAX_MISSING_INPUTS);
    over_with_duplicate.push(json!("src/0.ts"));
    let mut over_with_nul = paths(MAX_MISSING_INPUTS);
    over_with_nul.push(json!("src/\u{0}.ts"));
    vec![
        // Well formed.
        ("a-well-formed-extraction", base()),
        (
            "every-optional-field",
            with_entity(
                json!({"data": {"owner": "platform", "version": "1.0"}}),
                json!({
                    "volatile": [{"path": "/data/version"}],
                    "presentation": [{"field": "owner"}],
                    "missingInputs": ["config/app.yaml"],
                    "presence": "present",
                    "metadata": {"tool": "conformance"}
                }),
            ),
        ),
        (
            "empty-declarations-and-missing-inputs",
            with(json!({"volatile": [], "presentation": [], "missingInputs": []})),
        ),
        (
            "numbers-at-the-safe-integer-bounds",
            located(json!({"line": MAX_SAFE_INTEGER, "column": MAX_SAFE_INTEGER}), json!({})),
        ),
        ("nesting-of-50-levels", nesting(MAX_DEPTH, false)),
        ("nesting-of-50-levels-in-arrays", nesting(MAX_DEPTH, true)),
        ("256-missing-inputs", with(json!({"missingInputs": paths(MAX_MISSING_INPUTS)}))),
        (
            "a-missing-input-of-1024-scalars",
            with(json!({"missingInputs": [repeated("a", full)]})),
        ),
        (
            "a-missing-input-of-1024-astral-scalars",
            with(json!({"missingInputs": [repeated("\u{1F600}", full)]})),
        ),
        (
            "a-missing-input-of-1024-scalars-with-combining-marks",
            with(json!({"missingInputs": [repeated("e\u{301}", full / 2)]})),
        ),
        (
            "missing-inputs-that-differ-only-in-unicode-normalization",
            with(json!({"missingInputs": ["caf\u{e9}.txt", "cafe\u{301}.txt"]})),
        ),
        // Closed fields.
        ("an-unknown-field", with(json!({"owner": "platform"}))),
        (
            "the-first-unknown-field-in-code-point-order",
            with(json!({"zeta": 1, "beta": 2, "Alpha": 3})),
        ),
        (
            "the-first-unknown-field-in-code-point-order-not-utf-16-order",
            with(json!({"\u{10000}": 1, "\u{FF61}": 2})),
        ),
        (
            "an-entity-with-an-unknown-field",
            with_entity(json!({"owner": "platform"}), json!({})),
        ),
        ("a-relationship-with-an-unknown-field", {
            let mut extraction = base();
            extraction["relationships"][0]["weight"] = json!(2);
            extraction
        }),
        ("an-entity-s-unknown-field-before-a-relationship-s", {
            let mut extraction = base();
            extraction["entities"][1]["owner"] = json!("platform");
            extraction["relationships"][0]["weight"] = json!(2);
            extraction
        }),
        (
            "an-unknown-document-field-before-an-item-s",
            with_entity(json!({"owner": "platform"}), json!({"zeta": 1})),
        ),
        // Number bounds.
        (
            "a-line-beyond-the-safe-integers",
            located(json!({"line": MAX_SAFE_INTEGER + 1}), json!({})),
        ),
        (
            "a-column-beyond-the-safe-integers",
            located(json!({"line": 1, "column": MAX_SAFE_INTEGER + 1}), json!({})),
        ),
        ("a-line-that-is-a-large-float", located(json!({"line": 1e300}), json!({}))),
        (
            "a-number-beyond-the-safe-integers-before-an-unknown-field",
            located(json!({"line": MAX_SAFE_INTEGER + 1}), json!({"zeta": 1})),
        ),
        (
            "a-number-in-data-beyond-the-safe-integers-is-written-exactly",
            with_entity(json!({"data": {"size": MAX_SAFE_INTEGER + 1}}), json!({})),
        ),
        (
            "a-number-in-metadata-beyond-the-safe-integers-is-written-exactly",
            with(json!({"metadata": {"count": -MAX_SAFE_INTEGER - 1}})),
        ),
        // Nesting.
        ("nesting-of-51-levels", nesting(MAX_DEPTH + 1, false)),
        ("nesting-of-51-levels-in-arrays", nesting(MAX_DEPTH + 1, true)),
        ("an-unknown-field-before-nesting-too-deep", {
            let mut extraction = nesting(MAX_DEPTH + 1, false);
            extraction["zeta"] = json!(1);
            extraction
        }),
        ("nesting-too-deep-before-declarations-that-are-not-an-array", {
            let mut extraction = nesting(MAX_DEPTH + 1, false);
            extraction["volatile"] = json!({});
            extraction
        }),
        // Declarations.
        (
            "volatile-that-is-not-an-array",
            with(json!({"volatile": {"path": "/data/version"}})),
        ),
        (
            "a-volatile-declaration-that-is-not-an-object",
            with(json!({"volatile": ["/data/version"]})),
        ),
        (
            "presentation-that-is-not-an-array",
            with(json!({"presentation": {"field": "owner"}})),
        ),
        (
            "a-presentation-declaration-that-is-not-an-object",
            with(json!({"presentation": ["owner"]})),
        ),
        (
            "volatile-before-presentation",
            with(json!({"volatile": "version", "presentation": "owner"})),
        ),
        (
            "presentation-before-missing-inputs",
            with(json!({"presentation": "owner", "missingInputs": ["a", "a"]})),
        ),
        // Missing inputs.
        ("257-missing-inputs", with(json!({"missingInputs": paths(MAX_MISSING_INPUTS + 1)}))),
        ("an-empty-missing-input", with(json!({"missingInputs": ["src/a.ts", ""]}))),
        ("a-blank-missing-input", with(json!({"missingInputs": ["  "]}))),
        (
            "a-missing-input-that-is-not-a-string",
            with(json!({"missingInputs": ["src/a.ts", 42]})),
        ),
        ("a-missing-input-with-a-nul", with(json!({"missingInputs": ["b\u{0}c"]}))),
        (
            "a-missing-input-of-1025-scalars",
            with(json!({"missingInputs": [repeated("a", full + 1)]})),
        ),
        (
            "a-missing-input-of-1025-astral-scalars",
            with(json!({"missingInputs": [repeated("\u{1F600}", full + 1)]})),
        ),
        (
            "a-missing-input-of-1025-scalars-one-character-long",
            with(json!({"missingInputs": [format!("a{}", repeated("\u{301}", full))]})),
        ),
        (
            "a-missing-input-of-1025-scalars-with-combining-marks",
            with(json!({"missingInputs": [format!("{}a", repeated("e\u{301}", full / 2))]})),
        ),
        ("a-duplicate-missing-input", with(json!({"missingInputs": ["a", "b", "a"]}))),
        (
            "the-first-duplicate-missing-input-in-input-order",
            with(json!({"missingInputs": ["c", "b", "a", "b", "a"]})),
        ),
        // Missing inputs: which problem comes first.
        (
            "an-invalid-missing-input-before-a-duplicate",
            with(json!({"missingInputs": ["a", "a", "b\u{0}c"]})),
        ),
        (
            "the-first-invalid-missing-input-in-input-order",
            with(json!({"missingInputs": ["src/a.ts", "", "b\u{0}c"]})),
        ),
        (
            "too-many-missing-inputs-before-a-duplicate",
            with(json!({"missingInputs": over_with_duplicate})),
        ),
        (
            "too-many-missing-inputs-before-an-invalid-one",
            with(json!({"missingInputs": over_with_nul})),
        ),
        (
            "missing-inputs-before-an-item-s-unknown-field",
            with_entity(json!({"owner": "platform"}), json!({"missingInputs": ["a", "a"]})),
        ),
    ]
}

/// The document fields each case writes first, in this order, so that its unknown fields are in neither code point nor
/// UTF-16 order as a harness receives them. Every other field follows, in code point order.
const FIRST_FIELDS: &[(&str, &[&str])] = &[
    ("the-first-unknown-field-in-code-point-order", &["zeta", "beta", "Alpha"]),
    (
        "the-first-unknown-field-in-code-point-order-not-utf-16-order",
        // U+10000 comes first in UTF-16 order (its high surrogate, 0xD800, is below 0xFF61), U+FF61 in code point order.
        &["\u{10000}", "\u{FF61}"],
    ),
];

/// `extraction`'s JSON text, with the case's [`FIRST_FIELDS`] first.
fn text(id: &str, extraction: &Value) -> String {
    let first = FIRST_FIELDS
        .iter()
        .find(|(case, _)| *case == id)
        .map_or(&[][..], |(_, fields)| *fields);
    let fields = extraction.as_object().expect("an extraction is an object");
    let rest = fields.keys().map(String::as_str).filter(|key| !first.contains(key));
    let members: Vec<String> = first
        .iter()
        .copied()
        .chain(rest)
        .map(|key| format!("{}:{}", json!(key), fields[key]))
        .collect();
    format!("{{{}}}", members.join(","))
}

/// `value` as an SDK writes it: each integer past the safe integers in free-form data, an item's `data` or the
/// `metadata`, written exactly, `{"exactNumber": "<its text>"}` (decision 0064).
fn written(extraction: &Value) -> Value {
    fn exact(value: &mut Value) {
        match value {
            // An integer past the safe integers; JSON reads one too large for an i64 as a u64.
            Value::Number(number)
                if number
                    .as_i64()
                    .map_or(number.is_u64(), |integer| integer.unsigned_abs() > MAX_SAFE_INTEGER as u64) =>
            {
                *value = json!({"exactNumber": number.to_string()});
            }
            Value::Array(values) => values.iter_mut().for_each(exact),
            Value::Object(fields) => fields.values_mut().for_each(exact),
            _ => {}
        }
    }
    let mut written = extraction.clone();
    for collection in ["entities", "relationships"] {
        for item in written[collection].as_array_mut().into_iter().flatten() {
            item.get_mut("data").into_iter().for_each(exact);
        }
    }
    written.get_mut("metadata").into_iter().for_each(exact);
    written
}

/// The Engine's first diagnostic for the case `id`'s extraction, as an SDK writes it, read from its JSON text as the
/// runner reads one: `None` when it is well formed.
fn engine(id: &str, extraction: &Value) -> Option<Diagnostic> {
    let text = text(id, &written(extraction));
    let failure = match parse_json(&text) {
        Ok(value) => normalize(&value, "").err()?,
        Err(failure) => failure,
    };
    failure.into_iter().next()
}

/// `template` with each placeholder filled.
fn say(template: &str, values: &[(&str, &str)]) -> String {
    values.iter().fold(template.to_owned(), |text, (name, value)| {
        text.replace(&format!("{{{name}}}"), value)
    })
}

/// A JSON Pointer's last segment, unescaped, and the pointer before it.
fn split(path: &str) -> (&str, String) {
    let (parent, last) = path.rsplit_once('/').expect("a pointer below the document");
    (parent, last.replace("~1", "/").replace("~0", "~"))
}

/// Whether `path` is an item's: `/entities/<index>` or `/relationships/<index>`.
fn is_item(path: &str) -> bool {
    let (collection, index) = split(path);
    matches!(collection, "/entities" | "/relationships") && index.parse::<usize>().is_ok()
}

/// The `volatile` or `presentation` list `path` is, or is a declaration of.
fn declarations(path: &str) -> Option<&str> {
    ["/volatile", "/presentation"].into_iter().find(|list| {
        path == *list
            || path
                .strip_prefix(list)
                .and_then(|rest| rest.strip_prefix('/'))
                .is_some_and(|index| index.parse::<usize>().is_ok())
    })
}

/// Whether `path` is one missing input's: `/missingInputs/<index>`.
fn is_missing_input(path: &str) -> bool {
    path.strip_prefix("/missingInputs/")
        .is_some_and(|index| index.parse::<usize>().is_ok())
}

/// The first missing input, in input order, that an earlier one already names.
fn first_repeat(extraction: &Value) -> String {
    let inputs = extraction["missingInputs"].as_array().expect("missingInputs is an array");
    let repeat = inputs
        .iter()
        .enumerate()
        .find(|(index, input)| inputs[..*index].contains(input))
        .map(|(_, input)| input)
        .expect("a duplicate missing input");
    serde_json::to_string(repeat).expect("a value serializes")
}

/// The shared message a harness says for the Engine's first diagnostic of `extraction`. Every diagnostic a case gives is
/// one the family covers; any other is the Engine's alone, so its case doesn't belong here.
fn message(diagnostic: &Diagnostic, extraction: &Value) -> String {
    let path = diagnostic.path.as_str();
    match diagnostic.code.as_str() {
        "unknown-field" => {
            let (item, field) = split(path);
            if item.is_empty() {
                let quoted = serde_json::to_string(&field).expect("a string serializes");
                say(EXTRACTION_UNKNOWN_FIELD, &[("field", &quoted), ("fields", OPTIONAL_FIELDS)])
            } else {
                assert!(is_item(item), "{path}: only the document's and items' fields are the family's");
                say(WELL_FORMED_ITEM_FIELD, &[("item", item), ("field", &field)])
            }
        }
        "unsafe-integer" => say(WELL_FORMED_NUMBER, &[("path", path)]),
        "depth-limit" => WELL_FORMED_NESTING.to_owned(),
        "invalid-type" if declarations(path).is_some() => say(WELL_FORMED_DECLARATIONS, &[("path", declarations(path).unwrap())]),
        "missing-inputs-limit" => {
            let count = extraction["missingInputs"].as_array().map_or(0, Vec::len).to_string();
            say(WELL_FORMED_MISSING_INPUT_COUNT, &[("count", &count)])
        }
        "invalid-type" | "invalid-missing-input" if is_missing_input(path) => say(WELL_FORMED_MISSING_INPUT, &[("path", path)]),
        "duplicate-missing-input" => say(WELL_FORMED_MISSING_INPUT_TWICE, &[("input", &first_repeat(extraction))]),
        _ => panic!("{diagnostic}: the Engine's alone, which no well-formed case is about"),
    }
}

/// One case as the fixture holds it.
fn case(id: &str, extraction: Value) -> Value {
    match engine(id, &extraction) {
        None => json!({"id": id, "extraction": extraction, "expected": {"wellFormed": true}}),
        Some(diagnostic) => {
            let error = message(&diagnostic, &extraction);
            json!({"id": id, "extraction": extraction, "engine": {"kind": diagnostic.code, "path": diagnostic.path}, "error": error})
        }
    }
}

/// The fixture as the cases and the Engine give it, one case a line.
fn fixture() -> String {
    let lines: Vec<String> = cases()
        .into_iter()
        .map(|(id, extraction)| {
            // The extraction as the case writes it, its first fields first.
            let line = case(id, extraction.clone()).to_string();
            format!("    {}", line.replacen(&extraction.to_string(), &text(id, &extraction), 1))
        })
        .collect();
    let description = "The well-formed family of the extractor SDK conformance suite: an extraction (`extraction`) read as the \
        SDK's harness reads one, checked against the structure every harness promises: its fields and its items' fields, \
        closed; numbers within the safe integers outside data and metadata (which write any other exactly), and nesting \
        within 50 levels; missingInputs, at most 256 of them, then \
        each in input order a nonblank path of at most 1024 Unicode scalar values without NUL, then no two the same; and \
        volatile and presentation, each an array of objects. Either it is well formed (`expected`), or the shared message \
        for its first problem (`error`), the one the Engine finds first (`engine`, its diagnostic's kind and path). \
        Generated by packages/extractors/sdk/tests/well_formed.rs; don't edit it.";
    format!(
        "{{\n  \"version\": 0,\n  \"description\": {},\n  \"cases\": [\n{}\n  ]\n}}\n",
        json!(description),
        lines.join(",\n")
    )
}

#[test]
fn the_sdks_well_formed_cases_are_the_engines_first_diagnostics() {
    let path = ["..", "..", "schemas", "fixtures", "sdk", "well-formed.json"]
        .iter()
        .fold(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")), |path, part| path.join(part));
    let generated = fixture();
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        std::fs::write(&path, &generated).unwrap();
    }
    let committed = std::fs::read_to_string(&path).expect("PROJECTIONS_UPDATE_GOLDEN=1 writes the fixture");
    assert!(
        committed == generated,
        "The Engine's first diagnostics differ from {}: PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-sdk --test well_formed rewrites it",
        path.display()
    );
}

#[test]
fn every_case_has_its_own_id() {
    let mut ids: Vec<_> = cases().into_iter().map(|(id, _)| id).collect();
    let count = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), count);
}
