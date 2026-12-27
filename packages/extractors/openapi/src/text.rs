//! How type expressions are written: a schema's constraints after its type,
//! and parentheses around unions and intersections where they nest.

use serde_json::{Map, Value};

/// Validation keywords written after a type, in this order: `string(minLength: 1, maxLength: 254)`.
/// `format` and `pattern` are details, read apart from the type (see `types::details`).
const CONSTRAINTS: [&str; 13] = [
    "minimum",
    "exclusiveMinimum",
    "maximum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "uniqueItems",
    "minProperties",
    "maxProperties",
    "collectionFormat",
];

/// A schema's validation keywords, `(minLength: 1, maxLength: 36)`, or nothing.
pub fn constraints(object: &Map<String, Value>) -> String {
    let mut items = Vec::new();
    for key in CONSTRAINTS {
        let Some(value) = object.get(key) else { continue };
        // A number as it is written (an integer past 64 bits too), a string as itself.
        let text = projections_extractor_sdk::numbers::big_integer(value)
            .or_else(|| projections_extractor_sdk::numbers::string(value))
            .map_or_else(|| value.to_string(), str::to_owned);
        match (key, value) {
            // OpenAPI 3.0 and Swagger 2.0: a flag that makes `minimum` or `maximum` exclusive.
            ("exclusiveMinimum" | "exclusiveMaximum", Value::Bool(_)) => {}
            ("minimum", _) if object.get("exclusiveMinimum") == Some(&Value::Bool(true)) => {
                items.push(format!("exclusiveMinimum: {text}"));
            }
            ("maximum", _) if object.get("exclusiveMaximum") == Some(&Value::Bool(true)) => {
                items.push(format!("exclusiveMaximum: {text}"));
            }
            ("uniqueItems", Value::Bool(true)) => items.push("uniqueItems".to_owned()),
            ("uniqueItems", _) => {}
            _ => items.push(format!("{key}: {text}")),
        }
    }
    if items.is_empty() {
        String::new()
    } else {
        format!("({})", items.join(", "))
    }
}

/// `text`, in parentheses when it is a union or intersection at its top level.
pub fn grouped(text: String) -> String {
    if splits(&text) { format!("({text})") } else { text }
}

/// `text`, in parentheses when it is an intersection at its top level.
pub fn grouped_intersection(text: String) -> String {
    if top_level(&text, " & ") { format!("({text})") } else { text }
}

/// Whether `text` is a union or intersection outside brackets and quotes.
pub fn splits(text: &str) -> bool {
    top_level(text, " | ") || top_level(text, " & ")
}

/// Whether `separator` occurs in `text` outside brackets and string literals.
fn top_level(text: &str, separator: &str) -> bool {
    let mut depth = 0usize;
    let mut quoted = false;
    let mut escaped = false;
    for (index, character) in text.char_indices() {
        if quoted {
            match character {
                _ if escaped => escaped = false,
                '\\' => escaped = true,
                '"' => quoted = false,
                _ => {}
            }
            continue;
        }
        match character {
            '"' => quoted = true,
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = depth.saturating_sub(1),
            _ if depth == 0 && text[index..].starts_with(separator) => return true,
            _ => {}
        }
    }
    false
}
