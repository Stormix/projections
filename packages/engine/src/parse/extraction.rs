//! An extraction, read: validated and normalized into an [`Extraction`].

use super::datum::{fields as data_fields, number};
use super::fields::{array, fields, length, object, optional, text};
use super::items::{entity, previous_ids, relationship};
use super::presentation::{self, unmarked_volatile_with};
use super::volatile::declarations;
use crate::canonical::{canonical_order, word};
use crate::data_rules::{DATA_RULES, VOCABULARIES};
use crate::mib;
use crate::model::{Collection, Entity, Evidence, Extraction, Number, Relationship};
use crate::presence;
use crate::validate::{MAX_ENTITIES, MAX_EXTRACTION_BYTES, MAX_RELATIONSHIPS, SCHEMAS, check_identities, sort_items, validate_domain};
use crate::volatility::check_bases;
use crate::{Failure, Path, fail, fail_at, pointer};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

/// At most this many missing inputs are recorded on an extraction.
pub const MAX_MISSING_INPUTS: usize = 256;

/// Reads an extraction: validates it and returns it normalized, with
/// defaults filled in and vocabularies, missing inputs, declarations and
/// items in canonical order. `path` prefixes diagnostics.
pub(crate) fn read(value: &Value, path: &str) -> Result<Extraction, Failure> {
    fields(
        value,
        &[
            "protocolVersion",
            "schema",
            "vocabularies",
            "entities",
            "relationships",
            "volatile",
            "presentation",
            "missingInputs",
            "presence",
            "metadata",
            "correspondence",
        ],
        path,
    )?;
    let protocol_version = version(&value["protocolVersion"], &pointer(path, "protocolVersion"))?;
    let schema_path = pointer(path, "schema");
    let schema = text(&value["schema"], &schema_path, true)?;
    let Some(schema) = SCHEMAS.iter().copied().find(|known| *known == schema) else {
        return Err(fail("unsupported-schema", &schema_path, "Unsupported domain schema"));
    };
    let vocabularies = optional(value, "vocabularies", path, |value, path| vocabularies(value, schema, path))?.unwrap_or_default();
    nested(value, &Path::Built(path), 0)?;
    if length(value) > MAX_EXTRACTION_BYTES {
        return Err(fail(
            "extraction-size-limit",
            path,
            &format!("Extraction exceeds {}", mib(MAX_EXTRACTION_BYTES)),
        ));
    }
    let volatile = optional(value, "volatile", path, declarations)?.unwrap_or_default();
    unmarked_volatile_with(DATA_RULES, schema, &vocabularies, &volatile, &pointer(path, "volatile"))?;
    let presentation = optional(value, "presentation", path, |value, path| {
        presentation::declarations(value, path, schema, &volatile)
    })?
    .unwrap_or_default();
    let mut extraction = Extraction {
        protocol_version,
        schema,
        vocabularies,
        missing_inputs: optional(value, "missingInputs", path, missing_inputs)?.unwrap_or_default(),
        presence: optional(value, "presence", path, presence::read)?,
        volatile,
        presentation,
        entities: Vec::new(),
        relationships: Vec::new(),
        metadata: None,
        correspondence: Vec::new(),
    };
    let mut ids = BTreeMap::new();
    extraction.entities = collection(value, path, "entities", MAX_ENTITIES, &mut ids, entity)?;
    extraction.relationships = collection(value, path, "relationships", MAX_RELATIONSHIPS, &mut ids, relationship)?;
    let items = !extraction.entities.is_empty() || !extraction.relationships.is_empty();
    presence::check(extraction.presence, !extraction.missing_inputs.is_empty(), items, path)?;
    check_identities(&extraction, path)?;
    extraction.correspondence = optional(value, "correspondence", path, |value, path| {
        correspondence(value, path, &extraction)
    })?
    .unwrap_or_default();
    extraction.metadata = optional(value, "metadata", path, |metadata, path| data_fields(object(metadata, path)?, path))?;
    validate_domain(&extraction, path)?;
    check_bases(&extraction, path)?;
    sort_items(&mut extraction);
    if length(&extraction) > MAX_EXTRACTION_BYTES {
        return Err(fail(
            "extraction-size-limit",
            path,
            &format!("Normalized extraction exceeds {}", mib(MAX_EXTRACTION_BYTES)),
        ));
    }
    Ok(extraction)
}

/// The identity claims the projection's `correspondence` makes, by item ID: each key one of the extraction's items, and
/// each claim one of that item's `previousIds`, so every reader of `previousIds` sees it too. Keys and claims in canonical
/// order.
fn correspondence(value: &Value, path: &str, extraction: &Extraction) -> Result<Vec<(String, Vec<String>)>, Failure> {
    let claimed: HashMap<&str, &[String]> = Collection::ALL
        .into_iter()
        .flat_map(|collection| extraction.items(collection))
        .map(|item| (item.id, item.previous_ids.unwrap_or_default()))
        .collect();
    let mut result = Vec::new();
    for (id, claims) in object(value, path)? {
        let path = pointer(path, id);
        let Some(previous) = claimed.get(id.as_str()) else {
            return Err(fail(
                "invalid-correspondence",
                &path,
                "Correspondence must name an item of the extraction",
            ));
        };
        let mut claims = previous_ids(claims, &path)?;
        if claims.is_empty() {
            return Err(fail(
                "invalid-correspondence",
                &path,
                "Correspondence must claim at least one previous ID",
            ));
        }
        // Indexed once, so a long `previousIds` and a long list of claims stay linear.
        let previous: HashSet<&str> = previous.iter().map(String::as_str).collect();
        if let Some(index) = claims.iter().position(|claim| !previous.contains(claim.as_str())) {
            return Err(fail(
                "invalid-correspondence",
                &pointer(&path, &index.to_string()),
                "A correspondence claim must be one of the item's previousIds",
            ));
        }
        canonical_order(&mut claims, |claim| vec![word(claim)]);
        result.push((id.clone(), claims));
    }
    canonical_order(&mut result, |(id, _)| vec![word(id)]);
    Ok(result)
}

/// The protocol version: 0, in either form.
fn version(value: &Value, path: &str) -> Result<Number, Failure> {
    match value {
        Value::Number(version) if version.as_f64() == Some(0.0) => number(version, path),
        _ => Err(fail("unsupported-version", path, "Expected protocolVersion 0")),
    }
}

/// An extraction's entities or relationships (`name`), each read by `read`. IDs must be unique across both
/// collections: `ids` holds each one read, keyed by the ID as the request holds it, with where its item is, so a
/// failure can name the item that first had it. Ordered rather than hashed, so no set of IDs makes it slow.
fn collection<'v, T>(
    value: &'v Value,
    path: &str,
    name: &'static str,
    maximum: usize,
    ids: &mut BTreeMap<&'v str, (&'static str, usize)>,
    read: fn(&Value, &str) -> Result<T, Failure>,
) -> Result<Vec<T>, Failure>
where
    T: Identified,
{
    let collection_path = pointer(path, name);
    let items = array(&value[name], &collection_path)?;
    if items.len() > maximum {
        return Err(fail(
            "entity-limit",
            &collection_path,
            &format!("Collection has {} items, more than the {maximum} allowed", items.len()),
        ));
    }
    let mut result = Vec::with_capacity(items.len());
    for (index, raw) in items.iter().enumerate() {
        let item_path = pointer(&collection_path, &index.to_string());
        let item = read(raw, &item_path)?;
        // The ID as the request holds it: `read` checked it is a string equal to the item's.
        let id = raw["id"].as_str().unwrap_or_default();
        if let Some(first) = ids.insert(id, (name, index)) {
            // Both items, so a reader can find the two declarations an extractor gave one ID, as the SDKs say it.
            let message = format!(
                "Two items have the id {}: {} and {}; entities and relationships share one set of IDs",
                quoted(item.id()),
                described(value, path, first),
                item.described()
            );
            return Err(fail("duplicate-id", &pointer(&item_path, "id"), &message));
        }
        result.push(item);
    }
    Ok(result)
}

/// The item at `name` and `index` as a failure names it: read again, since only a failure needs its description.
fn described(value: &Value, path: &str, (name, index): (&str, usize)) -> String {
    let item = &value[name][index];
    let item_path = pointer(&pointer(path, name), &index.to_string());
    let description = if name == "entities" {
        entity(item, &item_path).map(|entity| entity.described())
    } else {
        relationship(item, &item_path).map(|relationship| relationship.described())
    };
    description.unwrap_or_default()
}

trait Identified {
    fn id(&self) -> &str;
    /// The item as a failure names it: its label (a relationship without one, its endpoints), and where its first
    /// evidence is.
    fn described(&self) -> String;
}

impl Identified for Entity {
    fn id(&self) -> &str {
        &self.id
    }

    fn described(&self) -> String {
        format!("{}{}", quoted(&self.shape.label), whereabouts(self.evidence.as_deref()))
    }
}

impl Identified for Relationship {
    fn id(&self) -> &str {
        &self.id
    }

    fn described(&self) -> String {
        let name = match &self.shape.label {
            Some(label) => quoted(label),
            None => format!("{} \u{2192} {}", quoted(&self.shape.from), quoted(&self.shape.to)),
        };
        format!("{name}{}", whereabouts(self.evidence.as_deref()))
    }
}

/// `value` quoted as JSON, as the SDKs quote values in their messages.
fn quoted(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_default()
}

/// ` (source:line)` for an item's first evidence, ` (source)` without a line, or nothing without evidence.
fn whereabouts(evidence: Option<&[Evidence]>) -> String {
    let Some(first) = evidence.and_then(<[Evidence]>::first) else {
        return String::new();
    };
    match first.location.as_ref().map(|location| location.line) {
        Some(Number::Integer(line)) => format!(" ({}:{line})", first.source),
        Some(Number::Float(line)) => format!(" ({}:{line})", first.source),
        None => format!(" ({})", first.source),
    }
}

fn nested(value: &Value, path: &Path, depth: usize) -> Result<(), Failure> {
    if depth > 50 {
        return Err(fail_at("depth-limit", path, "Extraction JSON nesting exceeds 50 levels"));
    }
    if let Some(values) = value.as_array() {
        for (index, child) in values.iter().enumerate() {
            nested(child, &path.index(index), depth + 1)?;
        }
    }
    if let Some(values) = value.as_object() {
        for (key, child) in values {
            nested(child, &path.key(key), depth + 1)?;
        }
    }
    Ok(())
}

/// An extraction's `missingInputs`: declared inputs absent at the revision, as
/// distinct nonblank repository-relative paths or globs, in UTF-16 order.
fn missing_inputs(value: &Value, path: &str) -> Result<Vec<String>, Failure> {
    let items = array(value, path)?;
    if items.len() > MAX_MISSING_INPUTS {
        return Err(fail(
            "missing-inputs-limit",
            path,
            &format!("At most {MAX_MISSING_INPUTS} missing inputs"),
        ));
    }
    let mut paths = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let item_path = pointer(path, &index.to_string());
        let text = text(item, &item_path, true)?;
        if text.chars().count() > 1024 || text.contains('\0') {
            return Err(fail(
                "invalid-missing-input",
                &item_path,
                "Expected a repository-relative path of at most 1024 characters without NULs",
            ));
        }
        paths.push(text.to_owned());
    }
    canonical_order(&mut paths, |path| vec![word(path)]);
    if paths.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(fail("duplicate-missing-input", path, "Missing inputs must be distinct"));
    }
    Ok(paths)
}

/// The vocabularies an extraction declares, each known, applicable to its
/// schema and declared once, in canonical (sorted) order.
fn vocabularies(declared: &Value, schema: &str, path: &str) -> Result<Vec<&'static str>, Failure> {
    let mut result = Vec::new();
    for (index, item) in array(declared, path)?.iter().enumerate() {
        let item_path = pointer(path, &index.to_string());
        let name = text(item, &item_path, true)?;
        match VOCABULARIES.iter().find(|(known, _)| *known == name) {
            None => {
                return Err(fail("unsupported-vocabulary", &item_path, "Unsupported vocabulary"));
            }
            Some((_, schemas)) if !schemas.contains(&schema) => {
                return Err(fail(
                    "unsupported-vocabulary",
                    &item_path,
                    &format!("This vocabulary applies to {}", schemas.join(", ")),
                ));
            }
            Some((known, _)) if result.contains(known) => {
                return Err(fail("duplicate-vocabulary", &item_path, "Vocabularies are declared once"));
            }
            Some((known, _)) => result.push(*known),
        }
    }
    canonical_order(&mut result, |name| vec![word(name)]);
    Ok(result)
}
