//! Collects each document's events, then builds its nodes, replaying an
//! anchored node's events for each alias as serde_yaml did.

use super::scalar::{self, Scalar};
use crate::numbers::INTEGER;
use anyhow::{Result, anyhow, bail};
use granit_parser::{Marker, Parser, ScalarStyle, StrInput, Tag};
use serde_json::{Map, Number, Value};
use std::collections::{HashMap, HashSet};

/// Deepest nesting of sequences and mappings, aliases included.
pub(crate) const MAX_DEPTH: usize = 128;
/// Alias jumps allowed per event of a document.
const JUMPS_PER_EVENT: usize = 100;

/// A parser event that makes up a node, as the reader keeps it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Event {
    /// A scalar's text (`~` for an omitted value, such as `key:`), whether it is plain, its anchor ID (0 for none)
    /// and its resolved tag.
    Scalar {
        text: String,
        plain: bool,
        anchor: usize,
        tag: Option<String>,
    },
    SequenceStart {
        anchor: usize,
        tag: Option<String>,
    },
    SequenceEnd,
    MappingStart {
        anchor: usize,
        tag: Option<String>,
    },
    MappingEnd,
    /// An alias of the node with this anchor ID.
    Alias(usize),
}

/// A tag as written in full, its handle resolved (`tag:yaml.org,2002:int` for `!!int`, `!name` for a local tag).
fn full_tag(tag: Option<&Tag>) -> Option<String> {
    tag.map(|tag| format!("{}{}", tag.handle(), tag.suffix()))
}

#[derive(Default)]
pub(crate) struct Document {
    pub(crate) events: Vec<(Event, Marker)>,
    /// Anchor ID to the index of its node's first event.
    anchors: HashMap<usize, usize>,
}

/// The documents of a stream, each ending at its end marker. An empty stream
/// has one empty document.
pub(crate) struct Stream<'a> {
    parser: Option<Parser<'a, StrInput<'a>>>,
    yielded: bool,
}

impl Iterator for Stream<'_> {
    type Item = Result<Document>;

    fn next(&mut self) -> Option<Self::Item> {
        let parser = self.parser.as_mut()?;
        let mut document = Document::default();
        loop {
            let (event, span) = match parser.next_event() {
                Some(Ok(next)) => next,
                Some(Err(error)) => {
                    self.parser = None;
                    return Some(Err(anyhow!("{} at {}", error.info(), at(error.marker()))));
                }
                None => {
                    self.parser = None;
                    return (!std::mem::replace(&mut self.yielded, true)).then_some(Ok(document));
                }
            };
            let marker = span.start;
            let event = match event {
                granit_parser::Event::StreamEnd { .. } => {
                    self.parser = None;
                    return (!std::mem::replace(&mut self.yielded, true)).then_some(Ok(document));
                }
                granit_parser::Event::DocumentEnd { .. } => {
                    self.yielded = true;
                    return Some(Ok(document));
                }
                granit_parser::Event::Scalar {
                    value,
                    style,
                    anchor_id,
                    tag,
                    ..
                } => Event::Scalar {
                    text: value.into_owned(),
                    plain: matches!(style, ScalarStyle::Plain { .. }),
                    anchor: anchor_id,
                    tag: full_tag(tag.as_deref()),
                },
                granit_parser::Event::SequenceStart { anchor_id, tag, .. } => Event::SequenceStart {
                    anchor: anchor_id,
                    tag: full_tag(tag.as_deref()),
                },
                granit_parser::Event::MappingStart { anchor_id, tag, .. } => Event::MappingStart {
                    anchor: anchor_id,
                    tag: full_tag(tag.as_deref()),
                },
                granit_parser::Event::SequenceEnd { .. } => Event::SequenceEnd,
                granit_parser::Event::MappingEnd { .. } => Event::MappingEnd,
                granit_parser::Event::Alias { anchor_id, .. } => Event::Alias(anchor_id),
                // Stream and document starts, and comments, anchors and unresolved aliases, which it isn't asked for.
                _ => continue,
            };
            if let Event::Scalar { anchor, .. } | Event::SequenceStart { anchor, .. } | Event::MappingStart { anchor, .. } = &event
                && *anchor != 0
            {
                document.anchors.insert(*anchor, document.events.len());
            }
            document.events.push((event, marker));
        }
    }
}

impl Document {
    pub(crate) fn stream(source: &str) -> Stream<'_> {
        // libyaml skipped a leading byte order mark.
        let source = source.strip_prefix('\u{feff}').unwrap_or(source);
        let options = granit_parser::options! { emit_comments: false };
        Stream {
            parser: Some(Parser::new_from_str_with_options(source, options)),
            yielded: false,
        }
    }

    /// The document's root node; an empty document is null.
    pub(super) fn root(&self) -> Result<Node> {
        self.root_within(usize::MAX, usize::MAX)
    }

    /// [`Document::root`], failing once it has built more than `nodes` nodes, or scalars holding more than `bytes` bytes
    /// of text, the copies aliases make included.
    pub(super) fn root_within(&self, nodes: usize, bytes: usize) -> Result<Node> {
        if self.events.is_empty() {
            return Ok(Node::Scalar(Scalar::Null));
        }
        let mut builder = Builder {
            document: self,
            jumps: 0,
            depth: 0,
            nodes: 0,
            budget: nodes,
            bytes: 0,
            byte_budget: bytes,
        };
        builder.node(&mut 0)
    }
}

fn at(marker: &Marker) -> String {
    format!("line {} column {}", marker.line(), marker.col() + 1)
}

/// A YAML node before conversion to JSON, whose keys may be any node.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Node {
    Scalar(Scalar),
    Sequence(Vec<Node>),
    Mapping(Vec<(Node, Node)>),
}

/// A node as a mapping key: equal when serde_yaml's values were equal (so `1`
/// and `0x1` are the same key, `1` and `"1"` or `1.0` are not).
#[derive(Hash, PartialEq, Eq)]
enum Key {
    Null,
    Bool(bool),
    Int(i128),
    Float(u64),
    String(String),
    Sequence(Vec<Key>),
    Mapping(Vec<(Key, Key)>),
}

impl Node {
    fn key(&self) -> Key {
        match self {
            Node::Scalar(Scalar::Null) => Key::Null,
            Node::Scalar(Scalar::Bool(boolean)) => Key::Bool(*boolean),
            Node::Scalar(Scalar::Int(int)) => Key::Int(*int),
            // Nodes are finite; 0.0 and -0.0 are equal.
            Node::Scalar(Scalar::Float(float)) => Key::Float(if *float == 0.0 { 0 } else { float.to_bits() }),
            Node::Scalar(Scalar::String(text)) => Key::String(text.clone()),
            Node::Sequence(items) => Key::Sequence(items.iter().map(Node::key).collect()),
            Node::Mapping(entries) => Key::Mapping(entries.iter().map(|(k, v)| (k.key(), v.key())).collect()),
        }
    }

    pub(super) fn into_json(self) -> Result<Value> {
        Ok(match self {
            Node::Scalar(Scalar::Null) => Value::Null,
            Node::Scalar(Scalar::Bool(boolean)) => Value::Bool(boolean),
            Node::Scalar(Scalar::Int(int)) => int_json(int),
            Node::Scalar(Scalar::Float(float)) => Number::from_f64(float).map_or(Value::Null, Value::Number),
            // As `numbers::parse` gives it: a string that starts with the mark gains a second one, which
            // `numbers::string` and the extraction's writer remove, so it never reads as a marked number.
            Node::Scalar(Scalar::String(text)) if text.starts_with(INTEGER) => Value::String(format!("{INTEGER}{text}")),
            Node::Scalar(Scalar::String(text)) => Value::String(text),
            Node::Sequence(items) => Value::Array(items.into_iter().map(Node::into_json).collect::<Result<_>>()?),
            Node::Mapping(entries) => {
                let mut map = Map::new();
                for (key, value) in entries {
                    map.insert(key.into_key()?, value.into_json()?);
                }
                Value::Object(map)
            }
        })
    }

    /// The JSON key for a scalar key, written as JSON writes the number or boolean.
    pub(super) fn into_key(self) -> Result<String> {
        match self {
            Node::Scalar(Scalar::String(text)) => Ok(text),
            Node::Scalar(Scalar::Bool(boolean)) => Ok(boolean.to_string()),
            Node::Scalar(Scalar::Int(int)) => Ok(int_json(int).to_string()),
            Node::Scalar(Scalar::Float(float)) => Number::from_f64(float)
                .map(|n| n.to_string())
                .ok_or_else(|| anyhow!("float key must be finite")),
            _ => bail!("key must be a string"),
        }
    }
}

fn int_json(int: i128) -> Value {
    match u64::try_from(int) {
        Ok(unsigned) => Value::from(unsigned),
        Err(_) => Value::from(int as i64),
    }
}

fn describe(key: &Node) -> String {
    match key {
        Node::Scalar(Scalar::String(text)) => format!("{text:?}"),
        Node::Scalar(Scalar::Null) => "null".to_owned(),
        Node::Scalar(Scalar::Bool(boolean)) => boolean.to_string(),
        Node::Scalar(Scalar::Int(int)) => int.to_string(),
        Node::Scalar(Scalar::Float(float)) => float.to_string(),
        Node::Sequence(_) => "(a sequence)".to_owned(),
        Node::Mapping(_) => "(a mapping)".to_owned(),
    }
}

struct Builder<'a> {
    document: &'a Document,
    jumps: usize,
    depth: usize,
    /// Nodes built so far, and how many may be.
    nodes: usize,
    budget: usize,
    /// Bytes of scalar text built so far, and how many may be.
    bytes: usize,
    byte_budget: usize,
}

impl<'a> Builder<'a> {
    fn event(&self, position: usize) -> Result<&'a (Event, Marker)> {
        self.document
            .events
            .get(position)
            .ok_or_else(|| anyhow!("unexpected end of YAML document"))
    }

    fn node(&mut self, position: &mut usize) -> Result<Node> {
        let (event, marker) = self.event(*position)?;
        *position += 1;
        if !matches!(event, Event::Alias(_)) {
            self.nodes += 1;
            if self.nodes > self.budget {
                bail!("node limit exceeded: the document has more than {} values", self.budget);
            }
        }
        match event {
            Event::Alias(anchor) => {
                self.jumps += 1;
                if self.jumps > self.document.events.len() * JUMPS_PER_EVENT {
                    bail!("repetition limit exceeded: aliases expand too far");
                }
                let mut target = *self
                    .document
                    .anchors
                    .get(anchor)
                    .ok_or_else(|| anyhow!("unknown anchor at {}", at(marker)))?;
                self.node(&mut target)
            }
            Event::Scalar { text, plain, tag, .. } => {
                // Counted before the text is copied, so an alias of a long scalar fails rather than copy it.
                self.bytes = self.bytes.saturating_add(text.len());
                if self.bytes > self.byte_budget {
                    bail!(
                        "size limit exceeded: the document's values hold more than {} bytes",
                        self.byte_budget
                    );
                }
                let tag = global(tag.as_deref(), marker)?;
                let scalar = scalar::resolve(text.clone(), *plain, tag.as_deref()).map_err(|error| anyhow!("{error} at {}", at(marker)))?;
                if let Scalar::Float(float) = scalar
                    && !float.is_finite()
                {
                    bail!("YAML values must be finite at {}", at(marker));
                }
                Ok(Node::Scalar(scalar))
            }
            Event::SequenceStart { tag, .. } => {
                global(tag.as_deref(), marker)?;
                self.enter(marker)?;
                let mut items = Vec::new();
                while !matches!(self.event(*position)?.0, Event::SequenceEnd) {
                    items.push(self.node(position)?);
                }
                *position += 1;
                self.depth -= 1;
                Ok(Node::Sequence(items))
            }
            Event::MappingStart { tag, .. } => {
                global(tag.as_deref(), marker)?;
                self.enter(marker)?;
                let mut entries = Vec::new();
                let mut keys = HashSet::new();
                while !matches!(self.event(*position)?.0, Event::MappingEnd) {
                    let key_marker = self.event(*position)?.1;
                    let key = self.node(position)?;
                    if !keys.insert(key.key()) {
                        bail!("Duplicate YAML key {} at {}", describe(&key), at(&key_marker));
                    }
                    let value = self.node(position)?;
                    entries.push((key, value));
                }
                *position += 1;
                self.depth -= 1;
                Ok(Node::Mapping(entries))
            }
            _ => bail!("unexpected YAML event at {}", at(marker)),
        }
    }

    fn enter(&mut self, marker: &Marker) -> Result<()> {
        if self.depth == MAX_DEPTH {
            bail!("recursion limit exceeded at {}", at(marker));
        }
        self.depth += 1;
        Ok(())
    }
}

/// A node's resolved global tag; local tags (`!name`) have no meaning here.
fn global(tag: Option<&str>, marker: &Marker) -> Result<Option<String>> {
    let Some(tag) = tag else { return Ok(None) };
    if tag.starts_with('!') {
        bail!("Local YAML tag {tag} isn't supported at {}", at(marker));
    }
    Ok(Some(tag.to_owned()))
}
