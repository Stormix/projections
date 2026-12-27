use super::{Collection, Fields, Number};
use crate::presence::{Presence, Side};
use crate::utf16_cmp;
use crate::volatility::{Declaration, Presentation};

/// How sure an extractor is of an item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Confidence {
    Authoritative,
    Derived,
    Inferred,
}

impl Confidence {
    pub const ALL: [Confidence; 3] = [Confidence::Authoritative, Confidence::Derived, Confidence::Inferred];

    pub fn name(self) -> &'static str {
        match self {
            Confidence::Authoritative => "authoritative",
            Confidence::Derived => "derived",
            Confidence::Inferred => "inferred",
        }
    }
}

/// What a label, or a run of one, is: code (an identifier, a path, a route)
/// or text (words people wrote). Presentation only: never part of an item's
/// content, so a change of format alone is no change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LabelFormat {
    Code,
    Text,
}

impl LabelFormat {
    pub const ALL: [LabelFormat; 2] = [LabelFormat::Code, LabelFormat::Text];

    pub fn name(self) -> &'static str {
        match self {
            LabelFormat::Code => "code",
            LabelFormat::Text => "text",
        }
    }
}

/// One run of a label in one format; an item's runs join to its label.
#[derive(Debug, Clone, PartialEq)]
pub struct LabelPart {
    pub text: String,
    pub format: LabelFormat,
}

/// A position in a source file: positive integers, kept in the form written.
#[derive(Debug, Clone, PartialEq)]
pub struct Location {
    pub line: Number,
    pub column: Option<Number>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Evidence {
    pub kind: String,
    pub source: String,
    pub location: Option<Location>,
}

/// An entity or a relationship. `S` holds what sets them apart.
/// `previousIds` and `evidence` keep whether they were written, even empty;
/// `data` is always an object.
#[derive(Debug, Clone, PartialEq)]
pub struct Item<S> {
    pub id: String,
    pub kind: String,
    pub shape: S,
    pub data: Fields,
    /// What the whole label is, when declared.
    pub label_format: Option<LabelFormat>,
    /// The label as runs, when declared; they join to the label.
    pub label_parts: Option<Vec<LabelPart>>,
    /// Distinct nonblank IDs, in UTF-16 order once normalized.
    pub previous_ids: Option<Vec<String>>,
    pub evidence: Option<Vec<Evidence>>,
    pub confidence: Option<Confidence>,
}

/// An entity's own part: its label, which it always has.
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub label: String,
}

/// A relationship's own part: an optional label and its endpoints, the IDs
/// of entities of the same extraction.
#[derive(Debug, Clone, PartialEq)]
pub struct Link {
    pub label: Option<String>,
    pub from: String,
    pub to: String,
}

pub type Entity = Item<Node>;
pub type Relationship = Item<Link>;

/// One item of either collection, as code that treats both alike reads it.
#[derive(Debug, Clone, Copy)]
pub struct ItemRef<'a> {
    pub collection: Collection,
    pub id: &'a str,
    pub kind: &'a str,
    pub label: Option<&'a str>,
    pub endpoints: Option<[&'a str; 2]>,
    pub data: &'a Fields,
    pub label_format: Option<LabelFormat>,
    pub label_parts: Option<&'a [LabelPart]>,
    pub previous_ids: Option<&'a [String]>,
    /// The previous IDs among `previous_ids` that the projection's
    /// `correspondence` claims for it, which comparators match before the
    /// rest; `None` when the extraction records none for it. Only
    /// [`Extraction::items`] fills it in: it isn't part of the item.
    pub configured_ids: Option<&'a [String]>,
    pub evidence: Option<&'a [Evidence]>,
    pub confidence: Option<Confidence>,
}

impl<S> Item<S> {
    fn as_ref<'a>(&'a self, collection: Collection, label: Option<&'a str>, endpoints: Option<[&'a str; 2]>) -> ItemRef<'a> {
        ItemRef {
            collection,
            id: &self.id,
            kind: &self.kind,
            label,
            endpoints,
            data: &self.data,
            label_format: self.label_format,
            label_parts: self.label_parts.as_deref(),
            previous_ids: self.previous_ids.as_deref(),
            configured_ids: None,
            evidence: self.evidence.as_deref(),
            confidence: self.confidence,
        }
    }
}

impl Entity {
    pub fn view(&self) -> ItemRef<'_> {
        self.as_ref(Collection::Entities, Some(&self.shape.label), None)
    }
}

impl Relationship {
    pub fn view(&self) -> ItemRef<'_> {
        self.as_ref(
            Collection::Relationships,
            self.shape.label.as_deref(),
            Some([&self.shape.from, &self.shape.to]),
        )
    }
}

/// A validated, normalized extraction. Its facts hold by construction:
/// IDs are unique across both collections and sorted by UTF-16 code units,
/// every relationship's endpoints are entities of this extraction, identity
/// claims are unambiguous, and the domain schema's and vocabularies' rules
/// hold. Only the Engine's parser builds one.
#[derive(Debug, Clone)]
pub struct Extraction {
    /// Always 0, in the form written.
    pub(crate) protocol_version: Number,
    pub(crate) schema: &'static str,
    pub(crate) vocabularies: Vec<&'static str>,
    pub(crate) missing_inputs: Vec<String>,
    /// Whether its subject exists, as written; `None` when it isn't reported.
    pub(crate) presence: Option<Presence>,
    pub(crate) volatile: Vec<Declaration>,
    /// Its own presentation fields (decision 0074), normalized and sorted.
    pub(crate) presentation: Vec<Presentation>,
    pub(crate) entities: Vec<Entity>,
    pub(crate) relationships: Vec<Relationship>,
    pub(crate) metadata: Option<Fields>,
    /// The identity claims the projection's `correspondence` makes, by item
    /// ID: each a subset of that item's `previousIds`. Keys and claims in
    /// canonical order.
    pub(crate) correspondence: Vec<(String, Vec<String>)>,
}

impl Extraction {
    pub fn schema(&self) -> &'static str {
        self.schema
    }

    /// The vocabularies it declares.
    pub fn vocabularies(&self) -> &[&'static str] {
        &self.vocabularies
    }

    /// Its `presence`, as written; `None` when it doesn't report it.
    pub fn presence(&self) -> Option<Presence> {
        self.presence
    }

    /// The declared inputs it lacks, in canonical order.
    pub fn missing_inputs(&self) -> &[String] {
        &self.missing_inputs
    }

    /// Its subject's presence, reported or inferred ([`crate::presence::side`]).
    pub fn subject(&self) -> Side {
        let items = !self.entities.is_empty() || !self.relationships.is_empty();
        crate::presence::side(self.presence, !self.missing_inputs.is_empty(), items)
    }

    /// The volatile declarations, normalized and sorted.
    pub fn volatile(&self) -> &[Declaration] {
        &self.volatile
    }

    /// The presentation declarations, normalized and sorted.
    pub fn presentation(&self) -> &[Presentation] {
        &self.presentation
    }

    pub fn entities(&self) -> &[Entity] {
        &self.entities
    }

    pub fn relationships(&self) -> &[Relationship] {
        &self.relationships
    }

    /// Every item of one collection, in order, each with the claims the
    /// projection's `correspondence` makes for it.
    pub fn items(&self, collection: Collection) -> Vec<ItemRef<'_>> {
        let mut items: Vec<ItemRef<'_>> = match collection {
            Collection::Entities => self.entities.iter().map(Entity::view).collect(),
            Collection::Relationships => self.relationships.iter().map(Relationship::view).collect(),
        };
        if !self.correspondence.is_empty() {
            for item in &mut items {
                item.configured_ids = self.configured_ids(item.id);
            }
        }
        items
    }

    /// The previous IDs the projection's `correspondence` claims for the item
    /// `id`, a subset of its `previousIds`; `None` when it claims none.
    pub fn configured_ids(&self, id: &str) -> Option<&[String]> {
        self.correspondence
            .binary_search_by(|(key, _)| utf16_cmp(key, id))
            .ok()
            .map(|index| self.correspondence[index].1.as_slice())
    }
}
