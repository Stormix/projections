//! Entities and relationships: each read field by field, in the order the
//! contract checks them.

use super::datum::{fields as data_fields, number};
use super::fields::{array, fields, name, object, optional, text};
use crate::model::{Confidence, Entity, Evidence, Fields, Item, LabelFormat, LabelPart, Link, Location, Node, Number, Relationship};
use crate::{Failure, Path, fail, fail_at, pointer};
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn entity(value: &Value, path: &str) -> Result<Entity, Failure> {
    item(
        value,
        path,
        &[
            "id",
            "kind",
            "label",
            "labelFormat",
            "labelParts",
            "data",
            "previousIds",
            "evidence",
            "confidence",
        ],
        |value, path| {
            Ok(Node {
                label: text(&value["label"], &pointer(path, "label"), false)?.to_owned(),
            })
        },
    )
}

pub(super) fn relationship(value: &Value, path: &str) -> Result<Relationship, Failure> {
    item(
        value,
        path,
        &[
            "id",
            "kind",
            "label",
            "labelFormat",
            "labelParts",
            "from",
            "to",
            "data",
            "previousIds",
            "evidence",
            "confidence",
        ],
        |value, path| {
            Ok(Link {
                label: optional(value, "label", path, |label, path| text(label, path, false).map(str::to_owned))?,
                from: name(&value["from"], &pointer(path, "from"))?,
                to: name(&value["to"], &pointer(path, "to"))?,
            })
        },
    )
}

/// One item: its known fields, ID and kind, then its own part (`shape`),
/// its label's format and parts, data, identity claims, evidence and
/// confidence.
fn item<S>(
    value: &Value,
    path: &str,
    allowed: &[&str],
    shape: impl FnOnce(&Value, &str) -> Result<S, Failure>,
) -> Result<Item<S>, Failure> {
    fields(value, allowed, path)?;
    let at = Path::Built(path);
    let id = name(&value["id"], &at.key("id"))?;
    let kind = name(&value["kind"], &at.key("kind"))?;
    let shape = shape(value, path)?;
    let label_format = optional(value, "labelFormat", path, label_format)?;
    let label_parts = optional(value, "labelParts", path, |parts, path| {
        label_parts(parts, value.get("label"), path)
    })?;
    let data = optional(value, "data", path, |data, path| data_fields(object(data, path)?, path))?.unwrap_or_else(Fields::new);
    Ok(Item {
        id,
        kind,
        shape,
        data,
        label_format,
        label_parts,
        previous_ids: optional(value, "previousIds", path, previous_ids)?,
        evidence: value
            .get("evidence")
            .map(|items| evidence(items, &at.key("evidence")))
            .transpose()?,
        confidence: optional(value, "confidence", path, confidence)?,
    })
}

/// Distinct nonblank previous IDs.
pub(super) fn previous_ids(value: &Value, path: &str) -> Result<Vec<String>, Failure> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for (index, id) in array(value, path)?.iter().enumerate() {
        let path = pointer(path, &index.to_string());
        let id = text(id, &path, true)?;
        if !seen.insert(id) {
            return Err(fail("ambiguous-identity", &path, "Duplicate previous ID"));
        }
        result.push(id.to_owned());
    }
    Ok(result)
}

fn evidence(value: &Value, path: &Path) -> Result<Vec<Evidence>, Failure> {
    let mut result = Vec::new();
    for (index, item) in array(value, path)?.iter().enumerate() {
        let path = path.index(index);
        misplaced_evidence(item, &path)?;
        fields(item, &["kind", "source", "location"], &path)?;
        result.push(Evidence {
            kind: name(&item["kind"], &path.key("kind"))?,
            source: name(&item["source"], &path.key("source"))?,
            location: item.get("location").map(|at| location(at, &path.key("location"))).transpose()?,
        });
    }
    Ok(result)
}

/// Evidence fields people reach for that belong elsewhere: a position goes in
/// `location`, a file in `source`.
fn misplaced_evidence(item: &Value, path: &Path) -> Result<(), Failure> {
    const IGNORED: &str = "The default comparator ignores evidence, so moved code doesn't show as a change";
    let Some(item) = item.as_object() else {
        return Ok(());
    };
    for key in item.keys() {
        let message = match key.as_str() {
            "line" => format!("Unknown field; a line goes in location: {{\"location\": {{\"line\": 12}}}}. {IGNORED}"),
            "column" | "startLine" | "endLine" | "lineNumber" | "start" | "end" | "range" | "position" => {
                format!("Unknown field; a position goes in location: {{\"location\": {{\"line\": 12, \"column\": 5}}}}. {IGNORED}")
            }
            "file" | "path" | "uri" => format!("Unknown field; the {key} goes in source: {{\"source\": \"src/app.ts\"}}"),
            _ => continue,
        };
        return Err(fail_at("unknown-field", &path.key(key), &message));
    }
    Ok(())
}

fn location(value: &Value, path: &Path) -> Result<Location, Failure> {
    fields(value, &["line", "column"], path)?;
    Ok(Location {
        line: position(&value["line"], &path.key("line"))?,
        column: value
            .get("column")
            .map(|column| position(column, &path.key("column")))
            .transpose()?,
    })
}

/// A positive integer, in either form.
fn position(value: &Value, path: &Path) -> Result<Number, Failure> {
    match value {
        Value::Number(position) if position.as_f64().is_some_and(|n| n >= 1.0 && n.fract() == 0.0) => number(position, path),
        _ => Err(fail_at("invalid-location", path, "Expected a positive safe integer")),
    }
}

fn confidence(value: &Value, path: &str) -> Result<Confidence, Failure> {
    Confidence::ALL
        .into_iter()
        .find(|confidence| value.as_str() == Some(confidence.name()))
        .ok_or_else(|| fail("invalid-confidence", path, "Expected authoritative, derived, or inferred"))
}

fn label_format(value: &Value, path: &str) -> Result<LabelFormat, Failure> {
    LabelFormat::ALL
        .into_iter()
        .find(|format| value.as_str() == Some(format.name()))
        .ok_or_else(|| fail("invalid-label-format", path, "Expected code or text"))
}

/// A label's runs: at least one, each a nonempty `text` with its `format`,
/// whose texts joined are exactly the item's `label` (which it must have).
fn label_parts(value: &Value, label: Option<&Value>, path: &str) -> Result<Vec<LabelPart>, Failure> {
    let mut parts = Vec::new();
    for (index, part) in array(value, path)?.iter().enumerate() {
        let path = pointer(path, &index.to_string());
        fields(part, &["text", "format"], &path)?;
        let text = text(&part["text"], &pointer(&path, "text"), false)?;
        if text.is_empty() {
            return Err(fail(
                "invalid-label-parts",
                &pointer(&path, "text"),
                "Expected a nonempty run of the label",
            ));
        }
        parts.push(LabelPart {
            text: text.to_owned(),
            format: label_format(&part["format"], &pointer(&path, "format"))?,
        });
    }
    if parts.is_empty() {
        return Err(fail(
            "invalid-label-parts",
            path,
            "Expected at least one run; omit labelParts for none",
        ));
    }
    let Some(label) = label.and_then(Value::as_str) else {
        return Err(fail(
            "invalid-label-parts",
            path,
            "labelParts needs a label for the runs to join to",
        ));
    };
    let joined: String = parts.iter().map(|part| part.text.as_str()).collect();
    if label != joined {
        return Err(fail(
            "invalid-label-parts",
            path,
            &format!(
                "The runs' texts join to {}, not the label {}: labelParts must join exactly to label",
                Value::from(joined),
                Value::from(label),
            ),
        ));
    }
    Ok(parts)
}
