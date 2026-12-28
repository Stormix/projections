//! Protocol cases' native values: `{"native": [type, text]}`, a number built as a Rust extractor holds it, since one
//! read from the case's JSON would already have been rounded; `{"record": fields}`, a typed record's fields as
//! `serde_json` writes them; `{"replayed": [path, model]}`, the value the generation
//! store replays; and `{"input": name}`, an input as the extractor reads it.

use anyhow::{Context as _, Result, bail};
use projections_extractor_sdk::{Basis, Context};
use serde_json::Value;

/// `value` with each `{"native": [type, text]}` in it the number a Rust extractor holds: an `i64`, a `u64`, an `f64`, or
/// an integer of any size (`integer`) as the narrowest of those that holds it, else as [`numbers::parse`] keeps one past
/// 64 bits, and `json` as [`numbers::parse`] reads a document holding `text`.
///
/// [`numbers::parse`]: projections_extractor_sdk::numbers::parse
pub fn native(cx: &Context, value: Value) -> Result<Value> {
    Ok(match value {
        Value::Object(object) if object.len() == 1 && object.contains_key("replayed") => {
            let (path, model) = (
                object["replayed"][0].as_str().unwrap_or_default(),
                object["replayed"][1].as_str().unwrap_or_default(),
            );
            let basis = Basis::new().keep("model", model)?;
            cx.generations()
                .get(path, &basis)
                .cloned()
                .context("the generation store holds no such value")?
        }
        Value::Object(mut object) if object.len() == 1 && object.contains_key("record") => {
            native(cx, object.remove("record").unwrap_or_default())?
        }
        Value::Object(object) if object.len() == 1 && object.contains_key("input") => {
            cx.definition()["inputs"][object["input"].as_str().unwrap_or_default()].clone()
        }
        Value::Object(object) if object.len() == 1 && object.contains_key("native") => {
            let (kind, text) = (object["native"][0].as_str(), object["native"][1].as_str().unwrap_or_default());
            match kind {
                Some("int64") => Value::from(text.parse::<i64>()?),
                Some("uint64") => Value::from(text.parse::<u64>()?),
                Some("double") => Value::from(text.parse::<f64>()?),
                Some("json") => projections_extractor_sdk::numbers::parse(text)?,
                Some("integer") => match (text.parse::<i64>(), text.parse::<u64>()) {
                    (Ok(integer), _) => Value::from(integer),
                    (_, Ok(integer)) => Value::from(integer),
                    _ => projections_extractor_sdk::numbers::parse(text)?,
                },
                other => bail!("no native type {other:?}"),
            }
        }
        Value::Object(object) => Value::Object(
            object
                .into_iter()
                .map(|(key, item)| Ok((key, native(cx, item)?)))
                .collect::<Result<_>>()?,
        ),
        Value::Array(items) => Value::Array(items.into_iter().map(|item| native(cx, item)).collect::<Result<_>>()?),
        other => other,
    })
}
