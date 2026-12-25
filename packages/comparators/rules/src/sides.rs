//! Each revision's items as rules read them, built from the Engine's typed
//! extraction only as far as the rules can read them.
//!
//! A change's items (`item`, `befores`, `afters`) are converted when the
//! change is evaluated. The inputs that hold whole revisions, `before`,
//! `after` and `lookup`, are built with the values of only the fields the
//! rules read ([`Reads`]), the others `null`: a file that reads
//! `lookup.before.entities[id]` and `before.schema` gets those, not every
//! relationship three times over. They are built item by item, straight into
//! the values expressions see, so no revision is ever held as a whole in
//! another form.

use crate::rules::Reads;
use crate::value::{item_to_cel, to_cel};
use cel::Value as Cel;
use cel::common::types::{CelList, CelMap, CelMapKey, CelNull};
use cel::common::value::Val;
use projections_engine::{Collection, Extraction, ItemRef};
use std::collections::{BTreeMap, HashMap};

/// Both revisions' items, before then after.
pub type Sides<'a> = [Side<'a>; 2];

/// The names of the inputs that hold the revisions, and of `lookup`'s sides.
pub const NAMES: [&str; 2] = ["before", "after"];

/// One revision's items.
pub struct Side<'a> {
    extraction: &'a Extraction,
    /// Each collection's item positions by ID: entities, then relationships.
    positions: [HashMap<&'a str, usize>; 2],
}

fn at(collection: Collection) -> usize {
    usize::from(collection == Collection::Relationships)
}

impl<'a> Side<'a> {
    pub fn new(extraction: &'a Extraction) -> Self {
        let positions = Collection::ALL.map(|collection| {
            items(extraction, collection)
                .enumerate()
                .map(|(position, item)| (item.id, position))
                .collect()
        });
        Side { extraction, positions }
    }

    /// Whether it has an item of `collection` with `id`.
    pub fn has(&self, collection: Collection, id: &str) -> bool {
        self.positions[at(collection)].contains_key(id)
    }

    /// The item of `collection` with `id`, converted for rules.
    pub fn item(&self, collection: Collection, id: &str) -> Option<Cel> {
        let position = *self.positions[at(collection)].get(id)?;
        let item = match collection {
            Collection::Entities => self.extraction.entities()[position].view(),
            Collection::Relationships => self.extraction.relationships()[position].view(),
        };
        Some(item_to_cel(&item.to_json()))
    }

    /// `before` or `after`: the extraction, with the values of the fields
    /// `reads` reads.
    pub fn extraction(&self, reads: &Reads) -> Box<dyn Val> {
        // A value no expression reads needs no fields.
        if !reads.any() {
            return map([]);
        }
        let mut fields: Vec<(String, Box<dyn Val>)> = Collection::ALL
            .into_iter()
            .map(|collection| {
                let listed =
                    || -> Box<dyn Val> { Box::new(CelList::from(items(self.extraction, collection).map(item_val).collect::<Vec<_>>())) };
                (collection.name().to_owned(), read_or_null(reads.field(collection.name()), listed))
            })
            .collect();
        let written = self.extraction.fields_to_json();
        for (name, value) in written.as_object().into_iter().flatten() {
            fields.push((name.clone(), read_or_null(reads.field(name), || val(to_cel(value)))));
        }
        map(fields)
    }

    /// One side of `lookup`, with the values of the parts `reads` reads:
    /// entities and relationships by ID, and relationships by the entity they
    /// point to (`incoming`) and from (`outgoing`).
    fn lookup(&self, reads: &Reads) -> Box<dyn Val> {
        let mut fields: Vec<(String, Box<dyn Val>)> = Collection::ALL
            .into_iter()
            .map(|collection| {
                let by_id = || map(items(self.extraction, collection).map(|item| (item.id.to_owned(), item_val(item))));
                (collection.name().to_owned(), read_or_null(reads.field(collection.name()), by_id))
            })
            .collect();
        for (name, incoming) in [("incoming", true), ("outgoing", false)] {
            let by_endpoint = || {
                let mut by_endpoint: BTreeMap<&str, Vec<Box<dyn Val>>> = BTreeMap::new();
                for relationship in self.extraction.relationships() {
                    let endpoint = if incoming {
                        &relationship.shape.to
                    } else {
                        &relationship.shape.from
                    };
                    by_endpoint.entry(endpoint).or_default().push(item_val(relationship.view()));
                }
                map(by_endpoint.into_iter().map(|(id, listed)| {
                    let listed: Box<dyn Val> = Box::new(CelList::from(listed));
                    (id.to_owned(), listed)
                }))
            };
            fields.push((name.to_owned(), read_or_null(reads.field(name), by_endpoint)));
        }
        map(fields)
    }
}

/// `lookup`, with the parts `reads` reads of each side.
pub fn lookup(sides: &Sides, reads: &Reads) -> Box<dyn Val> {
    map(NAMES.into_iter().zip(sides).map(|(name, side)| {
        let read = reads.field(name);
        let built = read_or_null(read.clone(), || side.lookup(&read));
        (name.to_owned(), built)
    }))
}

/// A field's value when it is read, and `null` when it isn't. Every field
/// stays, so a map is as large as it would be whole: the cost meter charges
/// for a map by its size, and a file costs what it did when every value was
/// built.
fn read_or_null(reads: Reads, build: impl FnOnce() -> Box<dyn Val>) -> Box<dyn Val> {
    if reads.any() { build() } else { Box::new(CelNull) }
}

fn items(extraction: &Extraction, collection: Collection) -> Box<dyn Iterator<Item = ItemRef<'_>> + '_> {
    match collection {
        Collection::Entities => Box::new(extraction.entities().iter().map(|entity| entity.view())),
        Collection::Relationships => Box::new(extraction.relationships().iter().map(|relationship| relationship.view())),
    }
}

/// A value as expressions see it.
fn val(value: Cel) -> Box<dyn Val> {
    value.try_into().expect("JSON values convert")
}

/// An item as expressions see it.
fn item_val(item: ItemRef) -> Box<dyn Val> {
    val(item_to_cel(&item.to_json()))
}

fn map(fields: impl IntoIterator<Item = (String, Box<dyn Val>)>) -> Box<dyn Val> {
    let fields: HashMap<CelMapKey, Box<dyn Val>> = fields.into_iter().map(|(key, value)| (CelMapKey::from(key), value)).collect();
    Box::new(CelMap::from(fields))
}
