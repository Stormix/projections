//! Where a JSON or YAML document writes each of its mapping keys, so an
//! extractor can give an item's evidence the line it comes from (`location`),
//! and a structural rule's violation lands on that line of a pull request's
//! diff instead of the top of the file.
//!
//! Lines are best effort and never fail an extraction: keys a document can't
//! be read far enough to reach have none, and an item without one is cited by
//! file alone. They belong only in `evidence`,
//! which the default comparator ignores, so a key that moves within its file
//! doesn't change the item it locates.

use crate::yaml::build::{Document, Event};
use granit_parser::Marker;
use projections_engine::pointer;
use std::collections::HashMap;

/// Deepest nesting whose keys are indexed, as the YAML reader allows.
const MAX_DEPTH: usize = crate::yaml::build::MAX_DEPTH;

/// The 1-based line each mapping key of a document is written on, by the JSON
/// pointer of the value it names (`/dependencies/react`, `/paths/~1pets/get`).
/// Of keys that read as the same JSON key (YAML's `1` and `'1'`, or a key JSON
/// repeats), the last is kept, as the parsers keep its value. Keys an alias
/// replays have no line of their own, and neither do array items.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct KeyLines(HashMap<String, usize>);

impl KeyLines {
    /// The keys of a JSON document.
    pub fn json(source: &str) -> Self {
        let mut lines = HashMap::new();
        let mut scanner = JsonScanner::default();
        let source = crate::paths::without_bom(source);
        let mut characters = source.char_indices();
        while let Some((start, character)) = characters.next() {
            match character {
                '\n' => scanner.line += 1,
                '{' => scanner.open(Container::Object { key: None }),
                '[' => scanner.open(Container::Array { index: 0 }),
                '}' | ']' => {
                    if scanner.stack.pop().is_none() {
                        break;
                    }
                }
                ',' => scanner.next_item(),
                '"' => {
                    let mut end = start + 1;
                    let mut escaped = false;
                    for (at, next) in characters.by_ref() {
                        end = at + next.len_utf8();
                        match next {
                            _ if escaped => escaped = false,
                            '\\' => escaped = true,
                            '"' => break,
                            _ => {}
                        }
                    }
                    if let Some(key) = scanner.awaiting_key() {
                        let Ok(name) = serde_json::from_str::<String>(&source[start..end]) else {
                            break;
                        };
                        record(&mut lines, pointer(&key, &name), scanner.line);
                        scanner.set_key(name);
                    }
                }
                _ => {}
            }
        }
        Self(lines)
    }

    /// The keys of a YAML document (the first, of a stream with several).
    pub fn yaml(source: &str) -> Self {
        let mut lines = HashMap::new();
        if let Some(Ok(document)) = Document::stream(source).next() {
            YamlWalk {
                events: &document.events,
                lines: &mut lines,
            }
            .node(&mut 0, Some(String::new()), 0);
        }
        Self(lines)
    }

    /// The line of the key naming the value at `pointer`, if the document writes one.
    pub fn line(&self, pointer: &str) -> Option<usize> {
        self.0.get(pointer).copied()
    }

    /// The line of the nearest key on `pointer`: its own, else its closest enclosing key's. For a value the
    /// document doesn't write where the pointer says (one a `$ref` or a merge brings in), the line of what holds it.
    pub fn nearest(&self, mut pointer: &str) -> Option<usize> {
        loop {
            if let Some(line) = self.line(pointer) {
                return Some(line);
            }
            pointer = &pointer[..pointer.rfind('/')?];
        }
    }
}

/// Records the key naming the value at `pointer` on `line`. A key read as one already recorded replaces it, as its
/// value replaces the earlier one's, so the lines of what the earlier value held go too.
fn record(lines: &mut HashMap<String, usize>, pointer: String, line: usize) {
    if lines.insert(pointer.clone(), line).is_some() {
        let within = format!("{pointer}/");
        lines.retain(|key, _| !key.starts_with(&within));
    }
}

/// The JSON pointer of the value `keys` lead to from a document's top: `["dependencies", "a/b"]` is `/dependencies/a~1b`.
pub fn json_pointer(keys: &[&str]) -> String {
    keys.iter().fold(String::new(), |parent, key| pointer(&parent, key))
}

enum Container {
    /// An object, and the key of the value being read, once its key is.
    Object {
        key: Option<String>,
    },
    Array {
        index: usize,
    },
}

/// Where a JSON scan is: its line and the containers it's in, each with its pointer.
struct JsonScanner {
    line: usize,
    stack: Vec<(String, Container)>,
}

impl Default for JsonScanner {
    fn default() -> Self {
        Self { line: 1, stack: vec![] }
    }
}

impl JsonScanner {
    /// The pointer of the value about to be read.
    fn value_pointer(&self) -> String {
        match self.stack.last() {
            None => String::new(),
            Some((path, Container::Object { key })) => pointer(path, key.as_deref().unwrap_or_default()),
            Some((path, Container::Array { index })) => pointer(path, &index.to_string()),
        }
    }

    fn open(&mut self, container: Container) {
        let path = self.value_pointer();
        self.stack.push((path, container));
    }

    /// The pointer of the object whose next string is a key, if the scan is at one.
    fn awaiting_key(&self) -> Option<String> {
        match self.stack.last() {
            Some((path, Container::Object { key: None })) => Some(path.clone()),
            _ => None,
        }
    }

    fn set_key(&mut self, name: String) {
        if let Some((_, Container::Object { key })) = self.stack.last_mut() {
            *key = Some(name);
        }
    }

    /// A `,`: the next member's key, or the next item.
    fn next_item(&mut self) {
        match self.stack.last_mut() {
            Some((_, Container::Object { key })) => *key = None,
            Some((_, Container::Array { index })) => *index += 1,
            None => {}
        }
    }
}

/// A walk over a YAML document's events, recording each key's line under the pointer `path` its mapping has
/// (`None` inside a key that is itself a collection, which no pointer names).
struct YamlWalk<'a> {
    events: &'a [(Event, Marker)],
    lines: &'a mut HashMap<String, usize>,
}

impl YamlWalk<'_> {
    /// Walks the node at `position`, leaving `position` after it; `false` once the events end or nest too deep.
    fn node(&mut self, position: &mut usize, path: Option<String>, depth: usize) -> bool {
        let Some((event, _)) = self.events.get(*position) else {
            return false;
        };
        *position += 1;
        match event {
            Event::SequenceStart { .. } if depth < MAX_DEPTH => {
                let mut index = 0;
                while !matches!(self.events.get(*position), Some((Event::SequenceEnd, _)) | None) {
                    let item = path.as_deref().map(|path| pointer(path, &index.to_string()));
                    if !self.node(position, item, depth + 1) {
                        return false;
                    }
                    index += 1;
                }
                *position += 1;
                true
            }
            Event::MappingStart { .. } if depth < MAX_DEPTH => {
                while !matches!(self.events.get(*position), Some((Event::MappingEnd, _)) | None) {
                    let value = match &self.events[*position] {
                        (Event::Scalar { text, plain, tag, .. }, marker) => {
                            *position += 1;
                            let name = crate::yaml::key_text(text, *plain, tag.as_deref());
                            let value = path.as_deref().zip(name).map(|(path, name)| pointer(path, &name));
                            if let Some(value) = &value {
                                record(self.lines, value.clone(), marker.line());
                            }
                            value
                        }
                        _ => {
                            if !self.node(position, None, depth + 1) {
                                return false;
                            }
                            None
                        }
                    };
                    if !self.node(position, value, depth + 1) {
                        return false;
                    }
                }
                *position += 1;
                true
            }
            Event::Scalar { .. } | Event::Alias(_) => true,
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests;
