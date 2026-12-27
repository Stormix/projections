//! Schemas written as type expressions: `Pet` for a reference, `string(maxLength: 36)`,
//! `Pet[]`, `"available" | "sold"`, `{ id: integer, tag?: string }`.
//!
//! A referenced schema reads as its name rather than its contents, so a change
//! to a shared schema shows once, on that schema, and not on every use. A
//! type's `format` and `pattern` are details apart from it (`Document::detail`),
//! so a changed pattern doesn't rewrite the signature it is in.

use crate::document::Document;
pub use crate::text::{constraints, grouped};
use crate::text::{grouped_intersection, splits};
use serde_json::{Map, Value};

/// Inline objects nested deeper than this read `{…}`.
const DEPTH: usize = 3;

/// A JSON value as a literal: `"sold"`, `3`, `null`.
pub fn literal(value: &Value) -> String {
    projections_extractor_sdk::numbers::text(value)
}

/// The type expression of `schema`, with inline objects written out up to `depth`.
pub fn type_of(document: &Document, schema: &Value, depth: usize) -> String {
    let object = match schema {
        Value::Bool(true) => return "any".to_owned(),
        Value::Bool(false) => return "never".to_owned(),
        Value::Object(object) => object,
        _ => return "any".to_owned(),
    };
    if let Some(reference) = object.get("$ref").and_then(Value::as_str) {
        return document.schema_name(reference);
    }
    details(document, object);
    let mut parts = Vec::new();
    if let Some(value) = object.get("const") {
        parts.push(literal(value));
    } else if let Some(values) = object.get("enum").and_then(Value::as_array) {
        parts.push(values.iter().map(literal).collect::<Vec<_>>().join(" | "));
    } else if let Some(base) = base(document, object, depth) {
        parts.push(base);
    }
    parts.extend(composition(document, object, depth));
    if let Some(not) = object.get("not") {
        let not = document.within("not", || type_of(document, not, depth));
        parts.push(format!("not {}", grouped(not)));
    }
    let text = match parts.len() {
        0 => "any".to_owned(),
        1 => parts.remove(0),
        _ => parts.into_iter().map(grouped).collect::<Vec<_>>().join(" & "),
    };
    if nullable(object) && !text.ends_with(" | null") && text != "null" {
        format!("{} | null", grouped_intersection(text))
    } else {
        text
    }
}

/// Records a schema's `format` and `pattern` as details of the type being written.
pub fn details(document: &Document, object: &Map<String, Value>) {
    for key in ["format", "pattern"] {
        if let Some(value) = object.get(key).and_then(Value::as_str) {
            document.detail(key, value.to_owned());
        }
    }
}

/// Whether a schema admits `null` by OpenAPI 3.0's `nullable`, Swagger's
/// `x-nullable` or a JSON Schema (OpenAPI 3.1) `type` array with `"null"`.
pub fn admits_null(object: &Map<String, Value>) -> bool {
    nullable(object)
        || object
            .get("type")
            .and_then(Value::as_array)
            .is_some_and(|types| types.iter().any(|name| name == "null"))
}

/// Whether a schema admits `null` by OpenAPI 3.0's `nullable` or Swagger's `x-nullable`.
fn nullable(object: &Map<String, Value>) -> bool {
    object.get("nullable") == Some(&Value::Bool(true)) || object.get("x-nullable") == Some(&Value::Bool(true))
}

/// `allOf`, `oneOf` and `anyOf` as type expressions, each one part.
fn composition(document: &Document, object: &Map<String, Value>, depth: usize) -> Vec<String> {
    let all = members(document, object, "allOf", depth);
    let mut parts = Vec::new();
    if !all.is_empty() {
        parts.push(all.into_iter().map(grouped).collect::<Vec<_>>().join(" & "));
    }
    parts.extend(alternatives(document, object, depth));
    parts
}

/// `oneOf` and `anyOf` as type expressions, each one part: `Cat | Dog`,
/// `anyOf(Cat, Dog)`, and `Pet | null` for either with `null` as one of two.
pub fn alternatives(document: &Document, object: &Map<String, Value>, depth: usize) -> Vec<String> {
    let mut parts = Vec::new();
    let one = members(document, object, "oneOf", depth);
    match one.as_slice() {
        [] => {}
        [single, null] | [null, single] if null == "null" => parts.push(format!("{} | null", grouped_intersection(single.clone()))),
        _ => parts.push(one.into_iter().map(grouped_intersection).collect::<Vec<_>>().join(" | ")),
    }
    let any = members(document, object, "anyOf", depth);
    match any.as_slice() {
        [] => {}
        [single, null] | [null, single] if null == "null" => parts.push(format!("{} | null", grouped_intersection(single.clone()))),
        _ => parts.push(format!("anyOf({})", any.join(", "))),
    }
    parts
}

/// The type expressions of the schemas a composition keyword lists.
fn members(document: &Document, object: &Map<String, Value>, key: &str, depth: usize) -> Vec<String> {
    object
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            // Each member's details are its own (`oneOf[1] pattern`), so moving a constraint between members is a change.
            let member = |(index, item)| document.within(&format!("{key}[{index}]"), || type_of(document, item, depth));
            items.iter().enumerate().map(member).collect()
        })
        .unwrap_or_default()
}

/// The schema's declared (or implied) type, with its constraints; `None` when it
/// states none, or only `object` beside a composition, which says it all.
fn base(document: &Document, object: &Map<String, Value>, depth: usize) -> Option<String> {
    let types: Vec<&str> = match object.get("type") {
        Some(Value::String(name)) => vec![name.as_str()],
        Some(Value::Array(names)) => names.iter().filter_map(Value::as_str).collect(),
        _ if object.contains_key("properties") || object.contains_key("additionalProperties") => vec!["object"],
        _ if object.contains_key("items") => vec!["array"],
        _ => vec![],
    };
    let composed = ["allOf", "oneOf", "anyOf"].iter().any(|key| object.contains_key(*key));
    let bare = !object.contains_key("properties") && !object.contains_key("additionalProperties");
    let types: Vec<&str> = types.into_iter().filter(|name| !(composed && bare && *name == "object")).collect();
    if types.is_empty() {
        return None;
    }
    let constraints = constraints(object);
    let rendered: Vec<String> = types
        .iter()
        .map(|name| match *name {
            "null" => "null".to_owned(),
            "array" => format!("{}{}", array(document, object, depth), constraints),
            "object" => format!("{}{}", inline_object(document, object, depth), constraints),
            other => format!("{other}{constraints}"),
        })
        .collect();
    Some(rendered.join(" | "))
}

/// An array's item type, then `[]`: `Pet[]`, `(string | integer)[]`.
fn array(document: &Document, object: &Map<String, Value>, depth: usize) -> String {
    let items = object
        .get("items")
        .map_or_else(|| "any".to_owned(), |items| type_of(document, items, depth));
    let items = if items.starts_with("not ") || splits(&items) {
        format!("({items})")
    } else {
        items
    };
    format!("{items}[]")
}

/// An inline object's members: `{ id: integer, tag?: string }`, `{[key: string]: Pet}`,
/// or `object` when it says nothing about them.
fn inline_object(document: &Document, object: &Map<String, Value>, depth: usize) -> String {
    let properties = object.get("properties").and_then(Value::as_object);
    let additional = object.get("additionalProperties").filter(|value| **value != Value::Bool(true));
    if properties.is_none_or(Map::is_empty) {
        return match additional {
            None => "object".to_owned(),
            Some(Value::Bool(false)) => "{}".to_owned(),
            Some(schema) => format!("{{[key: string]: {}}}", type_of(document, schema, depth + 1)),
        };
    }
    if depth >= DEPTH {
        return "{…}".to_owned();
    }
    let required = required(object);
    let mut sorted: Vec<(&String, &Value)> = properties.into_iter().flatten().collect();
    sorted.sort_by_key(|(name, _)| *name);
    let mut members: Vec<String> = sorted
        .into_iter()
        .map(|(name, schema)| {
            document.within(name, || {
                member(document, name, schema, required.contains(&name.as_str()), depth + 1)
            })
        })
        .collect();
    if let Some(schema) = additional.filter(|value| value.is_object()) {
        members.push(format!("[key: string]: {}", type_of(document, schema, depth + 1)));
    }
    format!("{{ {} }}", members.join(", "))
}

/// The names an object schema lists as `required`.
pub fn required(object: &Map<String, Value>) -> Vec<&str> {
    object
        .get("required")
        .and_then(Value::as_array)
        .map(|names| names.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default()
}

/// One property as a member of its object: `readonly id: integer($int64)`,
/// `tag?: string`, `status?: "available" | "sold" = "available"`.
pub fn member(document: &Document, name: &str, schema: &Value, required: bool, depth: usize) -> String {
    let flag = |key: &str| schema.get(key) == Some(&Value::Bool(true));
    let mut text = String::new();
    if flag("deprecated") {
        text.push_str("deprecated ");
    }
    if flag("readOnly") {
        text.push_str("readonly ");
    }
    if flag("writeOnly") {
        text.push_str("writeonly ");
    }
    text.push_str(&quoted(name));
    if !required {
        text.push('?');
    }
    text.push_str(": ");
    text.push_str(&type_of(document, schema, depth));
    text.push_str(&default(schema));
    text
}

/// ` = <value>` for a schema's `default`, or nothing.
pub fn default(schema: &Value) -> String {
    schema
        .get("default")
        .map(|value| format!(" = {}", literal(value)))
        .unwrap_or_default()
}

/// A member name as written, quoted when it isn't a plain identifier.
pub fn quoted(name: &str) -> String {
    let plain = !name.is_empty()
        && name
            .chars()
            .all(|character| character.is_alphanumeric() || matches!(character, '_' | '-' | '.' | '$' | '@'));
    if plain { name.to_owned() } else { literal(&Value::from(name)) }
}
