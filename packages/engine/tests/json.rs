//! Strict JSON: unique keys, valid Unicode, finite safe numbers and a nesting
//! bound, with diagnostics that point at the offending value.

use projections_engine::{DeferredJson, parse_json};
use serde_json::{Value, json};

fn rejects(raw: &str, code: &str, path: &str) {
    let failure = parse_json(raw).expect_err(raw);
    assert_eq!(failure.len(), 1, "{failure:?}");
    assert_eq!(failure[0].code, code, "{raw}: {failure:?}");
    assert_eq!(failure[0].path, path, "{raw}: {failure:?}");
}

fn nested(depth: usize) -> String {
    format!("{}0{}", "[".repeat(depth), "]".repeat(depth))
}

#[test]
fn every_json_type_parses() {
    assert_eq!(
        parse_json(r#"{"a":[null,true,false,"s\n\u00e9",1,-1,1.5,{}]}"#).unwrap(),
        json!({"a": [null, true, false, "s\n\u{e9}", 1, -1, 1.5, {}]})
    );
}

#[test]
fn integers_are_bounded_by_the_javascript_safe_range() {
    for (raw, value) in [
        ("9007199254740991", json!(9_007_199_254_740_991_u64)),
        ("-9007199254740991", json!(-9_007_199_254_740_991_i64)),
        ("9007199254740991.0", json!(9_007_199_254_740_991.0)),
        ("-9007199254740991.0", json!(-9_007_199_254_740_991.0)),
    ] {
        assert_eq!(parse_json(raw).unwrap(), value, "{raw}");
    }
    for raw in [
        "9007199254740992",
        "-9007199254740992",
        "18446744073709551615",
        "9007199254740992.0",
        "-9007199254740992.0",
        "1e300",
    ] {
        rejects(raw, "unsafe-integer", "");
    }
}

#[test]
fn fractions_and_negative_zero_are_preserved_or_normalized() {
    assert_eq!(parse_json("1.5").unwrap(), json!(1.5));
    assert_eq!(parse_json("-2.5").unwrap(), json!(-2.5));
    assert_eq!(parse_json("2.0").unwrap(), json!(2.0));
    let zero = parse_json("-0.0").unwrap().as_f64().unwrap();
    assert_eq!(zero, 0.0);
    assert!(zero.is_sign_positive(), "negative zero becomes zero");
    assert!(parse_json("-0").unwrap().as_f64().unwrap().is_sign_positive());
}

#[test]
fn nesting_is_bounded_at_64_levels() {
    let mut value = &parse_json(&nested(64)).unwrap();
    for _ in 0..64 {
        value = &value[0];
    }
    assert_eq!(value, &json!(0));
    rejects(&nested(65), "depth-limit", &"/0".repeat(65));
    let object = format!("{}0{}", r#"{"k":"#.repeat(65), "}".repeat(65));
    rejects(&object, "depth-limit", &"/k".repeat(65));
}

#[test]
fn diagnostics_point_at_the_offending_value() {
    rejects(r#"[1,{"a":{"b":"x","b":1}}]"#, "duplicate-key", "/1/a/b");
    rejects(r#"{"a":[0,1,9007199254740993]}"#, "unsafe-integer", "/a/2");
    rejects(r#"{"a":[0,"\udc00"]}"#, "invalid-json", "/a/1");
    rejects(r#"{"a":nul}"#, "invalid-json", "/a");
    // An invalid key belongs to its object.
    rejects(r#"{"a":{"\udc00":1}}"#, "invalid-json", "/a");
    rejects("", "invalid-json", "");
    rejects("1 2", "invalid-json", "");
}

#[test]
fn duplicate_keys_are_detected_after_escapes_are_decoded() {
    rejects(r#"{"a":1,"\u0061":2}"#, "duplicate-key", "/a");
    let value: Value = parse_json(r#"{"a":1,"A":2}"#).unwrap();
    assert_eq!(value.as_object().unwrap().len(), 2);
}

fn deferred_rejects(raw: &str, code: &str, path: &str) {
    let failure = DeferredJson::parse(raw, &["big"]).err().expect(raw);
    assert_eq!(
        (failure[0].code.as_str(), failure[0].path.as_str()),
        (code, path),
        "{raw}: {failure:?}"
    );
}

#[test]
fn deferred_fields_are_parsed_one_at_a_time_by_the_same_rules() {
    let raw = r#"{"big":{"a":[1,{"b":null}]},"small":{"big":2},"other":[3]}"#;
    let mut document = DeferredJson::parse(raw, &["big", "other"]).unwrap();
    // Only the root's deferred fields wait; the rest is parsed, a nested `big` included.
    assert_eq!(document.value, json!({"small": {"big": 2}}));
    let mut keys: Vec<&str> = document.keys().collect();
    keys.sort_unstable();
    assert_eq!(keys, ["big", "other", "small"]);
    assert_eq!(document.take("big").unwrap(), json!({"a": [1, {"b": null}]}));
    // Taken once: released from the document.
    assert_eq!(document.take("big").unwrap(), Value::Null);
    assert_eq!(document.take("other").unwrap(), json!([3]));
    assert_eq!(document.take("absent").unwrap(), Value::Null);
    // A document that isn't an object has no fields.
    let scalar = DeferredJson::parse("[1]", &["big"]).unwrap();
    assert_eq!(scalar.value, json!([1]));
    assert_eq!(scalar.keys().count(), 0);
}

#[test]
fn deferred_fields_keep_the_documents_diagnostics() {
    // Syntax and duplicates are checked up front, at the field.
    deferred_rejects(r#"{"big":nul}"#, "invalid-json", "/big");
    deferred_rejects(r#"{"big":1,"big":2}"#, "duplicate-key", "/big");
    deferred_rejects(r#"{"big":1,"\u0062ig":2}"#, "duplicate-key", "/big");
    deferred_rejects(r#"{"small":[1,{"x":1,"x":2}],"big":1}"#, "duplicate-key", "/small/1/x");
    deferred_rejects(r#"{"big":1} 2"#, "invalid-json", "");
    // The rest of the rules when the field is taken, at its paths in the whole document.
    let take = |raw: &str| DeferredJson::parse(raw, &["big"]).unwrap().take("big").unwrap_err();
    let failure = take(r#"{"big":{"a":[0,9007199254740993]}}"#);
    assert_eq!((failure[0].code.as_str(), failure[0].path.as_str()), ("unsafe-integer", "/big/a/1"));
    let failure = take(r#"{"big":{"b":1,"b":2}}"#);
    assert_eq!((failure[0].code.as_str(), failure[0].path.as_str()), ("duplicate-key", "/big/b"));
    let failure = take(r#"{"big":[0,"\udc00"]}"#);
    assert_eq!((failure[0].code.as_str(), failure[0].path.as_str()), ("invalid-json", "/big/1"));
    // Its depth counts from the document's root.
    let within = format!(r#"{{"big":{}}}"#, nested(63));
    assert!(DeferredJson::parse(&within, &["big"]).unwrap().take("big").is_ok());
    let failure = take(&format!(r#"{{"big":{}}}"#, nested(64)));
    assert_eq!(
        (failure[0].code.as_str(), failure[0].path.clone()),
        ("depth-limit", format!("/big{}", "/0".repeat(64)))
    );
}

#[test]
fn an_unreadable_value_is_located_at_the_innermost_value_that_failed() {
    // A bad key belongs to its object, even after a sibling value was read.
    rejects(r#"{"a":{"b":[1]},"\udc00":2}"#, "invalid-json", "");
    rejects(r#"{"a":{"b":[1],"\udc00":2}}"#, "invalid-json", "/a");
    rejects(r#"[1,[2,tru]]"#, "invalid-json", "/1/1");
}

#[test]
fn an_unsafe_integer_names_the_exact_number_form_which_parses_as_any_object() {
    let failure = parse_json("9223372036854775807").unwrap_err();
    assert!(failure[0].message.contains(r#"{"exactNumber": "#), "{failure:?}");
    // The Engine interprets no reserved form: the tag is an ordinary object.
    let raw = r#"{"exactNumber":"9223372036854775807"}"#;
    assert_eq!(parse_json(raw).unwrap(), json!({"exactNumber": "9223372036854775807"}));
}
