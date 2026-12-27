//! The document's named schemas (`components.schemas`, or Swagger's
//! `definitions`), each a `schema` entity, the properties an object schema
//! declares, each a `property` entity it `contains`, and the values an enum
//! schema allows, each a `value` entity it `contains`.

use crate::api::Declaration;
use crate::document::{Document, Specification};
use crate::types::{self, literal, member, type_of};
use crate::{attributes, id_part};
use projections_extractor_sdk::{json_pointer, relationship};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// What an object schema with properties of its own reads as, its properties members of their own.
pub const OBJECT: &str = "object";

/// A schema's ID: `schema:Pet`, the same in Swagger 2.0 and OpenAPI 3.x.
pub fn schema_id(name: &str) -> String {
    format!("schema:{}", id_part(name))
}

/// A property's ID: its schema's ID, a space (which sorts before any character
/// a schema name may hold, so a schema's properties follow it), and its name.
fn property_id(schema: &str, property: &str) -> String {
    format!("{} {}", schema_id(schema), id_part(property))
}

/// Every named schema and its properties, and the `contains` relationships between them.
pub fn schemas<'a>(document: &Document<'a>, source: &str) -> (Vec<Declaration<'a>>, Vec<Value>) {
    let at: &[&str] = match document.specification {
        Specification::OpenApi3 => &["components", "schemas"],
        Specification::Swagger2 => &["definitions"],
    };
    let named = document.root.pointer(&json_pointer(at));
    let mut entities = Vec::new();
    let mut relationships = Vec::new();
    for (name, schema) in named.and_then(Value::as_object).into_iter().flatten() {
        let id = schema_id(name);
        let schema_at = json_pointer(&[at, &[name.as_str()]].concat());
        let (properties, required) = own_properties(schema);
        let declares_properties = !properties.is_empty();
        document.take_details();
        let mut data = json!({"signature": signature(document, schema, declares_properties)});
        attributes::set(
            &mut data,
            attributes::attributes(None, vec![], document.extensions(schema), document.take_details()),
        );
        let entity = json!({
            "id": id, "kind": "schema", "label": name, "confidence": "authoritative",
            "data": data,
            "evidence": document.evidence(source, &schema_at),
        });
        entities.push(Declaration::of(entity, schema));
        for (property, (definition, declared_at)) in properties {
            let property_id = property_id(name, property);
            let mut data = json!({"signature": member(document, property, definition, required.contains(property), 1)});
            attributes::set(
                &mut data,
                attributes::attributes(None, vec![], document.extensions(definition), document.take_details()),
            );
            let entity = json!({
                "id": property_id, "kind": "property", "label": property, "confidence": "authoritative",
                "data": data,
                "evidence": document.evidence(source, &format!("{schema_at}{declared_at}")),
            });
            entities.push(Declaration::of(entity, definition));
            relationships.push(relationship("contains", &id, &property_id));
        }
        if !declares_properties {
            for value in values(schema) {
                let value_id = format!("{id} {}", id_part(&literal(value)));
                entities.push(Declaration::new(json!({
                    "id": value_id, "kind": "value", "label": label(value),
                    "confidence": "authoritative",
                    "data": {"signature": literal(value)},
                    "evidence": document.evidence(source, &schema_at),
                })));
                relationships.push(relationship("contains", &id, &value_id));
            }
        }
    }
    (entities, relationships)
}

/// A value's label: a string as itself, anything else as JSON.
fn label(value: &Value) -> String {
    match projections_extractor_sdk::numbers::string(value) {
        Some(text) => text.to_owned(),
        None => literal(value),
    }
}

/// The values a named enum schema allows, each once, in the order it lists them: its members, so a value added to a
/// long enum is a row of its own rather than one more alternative in a long union.
fn values(schema: &Value) -> Vec<&Value> {
    let mut seen = BTreeSet::new();
    schema
        .get("enum")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|value| seen.insert(literal(value)))
        .collect()
}

/// The properties a schema declares itself, by name, each with where it declares it (a JSON pointer from the
/// schema: `/properties/id`, `/allOf/1/properties/id`), and those it requires: its own `properties` and those of
/// the inline members of its `allOf`, which extend it, a later one's property replacing an earlier one's of the same
/// name. Members it references are other schemas, with their own.
pub fn own_properties(schema: &Value) -> (BTreeMap<&str, (&Value, String)>, BTreeSet<&str>) {
    let mut properties = BTreeMap::new();
    let mut required = BTreeSet::new();
    let mut pending = vec![(schema, String::new())];
    while let Some((part, at)) = pending.pop() {
        let Some(object) = part.as_object() else { continue };
        if object.contains_key("$ref") {
            continue;
        }
        for (name, definition) in object.get("properties").and_then(Value::as_object).into_iter().flatten() {
            properties.insert(name.as_str(), (definition, format!("{at}{}", json_pointer(&["properties", name]))));
        }
        required.extend(types::required(object));
        let members = object.get("allOf").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
        let members = members.iter().enumerate();
        pending.extend(
            members
                .map(|(index, member)| (member, format!("{at}{}", json_pointer(&["allOf", &index.to_string()]))))
                .rev(),
        );
    }
    (properties, required)
}

/// A named schema's signature. An object lists its properties as their own
/// entities, so it reads `object`, with its constraints, what additional
/// properties it allows and the schemas it extends (those its `allOf`
/// references); an enum lists its values, so it reads `enum` and the type of its
/// values, `enum(string)`; any other schema is its type expression: `Pet[]`,
/// `Cat | Dog discriminated by petType`.
fn signature(document: &Document, schema: &Value, declares_properties: bool) -> String {
    let Some(object) = schema.as_object() else {
        return type_of(document, schema, 0);
    };
    let mut text = String::new();
    if object.get("deprecated") == Some(&Value::Bool(true)) {
        text.push_str("deprecated ");
    }
    if declares_properties {
        text.push_str(&object_signature(document, object));
    } else if object.get("enum").is_some_and(Value::is_array) {
        let mut rest = object.clone();
        rest.remove("enum");
        match type_of(document, &Value::Object(rest), 0).as_str() {
            "any" => text.push_str("enum"),
            base => text.push_str(&format!("enum({base})")),
        }
    } else {
        text.push_str(&type_of(document, schema, 0));
    }
    if let Some(property) = discriminator(object) {
        text.push_str(&format!(" discriminated by {property}"));
    }
    text
}

/// An object schema with properties: `object(additionalProperties: false) extends Pet & (Cat | Dog)`.
pub fn object_signature(document: &Document, object: &Map<String, Value>) -> String {
    types::details(document, object);
    let mut head = types::constraints(object);
    match object.get("additionalProperties") {
        None | Some(Value::Bool(true)) => {}
        Some(Value::Bool(false)) => head = with(&head, "additionalProperties: false"),
        Some(schema) => head = with(&head, &format!("additionalProperties: {}", type_of(document, schema, 1))),
    }
    let (mut extends, mut others) = (Vec::new(), Vec::new());
    composed(document, object, &mut extends, &mut others);
    let mut text = format!("{OBJECT}{head}");
    if !extends.is_empty() {
        text.push_str(&format!(" extends {}", extends.join(", ")));
    }
    for other in others {
        text.push_str(&format!(" & {}", types::grouped(other)));
    }
    if types::admits_null(object) {
        text.push_str(" | null");
    }
    text
}

/// What an object schema is composed with: the schemas its `allOf` references
/// (`extends`), and the `oneOf` and `anyOf` of it and its inline `allOf`
/// members, whose properties are its own.
fn composed(document: &Document, object: &Map<String, Value>, extends: &mut Vec<String>, others: &mut Vec<String>) {
    for part in object.get("allOf").and_then(Value::as_array).into_iter().flatten() {
        match (part.get("$ref").and_then(Value::as_str), part.as_object()) {
            (Some(reference), _) => extends.push(document.schema_name(reference)),
            (None, Some(inline)) => composed(document, inline, extends, others),
            (None, None) => others.push(type_of(document, part, 1)),
        }
    }
    others.extend(types::alternatives(document, object, 1));
}

/// `(a, b)` with `item` added: `(a, b, item)`, or `(item)`.
fn with(head: &str, item: &str) -> String {
    match head.strip_suffix(')') {
        Some(open) => format!("{open}, {item})"),
        None => format!("({item})"),
    }
}

/// The property a `discriminator` names: OpenAPI 3's `propertyName`, or Swagger's string.
fn discriminator(object: &Map<String, Value>) -> Option<&str> {
    match object.get("discriminator")? {
        Value::String(name) => Some(name),
        value => value.get("propertyName").and_then(Value::as_str),
    }
}
