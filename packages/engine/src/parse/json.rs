use crate::{Diagnostic, Failure};
use serde::de::{DeserializeSeed, Error, MapAccess, SeqAccess, Visitor};
use serde_json::value::RawValue;
use serde_json::{Map, Number, Value};
use std::{cell::RefCell, fmt};

/// A root object's deferred fields: each name and its JSON text.
type Deferred<'de> = Vec<(String, &'de RawValue)>;

pub(super) const SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Why a number past [`SAFE_INTEGER`] is rejected, naming the reserved form
/// that writes it exactly. The Engine never interprets that form itself.
pub(super) const UNSAFE_INTEGER: &str = "Integer exceeds the JavaScript safe-integer range; write it exactly as {\"exactNumber\": \"<its text>\"} (see \"Reserved forms\" in the extractions contract)";

#[derive(Default)]
struct Context<'de> {
    diagnostic: Option<Diagnostic>,
    /// Where the JSON became unreadable: the innermost value whose reading
    /// failed, when no rule's diagnostic says more.
    unreadable: Option<String>,
    /// The root object's deferred fields, as their JSON text.
    deferred: Deferred<'de>,
}

/// Where a value sits. A path is built only for a diagnostic: a value's own
/// path string would be allocated and freed around every value read, beside
/// the values that stay, fragmenting a large document's memory.
#[derive(Clone, Copy)]
enum Place<'a, 'de> {
    /// The document's root, at this path of the document it came from.
    Root(&'a str),
    Field(&'a Seed<'a, 'de>, &'a str),
    Element(&'a Seed<'a, 'de>, usize),
}

#[derive(Clone, Copy)]
struct Seed<'a, 'de> {
    context: &'a RefCell<Context<'de>>,
    place: Place<'a, 'de>,
    depth: usize,
    /// The root object's fields to leave as JSON text; none below the root.
    defer: &'a [&'a str],
}

impl<'a, 'de> Seed<'a, 'de> {
    fn path(&self) -> String {
        match self.place {
            Place::Root(path) => path.to_owned(),
            Place::Field(parent, key) => crate::pointer(&parent.path(), key),
            Place::Element(parent, index) => crate::pointer(&parent.path(), &index.to_string()),
        }
    }

    fn error<E: Error>(&self, code: &str, message: &str) -> E {
        self.context.borrow_mut().diagnostic = Some(Diagnostic::new(code, &self.path(), message));
        E::custom(message)
    }

    /// Records this value as where reading failed, unless a value inside it
    /// already was.
    fn unreadable<E>(&self, error: E) -> E {
        let mut context = self.context.borrow_mut();
        if context.diagnostic.is_none() && context.unreadable.is_none() {
            context.unreadable = Some(self.path());
        }
        error
    }

    fn child(&'a self, place: Place<'a, 'de>) -> Seed<'a, 'de> {
        Seed {
            context: self.context,
            place,
            depth: self.depth + 1,
            defer: &[],
        }
    }

    /// Keeps a deferred field's value as its JSON text, which is checked here
    /// only for syntax; a syntax error in it is reported at the field.
    fn defer<A: MapAccess<'de>>(&self, key: String, access: &mut A) -> Result<(), A::Error> {
        let raw = match access.next_value::<&'de RawValue>() {
            Ok(raw) => raw,
            Err(error) => return Err(self.child(Place::Field(self, &key)).unreadable(error)),
        };
        self.context.borrow_mut().deferred.push((key, raw));
        Ok(())
    }
}

impl<'de> DeserializeSeed<'de> for Seed<'_, 'de> {
    type Value = Value;

    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        if self.depth > 64 {
            return Err(self.error("depth-limit", "JSON nesting exceeds the transport limit of 64"));
        }
        deserializer.deserialize_any(self).map_err(|error| self.unreadable(error))
    }
}

impl<'de> Visitor<'de> for Seed<'_, 'de> {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("valid JSON with unique keys and safe numbers")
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
        if value.unsigned_abs() > SAFE_INTEGER as u64 {
            return Err(self.error("unsafe-integer", UNSAFE_INTEGER));
        }
        Ok(Value::Number(Number::from(value)))
    }

    fn visit_u64<E: Error>(self, value: u64) -> Result<Value, E> {
        if value > SAFE_INTEGER as u64 {
            return Err(self.error("unsafe-integer", UNSAFE_INTEGER));
        }
        Ok(Value::Number(Number::from(value)))
    }

    fn visit_f64<E: Error>(self, value: f64) -> Result<Value, E> {
        if !value.is_finite() {
            return Err(self.error("nonfinite-number", "Numbers must be finite"));
        }
        if value.fract() == 0.0 && value.abs() > SAFE_INTEGER {
            return Err(self.error("unsafe-integer", UNSAFE_INTEGER));
        }
        Ok(Value::Number(Number::from_f64(if value == 0.0 { 0.0 } else { value }).unwrap()))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut access: A) -> Result<Value, A::Error> {
        let mut values = Vec::new();
        while let Some(value) = access.next_element_seed(self.child(Place::Element(&self, values.len())))? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Value, A::Error> {
        let mut values = Map::new();
        while let Some(key) = access.next_key::<String>()? {
            let deferring = self.defer.contains(&key.as_str());
            let deferred = deferring && self.context.borrow().deferred.iter().any(|(field, _)| *field == key);
            if values.contains_key(&key) || deferred {
                return Err(self
                    .child(Place::Field(&self, &key))
                    .error("duplicate-key", "Duplicate JSON object key"));
            }
            if deferring {
                self.defer(key, &mut access)?;
                continue;
            }
            let value = access.next_value_seed(self.child(Place::Field(&self, &key)))?;
            values.insert(key, value);
        }
        Ok(Value::Object(values))
    }
}

pub(crate) fn parse(input: &str) -> Result<Value, Failure> {
    parse_at(input, "", 0, &[]).map(|(value, _)| value)
}

/// Strict JSON of the document at `path`, `depth` levels below the root of
/// the document it came from, with the root object's `defer` fields kept as
/// JSON text.
fn parse_at<'de>(input: &'de str, path: &str, depth: usize, defer: &[&str]) -> Result<(Value, Deferred<'de>), Failure> {
    let context = RefCell::new(Context::default());
    let mut deserializer = serde_json::Deserializer::from_str(input);
    let value = Seed {
        context: &context,
        place: Place::Root(path),
        depth,
        defer,
    }
    .deserialize(&mut deserializer)
    .and_then(|value| deserializer.end().map(|()| value));
    let mut context = context.into_inner();
    match value {
        Ok(value) => Ok((value, context.deferred)),
        Err(error) => Err(vec![context.diagnostic.take().unwrap_or_else(|| {
            Diagnostic::new("invalid-json", context.unreadable.as_deref().unwrap_or(path), &error.to_string())
        })]),
    }
}

/// Strict JSON whose root object's large fields are parsed one at a time: the
/// rest of the document is parsed and checked as [`crate::parse_json`] does,
/// and each deferred field is kept as its JSON text, checked only for syntax,
/// until [`DeferredJson::take`] parses it with the same rules and paths. A
/// comparator's request holds two extractions; reading them this way keeps
/// only one extraction's JSON tree in memory at a time.
pub struct DeferredJson<'de> {
    /// The document without its deferred fields.
    pub value: Value,
    deferred: Deferred<'de>,
}

impl<'de> DeferredJson<'de> {
    /// Parses `raw`, deferring the root object's `fields`. A document that
    /// isn't an object has none.
    pub fn parse(raw: &'de str, fields: &[&str]) -> Result<Self, Failure> {
        let (value, deferred) = parse_at(raw, "", 0, fields)?;
        Ok(Self { value, deferred })
    }

    /// The root object's field names, deferred ones included.
    pub fn keys(&self) -> impl Iterator<Item = &str> {
        let parsed = self.value.as_object().into_iter().flat_map(Map::keys);
        parsed.chain(self.deferred.iter().map(|(key, _)| key)).map(String::as_str)
    }

    /// A deferred field's value, parsed strictly where it sits in the
    /// document, and released from this one; `null` when it is absent, as
    /// [`Value::take`] reads one.
    pub fn take(&mut self, field: &str) -> Result<Value, Failure> {
        let Some(index) = self.deferred.iter().position(|(key, _)| key == field) else {
            return Ok(Value::Null);
        };
        let (key, raw) = self.deferred.swap_remove(index);
        parse_at(raw.get(), &crate::pointer("", &key), 1, &[]).map(|(value, _)| value)
    }
}

#[cfg(test)]
mod tests {
    //! serde_json never calls these visitor methods for text input, but other
    //! deserializers may; they must keep the strict rules.
    use super::*;
    use serde::de::{Expected, value::Error as ValueError};

    fn seed<'a>(context: &'a RefCell<Context<'static>>) -> Seed<'a, 'static> {
        Seed {
            context,
            place: Place::Root("/x"),
            depth: 0,
            defer: &[],
        }
    }

    #[test]
    fn owned_strings_are_strings() {
        let context = RefCell::default();
        let value: Result<Value, ValueError> = seed(&context).visit_string("text".to_owned());
        assert_eq!(value.unwrap(), Value::String("text".to_owned()));
    }

    #[test]
    fn nonfinite_floats_are_rejected_with_a_diagnostic() {
        for number in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let context = RefCell::default();
            let value: Result<Value, ValueError> = seed(&context).visit_f64(number);
            assert!(value.is_err());
            let diagnostic = context.into_inner().diagnostic.unwrap();
            assert_eq!(diagnostic.code, "nonfinite-number");
            assert_eq!(diagnostic.path, "/x");
        }
    }

    #[test]
    fn the_expectation_describes_strict_json() {
        let context = RefCell::default();
        let seed = seed(&context);
        assert_eq!(
            format!("{}", &seed as &dyn Expected),
            "valid JSON with unique keys and safe numbers"
        );
    }
}
