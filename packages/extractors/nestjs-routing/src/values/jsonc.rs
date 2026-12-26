//! tsconfig files' JSON, which allows comments and trailing commas.

use serde::de::{DeserializeSeed, Deserializer, IgnoredAny, MapAccess, Visitor};
use std::fmt;

/// `text`, a tsconfig's JSON with comments and trailing commas, as plain JSON.
pub(super) fn plain(text: &str) -> String {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut plain: Vec<char> = Vec::with_capacity(text.len());
    let mut characters = text.chars().peekable();
    let mut string = false;
    while let Some(character) = characters.next() {
        if string {
            plain.push(character);
            match character {
                '\\' => plain.extend(characters.next()),
                '"' => string = false,
                _ => {}
            }
            continue;
        }
        match (character, characters.peek()) {
            ('/', Some('/')) => while characters.next_if(|next| *next != '\n').is_some() {},
            ('/', Some('*')) => {
                characters.next();
                let mut previous = ' ';
                for next in characters.by_ref() {
                    if previous == '*' && next == '/' {
                        break;
                    }
                    previous = next;
                }
            }
            _ => {
                string = character == '"';
                plain.push(character);
            }
        }
    }
    // A comma before a closing bracket, past any whitespace, is a trailing comma.
    let mut json = String::with_capacity(plain.len());
    let mut string = false;
    let mut escaped = false;
    for (index, character) in plain.iter().enumerate() {
        if string {
            string = escaped || *character != '"';
            escaped = !escaped && *character == '\\';
        } else if *character == '"' {
            string = true;
        } else if *character == ',' {
            let next = plain[index + 1..].iter().find(|next| !next.is_whitespace());
            if matches!(next, Some('}' | ']')) {
                continue;
            }
        }
        json.push(*character);
    }
    json
}

/// The patterns of the tsconfig `json`'s `compilerOptions.paths` in the order written, which TypeScript breaks ties
/// between equally specific patterns by: empty when it has none or they can't be read.
pub(super) fn path_order(json: &str) -> Vec<String> {
    let mut deserializer = serde_json::Deserializer::from_str(json);
    Keys(&["compilerOptions", "paths"])
        .deserialize(&mut deserializer)
        .unwrap_or_default()
}

/// Reads the keys, in order, of the object the keys it holds lead to from the object read, and skips everything else.
struct Keys<'k>(&'k [&'k str]);

impl<'de> DeserializeSeed<'de> for Keys<'_> {
    type Value = Vec<String>;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Vec<String>, D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for Keys<'_> {
    type Value = Vec<String>;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Vec<String>, A::Error> {
        let mut keys = Vec::new();
        while let Some(key) = map.next_key::<String>()? {
            match self.0.split_first() {
                Some((first, rest)) if key == *first => keys = map.next_value_seed(Keys(rest))?,
                Some(_) => {
                    map.next_value::<IgnoredAny>()?;
                }
                None => {
                    map.next_value::<IgnoredAny>()?;
                    keys.push(key);
                }
            }
        }
        Ok(keys)
    }
}
