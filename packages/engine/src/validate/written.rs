//! The rules of an `api/v0` declaration's written form (`data.written`) beyond
//! its shape: its fragments join to its `signature` (when it has one), each points at a structure
//! of its `contract`, each structure's fragments are contiguous, and a parameter
//! list's run holds a run for each of its parameters (decision 0049).

use crate::model::{Datum, Fields};
use crate::{Failure, JsonPointer, Path, fail_at};
use std::collections::BTreeMap;

/// A segment of a structure's pointer: a field name, or an index into a list.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Segment {
    Field(&'static str),
    Index(usize),
}

/// The structures a fragment may point at, as the shapes of their pointers:
/// a name, or `None` for an index.
const STRUCTURES: &[&[Option<&str>]] = &[
    &[Some("signatures")],
    &[Some("signatures"), None],
    &[Some("signatures"), None, Some("parameters")],
    &[Some("signatures"), None, Some("parameters"), None],
    &[Some("signatures"), None, Some("parameters"), None, Some("type")],
    &[Some("signatures"), None, Some("returns")],
    &[Some("signatures"), None, Some("typeParameters"), None],
    &[Some("typeParameters"), None],
    &[Some("type")],
    &[Some("type"), Some("union"), None],
    &[Some("supertypes"), None],
];

/// Whether `segments` has one of the [`STRUCTURES`]' shapes.
fn is_structure(segments: &[Segment]) -> bool {
    STRUCTURES.iter().any(|shape| {
        shape.len() == segments.len()
            && shape.iter().zip(segments).all(|(expected, segment)| match (expected, segment) {
                (Some(name), Segment::Field(field)) => name == field,
                (None, Segment::Index(_)) => true,
                _ => false,
            })
    })
}

/// A pointer's segments, when it is one of the [`STRUCTURES`] with canonical
/// indices (no sign, no leading zero).
fn structure(of: &str) -> Option<Vec<Segment>> {
    let rest = of.strip_prefix('/')?;
    let segments = rest
        .split('/')
        .map(|segment| {
            let canonical = segment == "0" || (!segment.starts_with('0') && !segment.is_empty());
            if canonical && segment.bytes().all(|byte| byte.is_ascii_digit()) {
                return segment.parse().ok().map(Segment::Index);
            }
            STRUCTURES
                .iter()
                .flat_map(|shape| shape.iter().flatten())
                .find(|name| **name == segment)
                .map(|name| Segment::Field(name))
        })
        .collect::<Option<Vec<_>>>()?;
    is_structure(&segments).then_some(segments)
}

/// The value a structure's segments reach in `contract`, if any.
fn resolve<'a>(contract: Option<&'a Datum>, segments: &[Segment]) -> Option<&'a Datum> {
    segments.iter().try_fold(contract?, |value, segment| match (segment, value) {
        (Segment::Field(name), Datum::Object(fields)) => fields.get(*name),
        (Segment::Index(index), Datum::Array(items)) => items.get(*index),
        _ => None,
    })
}

fn invalid(path: &(impl JsonPointer + ?Sized), message: &str) -> Failure {
    fail_at("invalid-domain-value", path, message)
}

/// Checks a declaration's `written` against its `signature` and `contract`.
/// `path` is the declaration's `data`; its fields already have their types.
pub(crate) fn check_written(data: &Fields, path: &Path) -> Result<(), Failure> {
    // None, or an empty list, says nothing about how the declaration is written.
    let Some(Datum::Array(fragments)) = data
        .get("written")
        .filter(|written| !matches!(written, Datum::Array(items) if items.is_empty()))
    else {
        return Ok(());
    };
    let written_path = path.key("written");
    let contract = data.get("contract");
    let mut joined = String::new();
    // Each structure's first and last fragment, and how many fragments it has.
    let mut runs: BTreeMap<Vec<Segment>, (usize, usize, usize)> = BTreeMap::new();
    for (index, fragment) in fragments.iter().enumerate() {
        let fragment_path = written_path.index(index);
        let text = fragment.child("text").and_then(Datum::as_str).unwrap_or_default();
        if text.is_empty() {
            return Err(invalid(&fragment_path.key("text"), "A written fragment's text is never empty"));
        }
        joined.push_str(text);
        let Some(of) = fragment.child("of").and_then(Datum::as_str) else {
            continue;
        };
        let of_path = fragment_path.key("of");
        let Some(segments) = structure(of) else {
            return Err(invalid(
                &of_path,
                &format!("`{of}` is no structure a written fragment can point at"),
            ));
        };
        if resolve(contract, &segments).is_none() {
            return Err(invalid(
                &of_path,
                &format!("`{of}` points at nothing in the declaration's contract"),
            ));
        }
        for length in 1..=segments.len() {
            let prefix = &segments[..length];
            if !is_structure(prefix) {
                continue;
            }
            let run = runs.entry(prefix.to_vec()).or_insert((index, index, 0));
            run.1 = index;
            run.2 += 1;
        }
    }
    if let Some((segments, _)) = runs.iter().find(|(_, (first, last, count))| last - first + 1 != *count) {
        return Err(invalid(
            &written_path,
            &format!("The fragments of `{}` are not contiguous", text_of(segments)),
        ));
    }
    for (segments, _) in runs
        .iter()
        .filter(|(segments, _)| segments.len() == 3 && segments[2] == Segment::Field("parameters"))
    {
        let count = match resolve(contract, segments) {
            Some(Datum::Array(parameters)) => parameters.len(),
            _ => 0,
        };
        if let Some(missing) = (0..count).find(|index| {
            let mut parameter = segments.clone();
            parameter.push(Segment::Index(*index));
            !runs.contains_key(&parameter)
        }) {
            return Err(invalid(
                &written_path,
                &format!("`{}` is written without its parameter {missing}", text_of(segments)),
            ));
        }
    }
    // Presentation shows facts held elsewhere: its text is compared through `signature`, so it writes one, even on a
    // kind whose `signature` is optional.
    match data.get("signature").and_then(Datum::as_str) {
        None => Err(invalid(&written_path, "A written form needs the signature it joins to")),
        Some(signature) if joined != signature => Err(invalid(
            &written_path,
            "The written fragments, joined, are not the declaration's signature",
        )),
        Some(_) => Ok(()),
    }?;
    Ok(())
}

/// A structure's pointer, as fragments write it.
fn text_of(segments: &[Segment]) -> String {
    segments
        .iter()
        .map(|segment| match segment {
            Segment::Field(name) => format!("/{name}"),
            Segment::Index(index) => format!("/{index}"),
        })
        .collect()
}
