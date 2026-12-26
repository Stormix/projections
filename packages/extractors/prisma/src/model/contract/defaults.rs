//! A contract column's default, as Prisma's DMMF describes a Prisma 7 field's: a literal, or `{name, args}` for a
//! function.

use super::super::datetime::rfc3339;
use super::super::defaults::{DEFAULT_FUNCTIONS, number_value};
use serde_json::{Map, Value, json};

/// A literal the database applies, as a Prisma 7 `@default` of the column's scalar writes it: a Decimal as a number
/// (`"0.00"` is `0`), a BigInt as its digits, a DateTime normalized, Json as its text.
fn literal(scalar: &str, value: &Value, postgres_timestamp: bool) -> Value {
    match (scalar, value) {
        ("Int" | "Float" | "Decimal", Value::String(text)) => number_value(text).unwrap_or_else(|| value.clone()),
        ("Int" | "Float" | "Decimal", Value::Number(number)) => number_value(&number.to_string()).unwrap_or_else(|| value.clone()),
        ("BigInt", Value::Number(number)) => json!(number.to_string()),
        ("DateTime", Value::String(text)) => rfc3339(text)
            .or_else(|| postgres_timestamp.then(|| rfc3339(&format!("{text}Z"))).flatten())
            .map_or_else(|| value.clone(), Value::String),
        ("Json", other) => json!(other.to_string()),
        (_, Value::Array(items)) => Value::Array(items.iter().map(|item| literal(scalar, item, postgres_timestamp)).collect()),
        _ => value.clone(),
    }
}

/// A function argument as a Prisma 7 default writes it: a number, else a string without its quotes.
fn argument(text: &str) -> Value {
    let text = text.trim();
    number_value(text).unwrap_or_else(|| json!(text.trim_matches(|c| c == '\'' || c == '"')))
}

/// A function the database applies: one Prisma 7 names (`autoincrement()`, `now()`) as `{name, args}`, any other SQL
/// as `dbgenerated` of its text, as a Prisma 7 schema writes it.
fn function(expression: &str) -> Value {
    let trimmed = expression.trim();
    let call = trimmed
        .strip_suffix(')')
        .and_then(|call| call.split_once('('))
        .filter(|(name, args)| DEFAULT_FUNCTIONS.contains(name) && *name != "dbgenerated" && !args.contains(['(', ')', '"', '\'']));
    match call {
        Some((name, args)) => {
            let args: Vec<Value> = args.split(',').filter(|arg| !arg.trim().is_empty()).map(argument).collect();
            json!({"name": name, "args": args})
        }
        None => json!({"name": "dbgenerated", "args": [expression]}),
    }
}

/// A column's default from the contract's storage plane: `{kind: "literal", value}` or `{kind: "function",
/// expression}`. A list column's literal is a list, each element of the column's scalar (a `Json[]`'s `[]` stays a
/// list, where a `Json` column's `[]` is JSON text). `None` for any other kind.
pub(super) fn stored(scalar: &str, list: bool, postgres_timestamp: bool, default: &Map<String, Value>) -> Option<Value> {
    match default.get("kind").and_then(Value::as_str) {
        Some("literal") => Some(match default.get("value").unwrap_or(&Value::Null) {
            Value::Array(items) if list => Value::Array(items.iter().map(|item| literal(scalar, item, postgres_timestamp)).collect()),
            value => literal(scalar, value, postgres_timestamp),
        }),
        Some("function") => default.get("expression").and_then(Value::as_str).map(function),
        _ => None,
    }
}

/// A value the client generates when it creates a row, as the Prisma 7 function that generates it: `uuidv4` is
/// `uuid(4)`, `cuid2` is `cuid(2)`, `timestampNow` is `now()`; any other generator by its ID.
pub(super) fn generated(generator: &Map<String, Value>) -> Value {
    let id = generator.get("id").and_then(Value::as_str).unwrap_or_default();
    let size = generator.get("params").and_then(|params| params.get("size")).cloned();
    match id {
        "uuidv4" => json!({"name": "uuid", "args": [4]}),
        "uuidv7" => json!({"name": "uuid", "args": [7]}),
        "cuid" => json!({"name": "cuid", "args": [1]}),
        "cuid2" => json!({"name": "cuid", "args": [2]}),
        "timestampNow" => json!({"name": "now", "args": []}),
        "nanoid" => json!({"name": "nanoid", "args": size.into_iter().collect::<Vec<_>>()}),
        other => json!({"name": other, "args": []}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_json_string_and_number_defaults_are_distinct() {
        assert_eq!(literal("Json", &json!("70"), false), json!("\"70\""));
        assert_eq!(literal("Json", &json!(70), false), json!("70"));
        let list = json!({"kind": "literal", "value": ["70", 70]});
        assert_eq!(
            stored("Json", true, false, list.as_object().unwrap()),
            Some(json!(["\"70\"", "70"]))
        );
    }

    #[test]
    fn defaults_read_as_a_prisma_7_schema_writes_them() {
        assert_eq!(function("autoincrement()"), json!({"name": "autoincrement", "args": []}));
        assert_eq!(function("now()"), json!({"name": "now", "args": []}));
        assert_eq!(
            function("gen_random_uuid()"),
            json!({"name": "dbgenerated", "args": ["gen_random_uuid()"]})
        );
        assert_eq!(
            function("concat('a,b', 'c')"),
            json!({"name": "dbgenerated", "args": ["concat('a,b', 'c')"]})
        );
        assert_eq!(literal("Decimal", &json!("0.00"), false), json!(0));
        assert_eq!(literal("Decimal", &json!("1.50"), false), json!(1.5));
        assert_eq!(literal("BigInt", &json!("42"), false), json!("42"));
        assert_eq!(
            literal("DateTime", &json!("2024-01-01T00:00:00Z"), false),
            json!("2024-01-01T00:00:00+00:00")
        );
        assert_eq!(literal("Json", &json!({"a": 1}), false), json!("{\"a\":1}"));
        let empty = json!({"kind": "literal", "value": []});
        assert_eq!(stored("Json", true, false, empty.as_object().unwrap()), Some(json!([])));
        assert_eq!(stored("Json", false, false, empty.as_object().unwrap()), Some(json!("[]")));
        let objects = json!({"kind": "literal", "value": [{"a": 1}, []]});
        assert_eq!(
            stored("Json", true, false, objects.as_object().unwrap()),
            Some(json!(["{\"a\":1}", "[]"]))
        );
        let uuid = json!({"id": "uuidv4", "kind": "generator"});
        assert_eq!(generated(uuid.as_object().unwrap()), json!({"name": "uuid", "args": [4]}));
    }
}
