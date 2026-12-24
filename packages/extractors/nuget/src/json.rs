//! Reading an assets file's JSON as NuGet writes it: strict JSON, read by the Engine, except for the one duplicate key
//! NuGet itself writes. A `nuget.config` that lists one feed under two names has the restore record the feed's URL
//! once per name under [`SOURCES`], each time with the same value.

use crate::constants::SOURCES;
use anyhow::{Result, anyhow};
use projections_extractor_dotnet_support::without_credentials;
use projections_extractor_sdk::{parse_json, without_bom};
use serde::de::{DeserializeSeed, Error, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value};
use std::{cell::RefCell, fmt};

/// An assets file's `text` (`project.assets.json`), parsed by the Engine as strictly as any JSON input, except that a
/// key repeated in the object at [`SOURCES`] with the same value is read once. Any other duplicate key, or one there
/// with a different value, fails, saying where it is.
pub fn parse_assets(text: &str) -> Result<Value> {
    let text = without_bom(text);
    parse_json(text).or_else(|strict| {
        let read = RefCell::new(Read::default());
        let mut deserializer = serde_json::Deserializer::from_str(text);
        let value = Seed {
            read: &read,
            place: Place::Root,
        }
        .deserialize(&mut deserializer)
        .and_then(|value| deserializer.end().map(|()| value));
        let read = read.into_inner();
        match (read.duplicate, value) {
            (Some(duplicate), _) => Err(anyhow!(duplicate)),
            // The Engine's other rules (safe numbers, nesting) still hold for the whole document.
            (None, Ok(value)) if read.tolerated => parse_json(&value.to_string()),
            _ => Err(strict),
        }
    })
}

/// What the tolerant reading found.
#[derive(Default)]
struct Read {
    /// Whether it read a duplicate key at [`SOURCES`] once.
    tolerated: bool,
    /// Why it stopped at a duplicate key it doesn't tolerate.
    duplicate: Option<String>,
}

/// Where a value sits.
#[derive(Clone, Copy)]
enum Place<'a> {
    Root,
    Field(&'a Seed<'a>, &'a str),
    Element(&'a Seed<'a>, usize),
}

#[derive(Clone, Copy)]
struct Seed<'a> {
    read: &'a RefCell<Read>,
    place: Place<'a>,
}

impl<'a> Seed<'a> {
    fn child(&'a self, place: Place<'a>) -> Seed<'a> {
        Seed { read: self.read, place }
    }

    /// The keys and indexes that lead here, from the root.
    fn steps(&self) -> Vec<String> {
        match self.place {
            Place::Root => vec![],
            Place::Field(parent, key) => {
                let mut steps = parent.steps();
                steps.push(key.to_owned());
                steps
            }
            Place::Element(parent, index) => {
                let mut steps = parent.steps();
                steps.push(index.to_string());
                steps
            }
        }
    }

    /// Whether this is the object at [`SOURCES`].
    fn is_sources(&self) -> bool {
        self.steps().iter().map(String::as_str).eq(SOURCES)
    }

    /// The JSON Pointer of `key` in this object, without a feed URL's credentials (`https://user:token@host/…`).
    fn pointer(&self, key: &str) -> String {
        let mut steps = self.steps();
        steps.push(key.to_owned());
        steps
            .iter()
            .map(|step| format!("/{}", without_credentials(step).replace('~', "~0").replace('/', "~1")))
            .collect()
    }

    fn duplicate<E: Error>(&self, key: &str, different: bool) -> E {
        let pointer = self.pointer(key);
        let said = if different {
            format!("Duplicate JSON object key with a different value at {pointer}")
        } else {
            format!("Duplicate JSON object key at {pointer}")
        };
        self.read.borrow_mut().duplicate = Some(said.clone());
        E::custom(said)
    }
}

impl<'de> DeserializeSeed<'de> for Seed<'_> {
    type Value = Value;

    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Seed<'_> {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("a NuGet assets file")
    }

    fn visit_bool<E: Error>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_unit<E: Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_str<E: Error>(self, value: &str) -> Result<Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E: Error>(self, value: String) -> Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_i64<E: Error>(self, value: i64) -> Result<Value, E> {
        Ok(Value::Number(Number::from(value)))
    }

    fn visit_u64<E: Error>(self, value: u64) -> Result<Value, E> {
        Ok(Value::Number(Number::from(value)))
    }

    fn visit_f64<E: Error>(self, value: f64) -> Result<Value, E> {
        Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| E::custom("Numbers must be finite"))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut access: A) -> Result<Value, A::Error> {
        let mut values = Vec::new();
        while let Some(value) = access.next_element_seed(self.child(Place::Element(&self, values.len())))? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Value, A::Error> {
        let sources = self.is_sources();
        let mut values = Map::new();
        while let Some(key) = access.next_key::<String>()? {
            let value = access.next_value_seed(self.child(Place::Field(&self, &key)))?;
            match values.get(&key) {
                None => {
                    values.insert(key, value);
                }
                Some(first) if sources && *first == value => self.read.borrow_mut().tolerated = true,
                // At SOURCES, only a different value is left.
                Some(_) => return Err(self.duplicate(&key, sources)),
            }
        }
        Ok(Value::Object(values))
    }
}
