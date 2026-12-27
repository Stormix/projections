//! Numbers as documents write them, which the Engine can't always hold. It
//! holds integers to JavaScript's safe-integer range (±9007199254740991), but
//! documents bound `int64` values by `9223372036854775807`. [`parse`] reads a
//! document's JSON with every number exact: 64-bit integers as themselves, and
//! an integer past even those as its digits, in a string marked as an
//! integer's ([`big_integer`]). An extraction holds them as they are: its
//! writer, [`crate::Context::finish`], writes each number past the Engine's
//! range as an exact number, `{"exactNumber": "9223372036854775807"}` ("Exact
//! numbers" in the extractions contract), so an extractor copies what a
//! document says (a YAML manifest's `maximum: 9223372036854775807`) as it is.

use serde_json::{Map, Value};

/// Marks a string holding an integer's digits: a private-use character. A document's own string that starts with it
/// gains a second one when [`parse`] reads it, so one mark followed by digits is only ever an integer.
pub(crate) const INTEGER: char = '\u{E000}';

/// The largest integer JavaScript holds exactly, `Number.MAX_SAFE_INTEGER`, as the Engine checks numbers against it.
const SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The reserved name of an exact number.
const EXACT_NUMBER: &str = "exactNumber";

/// The digits of an integer past 64 bits, which `parse` keeps as a marked string; `None` for any other value.
pub fn big_integer(value: &Value) -> Option<&str> {
    marked_digits(value.as_str()?)
}

/// The digits a marked string holds: the mark, then an integer's.
fn marked_digits(text: &str) -> Option<&str> {
    let digits = text.strip_prefix(INTEGER)?;
    let unsigned = digits.strip_prefix('-').unwrap_or(digits);
    (!unsigned.is_empty() && unsigned.bytes().all(|byte| byte.is_ascii_digit())).then_some(digits)
}

/// The string a value `parse` read holds, as its document wrote it: `None` for an integer past 64 bits
/// ([`big_integer`]), for a double's text a replayed value keeps as it was written, and for anything but a string.
pub fn string(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    if marked_exact(text).is_some() {
        return None;
    }
    Some(text.strip_prefix(INTEGER).filter(|rest| rest.starts_with(INTEGER)).unwrap_or(text))
}

/// `value` as compact JSON, an integer past 64 bits (`big_integer`) as the number it is and every string as its
/// document wrote it, at any depth.
pub fn text(value: &Value) -> String {
    if let Some(number) = value.as_str().and_then(marked_exact) {
        return number;
    }
    match value {
        Value::String(_) => Value::from(string(value).unwrap_or_default()).to_string(),
        Value::Array(items) => format!("[{}]", items.iter().map(text).collect::<Vec<_>>().join(",")),
        Value::Object(fields) => {
            let fields = fields
                .iter()
                .map(|(key, value)| format!("{}:{}", Value::from(key.as_str()), text(value)));
            format!("{{{}}}", fields.collect::<Vec<_>>().join(","))
        }
        other => other.to_string(),
    }
}

/// `source` as JSON, every integer exact: past 64 bits, its digits as a marked string (`big_integer`). A string value
/// that starts with the mark gains a second one, which [`string`], [`text`] and the extraction's writer remove.
pub fn parse(source: &str) -> serde_json::Result<Value> {
    serde_json::from_str(&marked(source))
}

/// `source` with each integer literal no 64-bit integer holds written as a marked string of its digits, and each
/// string value that starts with the mark (as a character or an escape) given a second one. Keys are left as written.
fn marked(source: &str) -> String {
    let mut result = String::with_capacity(source.len());
    let mut characters = source.char_indices().peekable();
    // Whether each open container is an object, and whether the next string in it is a key.
    let mut objects: Vec<bool> = Vec::new();
    let mut key = false;
    while let Some((start, character)) = characters.next() {
        match character {
            '"' => {
                let end = string_end(source, start);
                let literal = &source[start..end];
                result.push('"');
                if !key && starts_with_mark(&literal[1..]) {
                    result.push(INTEGER);
                }
                result.push_str(&literal[1..]);
                while characters.peek().is_some_and(|&(at, _)| at < end) {
                    characters.next();
                }
                key = false;
                continue;
            }
            '{' | '[' => {
                objects.push(character == '{');
                key = character == '{';
            }
            '}' | ']' => {
                objects.pop();
            }
            ',' => key = objects.last() == Some(&true),
            ':' => key = false,
            '-' | '0'..='9' => {
                let mut end = start + character.len_utf8();
                while let Some(&(at, next)) = characters.peek() {
                    if !(next.is_ascii_digit() || matches!(next, '.' | 'e' | 'E' | '+' | '-')) {
                        break;
                    }
                    end = at + next.len_utf8();
                    characters.next();
                }
                let number = &source[start..end];
                // Only an integer JSON's grammar allows: anything else is left for the JSON parser to reject.
                if integer_text(number) && number.parse::<i64>().is_err() && number.parse::<u64>().is_err() {
                    result.push('"');
                    result.push(INTEGER);
                    result.push_str(number);
                    result.push('"');
                } else {
                    result.push_str(number);
                }
                continue;
            }
            _ => {}
        }
        result.push(character);
    }
    result
}

/// Where the string literal that opens at `start` ends: just past its closing quote, or the end of `source`.
fn string_end(source: &str, start: usize) -> usize {
    let mut escaped = false;
    for (at, character) in source[start + 1..].char_indices() {
        match character {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '"' => return start + 1 + at + 1,
            _ => {}
        }
    }
    source.len()
}

/// Whether a string literal's text (after its opening quote) starts with the mark, as itself or as `\uE000`.
fn starts_with_mark(text: &str) -> bool {
    text.starts_with(INTEGER) || text.get(..6).is_some_and(|escape| escape.eq_ignore_ascii_case("\\ue000"))
}

/// Writes an extraction's free-form data (its items' `data` and its `metadata`) as the Engine holds it ("Reserved forms"
/// in the extractions contract): first each one-key object whose key is `exactNumber` after any `~` escaped with one
/// more `~`, then each number past JavaScript's safe-integer range, and each integer [`parse`] marked, as an exact
/// number. A string [`parse`] gave a second mark loses it.
pub(crate) fn write(extraction: &mut Map<String, Value>) {
    free_form(extraction, fields);
}

/// An extraction another SDK's writer wrote, as an extractor holds it: what a program in another language that an
/// extractor runs writes (a Python, Go or .NET built-in's), read back before the extractor's own writer,
/// [`crate::Context::finish`], writes it again. Each value of its items' `data` and its `metadata` is read as a replayed
/// generated value is: each exact number as the number it is, each escaped key with one `~` less, and each string that
/// starts with the mark given a second one. So the extraction is written as that writer wrote it, its exact numbers
/// never escaped as real objects. Anything but an object is left as it is.
pub fn read_written(extraction: &mut Value) {
    if let Value::Object(extraction) = extraction {
        free_form(extraction, |fields| {
            for value in fields.values_mut() {
                *value = decode(value.take());
            }
        });
    }
}

/// A value a writer wrote, whole, as an extractor holds it ([`read_written`] for one value rather than an extraction's
/// free-form data): for a document a writer wrote that an extractor puts inside its own data, such as a saved
/// extraction or comparison it embeds, which [`crate::Context::finish`] then writes again as that writer wrote it.
pub fn read_written_value(value: Value) -> Value {
    decode(value)
}

/// Applies `each` to an extraction's free-form data: each item's `data` and its `metadata`.
fn free_form(extraction: &mut Map<String, Value>, each: impl Fn(&mut Map<String, Value>)) {
    for collection in ["entities", "relationships"] {
        let Some(Value::Array(items)) = extraction.get_mut(collection) else {
            continue;
        };
        for item in items {
            if let Some(Value::Object(data)) = item.get_mut("data") {
                each(data);
            }
        }
    }
    if let Some(Value::Object(metadata)) = extraction.get_mut("metadata") {
        each(metadata);
    }
}

/// Writes each value of `fields`, never `fields` itself: an item's `data` and the `metadata` aren't forms.
fn fields(fields: &mut Map<String, Value>) {
    for value in fields.values_mut() {
        written(value);
    }
}

fn written(value: &mut Value) {
    match value {
        Value::Number(number) => {
            if let Some(text) = exact_text(number) {
                *value = exact(text);
            }
        }
        Value::String(text) => {
            if let Some(canonical) = marked_exact(text) {
                *value = exact(canonical);
            } else if text.starts_with(INTEGER) && text[INTEGER.len_utf8()..].starts_with(INTEGER) {
                // A document's own string that starts with the mark: the second one `parse` gave it goes.
                text.replace_range(..INTEGER.len_utf8(), "");
            }
        }
        Value::Array(items) => items.iter_mut().for_each(written),
        Value::Object(object) => {
            escape(object);
            fields(object);
        }
        Value::Null | Value::Bool(_) => {}
    }
}

/// `value` as an extractor holds it, read back from what a writer wrote (a generated value the generation store
/// replays): each exact number as the number it is (an `i64`, a `u64`, a
/// marked integer past 64 bits as [`parse`] keeps one, or an `f64`), each escaped key with one `~` less, and each
/// string that starts with the mark given a second one, as [`parse`] gives it. Writing the result again gives `value`.
pub(crate) fn decode(value: Value) -> Value {
    match value {
        Value::String(text) if text.starts_with(INTEGER) => Value::String(format!("{INTEGER}{text}")),
        Value::Array(items) => Value::Array(items.into_iter().map(decode).collect()),
        Value::Object(object) => {
            if let Some(number) = exact_value(&object) {
                return number;
            }
            let only = object.len() == 1;
            object
                .into_iter()
                .map(|(key, item)| match key.strip_prefix('~') {
                    Some(name) if only && name.trim_start_matches('~') == EXACT_NUMBER => (name.to_owned(), decode(item)),
                    _ => (key, decode(item)),
                })
                .collect::<Map<_, _>>()
                .into()
        }
        other => other,
    }
}

/// The canonical text a marked string holds: an integer's digits, or (as [`decode`] keeps a double's text no `f64`
/// holds) a double's text in exponent form.
fn marked_exact(text: &str) -> Option<String> {
    if let Some(digits) = marked_digits(text) {
        return Some(canonical_integer(digits));
    }
    text.strip_prefix(INTEGER).filter(|rest| exponent_text(rest)).map(str::to_owned)
}

/// Whether `text` is a double's text as an exact number writes it: `-?[1-9](\.[0-9]*[1-9])?e[+-](0|[1-9][0-9]*)`.
fn exponent_text(text: &str) -> bool {
    let Some((significand, exponent)) = text.strip_prefix('-').unwrap_or(text).split_once('e') else {
        return false;
    };
    let (whole, fraction) = significand.split_once('.').unwrap_or((significand, ""));
    let digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    let fraction_ok = significand.len() == whole.len() || (!fraction.is_empty() && digits(fraction) && !fraction.ends_with('0'));
    let power = exponent.strip_prefix(['+', '-']).unwrap_or("");
    whole.len() == 1
        && whole != "0"
        && digits(whole)
        && fraction_ok
        && !power.is_empty()
        && digits(power)
        && (power == "0" || !power.starts_with('0'))
}

/// Whether `text` is an integer's text as an exact number writes it: `-?(0|[1-9][0-9]*)`.
fn integer_text(text: &str) -> bool {
    let digits = text.strip_prefix('-').unwrap_or(text);
    !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()) && (digits == "0" || !digits.starts_with('0'))
}

/// The number an exact number holds, `None` for any other object, one whose text isn't canonical included. A double's
/// text that no `f64` writes (`1e+400`, or more digits than a double has) stays its text, marked, so writing it again
/// gives it back.
fn exact_value(object: &Map<String, Value>) -> Option<Value> {
    let text = object.get(EXACT_NUMBER).filter(|_| object.len() == 1)?.as_str()?;
    if exponent_text(text) {
        let held = text.parse::<f64>().ok().filter(|float| exponential(*float) == text);
        return match held.and_then(serde_json::Number::from_f64) {
            Some(number) => Some(Value::Number(number)),
            None => Some(Value::String(format!("{INTEGER}{text}"))),
        };
    }
    if !integer_text(text) {
        return None;
    }
    text.parse::<i64>()
        .map(Value::from)
        .or_else(|_| text.parse::<u64>().map(Value::from))
        .ok()
        .or_else(|| parse(text).ok())
}

/// Escapes a one-key object whose key is `exactNumber` after any `~` with one more `~`, whatever its value.
fn escape(object: &mut Map<String, Value>) {
    let Some(key) = object.keys().next().filter(|_| object.len() == 1).cloned() else {
        return;
    };
    if key.trim_start_matches('~') == EXACT_NUMBER {
        let inner = object.remove(&key).unwrap_or_default();
        object.insert(format!("~{key}"), inner);
    }
}

fn exact(text: String) -> Value {
    let mut object = Map::new();
    object.insert(EXACT_NUMBER.to_owned(), Value::from(text));
    Value::Object(object)
}

/// An integer's canonical text: its digits, `-` when negative, without leading zeros.
fn canonical_integer(digits: &str) -> String {
    let (sign, magnitude) = digits.strip_prefix('-').map_or(("", digits), |magnitude| ("-", magnitude));
    let magnitude = magnitude.trim_start_matches('0');
    match magnitude {
        "" => "0".to_owned(),
        _ => format!("{sign}{magnitude}"),
    }
}

/// The canonical text of a number the Engine can't hold, `None` for one it can: an integer outside ±(2^53 − 1) as its
/// digits, and an integer-valued double of that magnitude in exponent form, as ECMAScript's `toExponential()` writes it
/// (`1e+308`, `9.223372036854776e+18`), so it never shares a text with an integer.
fn exact_text(number: &serde_json::Number) -> Option<String> {
    if let Some(integer) = number.as_i64() {
        return (integer.unsigned_abs() > SAFE_INTEGER).then(|| integer.to_string());
    }
    if let Some(integer) = number.as_u64() {
        return (integer > SAFE_INTEGER).then(|| integer.to_string());
    }
    let float = number.as_f64()?;
    (float.fract() == 0.0 && float.abs() > SAFE_INTEGER as f64).then(|| exponential(float))
}

/// A double as ECMAScript's `Number#toExponential()` writes it: its shortest round-trip digits, one before the point,
/// and a signed exponent.
fn exponential(float: f64) -> String {
    let written = format!("{float:e}");
    match written.split_once('e') {
        Some((digits, exponent)) if !exponent.starts_with('-') => format!("{digits}e+{exponent}"),
        _ => written,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn written_data(data: Value) -> Value {
        let mut extraction = json!({"entities": [{"id": "a", "data": data}], "relationships": []});
        write(extraction.as_object_mut().unwrap());
        extraction["entities"][0]["data"].clone()
    }

    #[test]
    fn numbers_past_javascripts_safe_range_are_exact_numbers_in_canonical_text() {
        let data = written_data(json!({
            "integers": [i64::MIN, 9_223_372_036_854_775_000_i64, u64::MAX, 9_007_199_254_740_992_u64],
            "doubles": [1e308, -1e308, 9_223_372_036_854_775_808.0_f64, 1e21, 9_007_199_254_740_992.0_f64],
            "safe": [9_007_199_254_740_991_i64, -9_007_199_254_740_991_i64, 1.5, 1e15, 0, 0.1],
        }));
        let exact = |text: &str| json!({"exactNumber": text});
        assert_eq!(
            data["integers"],
            json!([
                exact("-9223372036854775808"),
                exact("9223372036854775000"),
                exact("18446744073709551615"),
                exact("9007199254740992")
            ])
        );
        assert_eq!(
            data["doubles"],
            json!([
                exact("1e+308"),
                exact("-1e+308"),
                exact("9.223372036854776e+18"),
                exact("1e+21"),
                exact("9.007199254740992e+15")
            ])
        );
        assert_eq!(
            data["safe"],
            json!([9_007_199_254_740_991_i64, -9_007_199_254_740_991_i64, 1.5, 1e15, 0, 0.1])
        );
    }

    #[test]
    fn an_object_like_a_reserved_form_is_escaped_whatever_its_value() {
        let data = written_data(json!({
            "tag": {"exactNumber": "12"},
            "escaped": {"~exactNumber": 5},
            "nested": [{"exactNumber": {"exactNumber": "1"}}],
            "wider": {"exactNumber": "1", "unit": "B"},
        }));
        assert_eq!(data["tag"], json!({"~exactNumber": "12"}));
        assert_eq!(data["escaped"], json!({"~~exactNumber": 5}));
        assert_eq!(data["nested"], json!([{"~exactNumber": {"~exactNumber": "1"}}]));
        assert_eq!(data["wider"], json!({"exactNumber": "1", "unit": "B"}));
        // An item's data is never a form itself, so it is never escaped.
        let data = written_data(json!({"exactNumber": "12"}));
        assert_eq!(data, json!({"exactNumber": "12"}));
    }

    #[test]
    fn an_integer_past_64_bits_and_a_string_of_its_mark_and_digits_stay_apart() {
        let source = "{\"\u{E000}key\": [340282366920938463463374607431768211455, \"\u{E000}340282366920938463463374607431768211455\", \
                      \"\\ue000x\", \"plain\"], \"other\": -123456789012345678901234567890}";
        let document = parse(source).unwrap();
        let list = &document["\u{E000}key"];
        assert_eq!(big_integer(&list[0]), Some("340282366920938463463374607431768211455"));
        assert_eq!(big_integer(&list[1]), None);
        assert_eq!(string(&list[1]), Some("\u{E000}340282366920938463463374607431768211455"));
        assert_eq!(string(&list[2]), Some("\u{E000}x"));
        assert_eq!(string(&list[3]), Some("plain"));
        assert_eq!(
            text(&document),
            "{\"other\":-123456789012345678901234567890,\"\u{E000}key\":[340282366920938463463374607431768211455,\"\u{E000}340282366920938463463374607431768211455\",\"\u{E000}x\",\"plain\"]}"
        );
        let data = written_data(document);
        assert_eq!(
            data["\u{E000}key"],
            json!([
                {"exactNumber": "340282366920938463463374607431768211455"},
                "\u{E000}340282366920938463463374607431768211455",
                "\u{E000}x",
                "plain"
            ])
        );
        assert_eq!(data["other"], json!({"exactNumber": "-123456789012345678901234567890"}));
    }

    #[test]
    fn what_a_writer_wrote_decodes_to_what_writes_it_again() {
        let data = json!({
            "integers": [9_223_372_036_854_775_807_i64, u64::MAX, "\u{E000}340282366920938463463374607431768211455"],
            "doubles": [1e308, 9_223_372_036_854_775_808.0_f64],
            "literal": {"exactNumber": "12"},
            "escaped": {"~exactNumber": 5},
            "text": "\u{E000}\u{E000}123",
            "plain": [1, 1.5, "x"],
        });
        let written = written_data(data);
        assert_eq!(written["text"], json!("\u{E000}123"));
        let replayed = decode(written.clone());
        assert_eq!(replayed["integers"][0], json!(9_223_372_036_854_775_807_i64));
        assert_eq!(replayed["literal"], json!({"exactNumber": "12"}));
        assert_eq!(replayed["doubles"][0], json!(1e308));
        let again = written_data(replayed);
        assert_eq!(again, written);
    }

    #[test]
    fn an_extraction_another_writer_wrote_is_written_again_as_it_was() {
        let wrote = json!({
            "entities": [{"id": "a", "data": {
                "max": {"exactNumber": "9223372036854775807"},
                "wide": {"exactNumber": "340282366920938463463374607431768211455"},
                "cap": {"exactNumber": "1e+308"},
                "real": {"~exactNumber": "12"},
                "mark": "\u{E000}12",
                "safe": 12,
            }}],
            "relationships": [{"id": "r", "data": {"n": {"exactNumber": "-9223372036854775808"}}}],
            "metadata": {"count": {"exactNumber": "18446744073709551615"}},
        });
        let mut held = wrote.clone();
        read_written(&mut held);
        let data = &held["entities"][0]["data"];
        assert_eq!(data["max"], json!(i64::MAX));
        assert_eq!(big_integer(&data["wide"]), Some("340282366920938463463374607431768211455"));
        assert_eq!(data["cap"], json!(1e308));
        assert_eq!(data["real"], json!({"exactNumber": "12"}));
        assert_eq!(held["metadata"]["count"], json!(u64::MAX));
        write(held.as_object_mut().unwrap());
        assert_eq!(held, wrote);
    }

    #[test]
    fn a_doubles_text_no_f64_holds_decodes_to_what_writes_it_again() {
        for text in ["1e+400", "-1e+400", "1.00000000000000000001e+20"] {
            let written = json!({"value": {"exactNumber": text}});
            let again = written_data(decode(written.clone()));
            assert_eq!(again, written, "{text}");
        }
        assert!(!exponent_text("1.0e+5") && !exponent_text("01e+5") && !exponent_text("1e+05") && !exponent_text("1e5"));
        assert!(exponent_text("9.223372036854776e+18") && exponent_text("-1e-7") && exponent_text("1e+0"));
    }

    #[test]
    fn a_yaml_documents_string_that_starts_with_the_mark_is_written_as_it_was() {
        let document = crate::yaml::parse_yaml("value: \"\\uE000123\"\nother: \"\\uE000\\uE000x\"\n", "test.yaml").unwrap();
        assert_eq!(string(&document["value"]), Some("\u{E000}123"));
        let data = written_data(document);
        assert_eq!(data, json!({"value": "\u{E000}123", "other": "\u{E000}\u{E000}x"}));
    }

    #[test]
    fn a_malformed_integer_is_left_for_the_json_parser_to_reject() {
        for source in ["{\"maximum\":012345678901234567890}", "[--1]", "[-012345678901234567890]"] {
            assert!(parse(source).is_err(), "{source}");
        }
    }

    #[test]
    fn an_exact_number_whose_text_isnt_canonical_is_an_ordinary_object() {
        for text in ["n/a", "007", "+5", "1E+20", "1e20", ""] {
            let written = json!({"value": {"exactNumber": text}});
            assert_eq!(decode(written.clone()), written, "{text}");
            assert_eq!(written_data(decode(written)), json!({"value": {"~exactNumber": text}}), "{text}");
        }
    }
}
