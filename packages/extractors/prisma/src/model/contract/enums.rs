//! Enums (database enum types and value sets), and implicit many-to-many relations' join tables.

use super::super::types::{Enum, Kind, Schema};
use super::{Place, Reader, SPAN, entries, pointer, text};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// The columns Prisma names an implicit many-to-many relation's join table's two foreign keys.
pub(super) const JOIN_COLUMNS: [&str; 2] = ["A", "B"];

/// A value of an enum as the database stores it: a string as it is, any other value as its JSON.
pub(super) fn stored_text(value: &Value) -> String {
    value.as_str().map_or_else(|| value.to_string(), str::to_owned)
}

/// The enums: each database enum type, and each value set stored as anything else, with the index each value set's
/// columns read by its place.
pub(super) fn value_sets(reader: &Reader) -> (Vec<Enum>, BTreeMap<Place, usize>) {
    // The database enum type each value set is stored as, from the columns that use it.
    let mut stored: BTreeMap<Place, String> = BTreeMap::new();
    for (_, _, table) in reader.tables() {
        for (_, column) in entries(table.get("columns")) {
            let set = column.get("valueSet");
            let place = set.and_then(|set| Some((text(set, "namespaceId")?.to_owned(), text(set, "entityName")?.to_owned())));
            if let (Some(place), Some(type_name)) = (place, column.pointer("/typeParams/typeName").and_then(Value::as_str)) {
                stored.insert(place, type_name.to_owned());
            }
        }
    }
    let (mut result, mut by_place) = (Vec::new(), BTreeMap::new());
    let mut push = |namespace: &str, name: &str, db_name: Option<&str>, members: Vec<Value>, by_place: &mut BTreeMap<Place, usize>| {
        let names = reader
            .contract
            .pointer(&format!("/domain/namespaces/{}/enum/{}/members", pointer(namespace), pointer(name)));
        let values = members
            .iter()
            .map(|member| {
                let named = names
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .find(|m| m.get("value") == Some(member));
                let member = stored_text(member);
                match named.and_then(|m| text(m, "name")) {
                    Some(name) if name != member => (name.to_owned(), Some(member)),
                    _ => (member, None),
                }
            })
            .collect();
        by_place.insert((namespace.to_owned(), name.to_owned()), result.len());
        result.push(Enum {
            name: name.to_owned(),
            db_name: db_name.filter(|db| *db != name).map(str::to_owned),
            namespace: reader.namespace(namespace),
            values,
            stored_values: members.iter().any(|member| !member.is_string()).then_some(members),
            span: SPAN,
            docs: vec![],
        });
    };
    for (namespace, value) in reader.storage() {
        for (key, native) in entries(value.pointer("/entries/native_enum")) {
            let type_name = text(native, "typeName").unwrap_or(key);
            let set = stored
                .iter()
                .find(|((n, _), t)| n == namespace && *t == type_name)
                .map(|((_, set), _)| set.as_str());
            let members = native
                .get("members")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .cloned()
                .collect();
            push(namespace, set.unwrap_or(type_name), Some(type_name), members, &mut by_place);
        }
        for (name, set) in entries(value.pointer("/entries/valueSet")) {
            if by_place.contains_key(&(namespace.clone(), name.clone())) {
                continue;
            }
            let members = set.get("values").and_then(Value::as_array).into_iter().flatten().cloned().collect();
            push(namespace, name, None, members, &mut by_place);
        }
    }
    (result, by_place)
}

/// Each enum column's default as the enum member it names, not the value the database stores for it (the contract
/// records `"ADMIN"` for a member `USER @map("ADMIN")`), so drawing it maps it to the stored value once.
pub(super) fn domain_defaults(schema: &mut Schema) {
    let Schema { enums, models, .. } = schema;
    for field in models.iter_mut().flat_map(|model| model.fields.iter_mut()) {
        let (Kind::Enum(index), Some(default)) = (&field.kind, field.default.as_mut()) else {
            continue;
        };
        let enumeration = &enums[*index];
        let member = |value: &mut Value| {
            let named = value.as_str().and_then(|stored| {
                enumeration
                    .values
                    .iter()
                    .enumerate()
                    .find(|(index, (name, db_name))| match &enumeration.stored_values {
                        Some(values) => values.get(*index) == Some(&Value::String(stored.to_owned())),
                        None => db_name.as_deref().unwrap_or(name) == stored,
                    })
                    .map(|(_, (name, _))| name.clone())
            });
            if let Some(name) = named {
                *value = Value::String(name);
            }
        };
        match default {
            Value::Array(items) if field.arity == crate::parse::Arity::List => items.iter_mut().for_each(member),
            value => member(value),
        }
    }
}

/// The implicit many-to-many relations' join tables: each one an N:M relation goes through, named `_<relation>`, on
/// columns `A` and `B` only.
pub(super) fn join_tables(reader: &Reader) -> BTreeSet<Place> {
    let mut result = BTreeSet::new();
    for (_, model) in reader.models.values() {
        for (_, relation) in entries(model.get("relations")) {
            let through = relation.get("through");
            let place = through.and_then(|t| Some((text(t, "namespaceId")?.to_owned(), text(t, "table")?.to_owned())));
            if text(relation, "cardinality") == Some("N:M")
                && let Some(place) = place
            {
                result.insert(place);
            }
        }
    }
    result.retain(|(namespace, table)| {
        let columns: Option<Vec<&String>> = reader
            .contract
            .pointer(&format!(
                "/storage/namespaces/{}/entries/table/{}/columns",
                pointer(namespace),
                pointer(table)
            ))
            .and_then(Value::as_object)
            .map(|columns| columns.keys().collect());
        table.starts_with('_')
            && columns
                .is_some_and(|columns| columns.len() == JOIN_COLUMNS.len() && JOIN_COLUMNS.iter().all(|c| columns.iter().any(|k| k == c)))
    });
    result
}
