//! An index's SQL and option values as Prisma compares them for its identity, and JSON with every object's keys in
//! order, byte for byte what @githubnext/projections-prisma writes for them in JavaScript, so both give an index the
//! same ID.

use serde_json::{Map, Value};

/// `value` as JSON with array-index keys first and other keys ordered by UTF-16, at every depth.
pub(super) fn canonical(value: &Value) -> String {
    let mut out = String::new();
    write(value, &mut out);
    out
}

/// JavaScript's array-index property names are canonical decimal integers below 2^32 - 1.
fn array_index(key: &str) -> Option<u32> {
    let index = key.parse::<u32>().ok()?;
    (index != u32::MAX && index.to_string() == key).then_some(index)
}

fn write(value: &Value, out: &mut String) {
    match value {
        Value::Null | Value::Bool(_) | Value::String(_) => out.push_str(&value.to_string()),
        Value::Number(number) => out.push_str(&number_text(number.as_f64().unwrap_or(0.0))),
        Value::Array(items) => {
            out.push('[');
            for (at, item) in items.iter().enumerate() {
                if at > 0 {
                    out.push(',');
                }
                write(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| match (array_index(a), array_index(b)) {
                (Some(a), Some(b)) => a.cmp(&b),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => a.encode_utf16().cmp(b.encode_utf16()),
            });
            out.push('{');
            for (at, key) in keys.into_iter().enumerate() {
                if at > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String(key.clone()).to_string());
                out.push(':');
                write(&map[key], out);
            }
            out.push('}');
        }
    }
}

/// Whether `c` is whitespace to a JavaScript regular expression's `\s` (and `String.prototype.trim`): its white space
/// and line terminators, which include U+FEFF and exclude U+0085, unlike [`char::is_whitespace`].
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// `text` with each run of JavaScript whitespace one space, trimmed.
fn collapsed(text: &str) -> String {
    text.split(is_js_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// SQL as Prisma compares it for an index's identity (its `normalizeSqlBody`): each run of whitespace one space,
/// trimmed; when the SQL holds a line comment (`--`), each line so, its blank lines dropped and its lines kept apart,
/// since a line break ends the comment.
pub(super) fn normalized_sql(sql: &str) -> String {
    if !sql.contains("--") {
        return collapsed(sql);
    }
    sql.split("\r\n")
        .flat_map(|part| part.split(['\r', '\n']))
        .map(collapsed)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// An index option's value as Prisma compares it for an index's identity (its `normalizeIndexOptionValue`): `on` or
/// `off` for each spelling of a boolean, an object or list as JSON with its keys in order, anything else as
/// JavaScript's `String` writes it, so `70` and `"70"` are one value.
fn normalized_option(value: &Value) -> String {
    match value {
        Value::Bool(true) => "on".to_owned(),
        Value::Bool(false) => "off".to_owned(),
        Value::String(text) if text == "true" || text == "on" => "on".to_owned(),
        Value::String(text) if text == "false" || text == "off" => "off".to_owned(),
        Value::String(text) => text.clone(),
        Value::Object(_) | Value::Array(_) => canonical(value),
        Value::Number(number) => number_text(number.as_f64().unwrap_or(0.0)),
        Value::Null => "null".to_owned(),
    }
}

/// An index's options as its identity has them: each value as Prisma compares it, keys in order, as JSON.
pub(super) fn identified_options(options: &Value) -> String {
    match options {
        Value::Object(map) => {
            let normalized: Map<String, Value> = map
                .iter()
                .map(|(key, value)| (key.clone(), Value::String(normalized_option(value))))
                .collect();
            canonical(&Value::Object(normalized))
        }
        other => canonical(other),
    }
}

/// A number as JavaScript writes it (Number::toString): its shortest round-trip digits, in plain notation for decimal
/// exponents from -6 to 20 (`70`, `0.5`, `0.000001`) and otherwise as `1e+21` or `1.5e-7`.
fn number_text(number: f64) -> String {
    ryu_js::Buffer::new().format_finite(number).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn review_halfway_float_options_match_javascript() {
        let value = "1000000000000000.25".parse::<f64>().unwrap();
        assert_eq!(number_text(value), "1000000000000000.2");
        assert_eq!(number_text(-value), "-1000000000000000.2");
        assert_eq!(number_text("1000000000000000.75".parse().unwrap()), "1000000000000000.8");
        assert_eq!(number_text("999999999999999.25".parse().unwrap()), "999999999999999.2");
        assert_eq!(number_text(-0.0), "0");
        assert_eq!(
            identified_options(&json!({"config": {"n": value}})),
            identified_options(&json!({"config": {"n": 1000000000000000.2_f64}}))
        );
        assert_eq!(
            identified_options(&json!({"fillfactor": value})),
            identified_options(&json!({"fillfactor": "1000000000000000.2"}))
        );
    }

    #[test]
    fn review_array_index_keys_precede_other_keys_at_every_depth() {
        let value = json!({"config": {"10": "ten", "2": "two", "01": 1, "4294967294": 2, "4294967295": 3, "0": 0}});
        assert_eq!(
            canonical(&value),
            r#"{"config":{"0":0,"2":"two","10":"ten","4294967294":2,"01":1,"4294967295":3}}"#
        );
        assert_eq!(
            identified_options(&json!({"config": {"10": "ten", "2": "two"}})),
            r#"{"config":"{\"2\":\"two\",\"10\":\"ten\"}"}"#
        );
    }

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        let cases = [
            (0.0, "0"),
            (70.0, "70"),
            (16.0, "16"),
            (-2.5, "-2.5"),
            (0.1, "0.1"),
            (0.000001, "0.000001"),
            (0.0000001, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (123456789012345680000.0, "123456789012345680000"),
            (1e21, "1e+21"),
            (1.25e22, "1.25e+22"),
            (9007199254740993.0, "9007199254740992"),
        ];
        for (number, expected) in cases {
            assert_eq!(number_text(number), expected, "{number}");
        }
    }

    #[test]
    fn keys_are_sorted_at_every_depth_by_utf16_code_unit() {
        let value: Value =
            serde_json::from_str(r#"{"b":{"z":1.0,"a":[{"y":"\n","x":null}]},"a":"70","\ud83d\ude00":1,"\uff61":2}"#).unwrap();
        assert_eq!(
            canonical(&value),
            r#"{"a":"70","b":{"a":[{"x":null,"y":"\n"}],"z":1},"😀":1,"｡":2}"#
        );
        assert_eq!(canonical(&json!({"fillfactor": "70"})), r#"{"fillfactor":"70"}"#);
    }

    #[test]
    fn sql_and_options_are_compared_as_prisma_compares_them() {
        assert_eq!(normalized_sql("deleted_at  IS\n  NULL "), "deleted_at IS NULL");
        assert_eq!(normalized_sql("a = 1 -- one\n\n   AND b = 2"), "a = 1 -- one\nAND b = 2");
        assert_eq!(normalized_sql("a -- x\r\n b\r c"), "a -- x\nb\nc");
        assert_eq!(normalized_sql(" lower(handle)\n"), "lower(handle)");
        // JavaScript's `\s` has U+FEFF and U+3000, and not U+0085.
        assert_eq!(normalized_sql("\u{feff}a\u{3000}b\u{85}c "), "a b\u{85}c");
        assert_eq!(identified_options(&json!({"fillfactor": 70})), r#"{"fillfactor":"70"}"#);
        assert_eq!(
            identified_options(&json!({"fastupdate": true})),
            identified_options(&json!({"fastupdate": "on"}))
        );
        assert_eq!(
            identified_options(&json!({"b": false, "a": {"y": 1.5, "x": [1]}, "c": null})),
            r#"{"a":"{\"x\":[1],\"y\":1.5}","b":"off","c":"null"}"#
        );
    }
}
