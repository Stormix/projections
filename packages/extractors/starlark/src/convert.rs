//! Values between JSON and Starlark: what a script reads are plain dicts and lists, copies of the state, and what it
//! writes back is checked JSON.
//!
//! JSON comes in two forms. The state and its documents are in the form the SDK's [`numbers::parse`] reads: an
//! integer past 64 bits is a marked string of its digits, and a string that starts with the mark has a second one.
//! [`to_starlark`] reads that form (the integer is a Starlark `int`), and [`to_data`] writes it, for an item's free-form
//! `data`, which the extraction's writer then writes with its numbers exact. Everything else (options, inputs, stage
//! names, an item's ID and label) is literal: [`literal_to_starlark`] and [`to_json`].

use crate::constants::MAX_NESTING;
use anyhow::{Result, anyhow, bail};
use num_bigint::BigInt;
use projections_extractor_sdk::numbers;
use serde_json::Value as Json;
use starlark::values::dict::{AllocDict, DictRef};
use starlark::values::list::{AllocList, ListRef};
use starlark::values::none::NoneType;
use starlark::values::tuple::TupleRef;
use starlark::values::{Heap, Value};

/// `json` as a Starlark value: `null` is `None`, an object a dict (in its keys' order), an array a list, and a string
/// as its document wrote it.
pub fn to_starlark<'v>(heap: Heap<'v>, json: &Json) -> Value<'v> {
    match json {
        Json::Null => heap.alloc(NoneType),
        Json::Bool(value) => heap.alloc(*value),
        Json::Number(number) => number_value(heap, number),
        Json::String(_) => string_value(heap, json),
        Json::Array(items) => heap.alloc(AllocList(items.iter().map(|item| to_starlark(heap, item)))),
        Json::Object(map) => heap.alloc(AllocDict(map.iter().map(|(key, value)| (key.as_str(), to_starlark(heap, value))))),
    }
}

/// An item of the state (an entity or relationship) as a Starlark dict: its free-form `data` in the form
/// [`numbers::parse`] reads, which [`to_starlark`] reads, and its other fields (its ID and label among them) literal.
pub fn item_to_starlark<'v>(heap: Heap<'v>, item: &Json) -> Value<'v> {
    fields_to_starlark(heap, item, &["data"])
}

/// `item`, an object, as a Starlark dict: the fields `read` names in the form [`numbers::parse`] reads (values read
/// from a document, such as an item's `data`), and its other fields literal.
pub fn fields_to_starlark<'v>(heap: Heap<'v>, item: &Json, read: &[&str]) -> Value<'v> {
    match item {
        Json::Object(fields) => {
            let fields = fields
                .iter()
                .map(|(key, value)| {
                    let value = if read.contains(&key.as_str()) {
                        value.clone()
                    } else {
                        parsed(value)
                    };
                    (key.clone(), value)
                })
                .collect();
            to_starlark(heap, &Json::Object(fields))
        }
        other => literal_to_starlark(heap, other),
    }
}

/// `json`, literal JSON such as a definition's inputs, as a Starlark value: every string as it is.
pub fn literal_to_starlark<'v>(heap: Heap<'v>, json: &Json) -> Value<'v> {
    to_starlark(heap, &parsed(json))
}

/// `json`, literal JSON, in the form [`numbers::parse`] reads, which an item's `data` holds: a string that starts with
/// the integer mark gets a second one.
pub fn parsed(json: &Json) -> Json {
    numbers::parse(&json.to_string()).unwrap_or_else(|_| json.clone())
}

/// A JSON number as a Starlark `int` when it's a whole number, else a `float`.
fn number_value<'v>(heap: Heap<'v>, number: &serde_json::Number) -> Value<'v> {
    if let Some(whole) = number.as_i64() {
        heap.alloc(whole)
    } else if let Some(whole) = number.as_u64() {
        heap.alloc(whole)
    } else {
        heap.alloc(number.as_f64().unwrap_or_default())
    }
}

/// A string [`numbers::parse`] read: an integer past 64 bits as an `int`, a document's own string as it wrote it, and
/// a double's text a replayed value kept (one no `f64` holds exactly) as the nearest `float`.
fn string_value<'v>(heap: Heap<'v>, json: &Json) -> Value<'v> {
    if let Some(integer) = numbers::big_integer(json).and_then(|digits| digits.parse::<BigInt>().ok()) {
        heap.alloc(integer)
    } else if let Some(text) = numbers::string(json) {
        heap.alloc(text)
    } else {
        heap.alloc(numbers::text(json).parse::<f64>().unwrap_or(f64::NAN))
    }
}

/// `value` as literal JSON, failing, naming `what`, on a value JSON can't hold (a function, a dict with a non-string
/// key, a list that contains itself or nests too deeply).
pub fn to_json(value: Value<'_>, what: &str) -> Result<Json> {
    walk(value, Form::Literal, &mut Vec::new()).map_err(|error| shapeless(what, &error))
}

/// `value` as an item's free-form `data` holds it, in the form [`numbers::parse`] reads, so the extraction's writer
/// writes it as the script made it: an `int` past 64 bits as an exact number. Fails, naming `what`, on a value JSON
/// can't hold.
pub fn to_data(value: Value<'_>, what: &str) -> Result<Json> {
    walk(value, Form::Parsed, &mut Vec::new()).map_err(|error| shapeless(what, &error))
}

/// That `what` isn't a value JSON holds.
fn shapeless(what: &str, error: &anyhow::Error) -> anyhow::Error {
    anyhow!("{what} must be JSON-shaped (None, bools, numbers, strings, lists and dicts with string keys): {error}")
}

/// `value`, a script's `None`, bool, `int` or finite `float`, as JSON. Anything else, a `struct` or a function among
/// them, isn't data; an infinite or NaN `float` has no JSON form (serde_json would write it as `null`).
fn scalar(value: Value<'_>) -> Result<Json> {
    match value.get_type() {
        "NoneType" | "bool" | "int" => value.to_json_value(),
        "float" => match value.to_json_value()? {
            Json::Null => bail!("{} isn't a finite number", value.to_repr()),
            number => Ok(number),
        },
        other => bail!(
            "{} is a {other}, not None, a bool, a number, a string, a list or a dict",
            value.to_repr()
        ),
    }
}

/// Which JSON a script's value becomes: as written, or in the form [`numbers::parse`] reads, which an item's `data`
/// holds.
#[derive(Clone, Copy, PartialEq)]
enum Form {
    Literal,
    Parsed,
}

/// `value`, inside the containers `enclosing`, as JSON in `form`. Fails on a container that holds itself, as a list a
/// script appended to itself does, or that nests deeper than [`MAX_NESTING`], rather than recursing without end.
fn walk<'v>(value: Value<'v>, form: Form, enclosing: &mut Vec<Value<'v>>) -> Result<Json> {
    if let Some(text) = value.unpack_str() {
        // In data, a string that starts with the integer mark gets a second one, as a document's would.
        return match form {
            Form::Literal => Ok(Json::from(text)),
            Form::Parsed => Ok(numbers::parse(&Json::from(text).to_string())?),
        };
    } else if form == Form::Parsed && value.get_type() == "int" {
        // An `int`'s repr is its digits; `parse` keeps one past 64 bits exact.
        return Ok(numbers::parse(&value.to_repr())?);
    }
    let items = ListRef::from_value(value)
        .map(|list| list.content())
        .or_else(|| TupleRef::from_value(value).map(|tuple| tuple.content()));
    let dict = DictRef::from_value(value);
    if items.is_none() && dict.is_none() {
        return scalar(value);
    }
    if enclosing.iter().any(|outer| outer.ptr_eq(value)) {
        bail!("a {} contains itself", value.get_type());
    } else if enclosing.len() >= MAX_NESTING {
        bail!("lists and dicts nest more than {MAX_NESTING} deep");
    }
    enclosing.push(value);
    let json = if let Some(items) = items {
        Json::Array(items.iter().map(|item| walk(*item, form, enclosing)).collect::<Result<_>>()?)
    } else {
        let mut object = serde_json::Map::new();
        for (key, item) in dict.iter().flat_map(|dict| dict.iter().collect::<Vec<_>>()) {
            let Some(key) = key.unpack_str() else {
                bail!("a dict key is {} ({}), not a string", key.to_repr(), key.get_type());
            };
            object.insert(key.to_owned(), walk(item, form, enclosing)?);
        }
        Json::Object(object)
    };
    enclosing.pop();
    Ok(json)
}
