//! Foreign keys and implicit many-to-many relations as relation fields, as a Prisma 7 schema declares them.

use super::super::types::{Kind, ModelField, Relation, Schema};
use super::keys::field_of;
use super::{Place, SPAN, entries, text, texts};
use crate::parse::Arity;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// Prisma 7's spelling of a referential action; one the contract leaves out is the SQL default, `NoAction`.
pub(super) fn action(value: Option<&str>) -> String {
    match value.unwrap_or("noAction") {
        "cascade" => "Cascade".to_owned(),
        "restrict" => "Restrict".to_owned(),
        "noAction" => "NoAction".to_owned(),
        "setNull" => "SetNull".to_owned(),
        "setDefault" => "SetDefault".to_owned(),
        other => other.to_owned(),
    }
}

/// A relation field, of `kind`, for the relation `relation`.
pub(super) fn relation_field(name: String, target: usize, arity: Arity, relation: Relation) -> ModelField {
    ModelField {
        name,
        db_name: None,
        kind: Kind::Relation(target),
        arity,
        ignored: false,
        default: None,
        native_type: None,
        updated_at: false,
        relation: Some(relation),
        relation_args: None,
        span: SPAN,
        docs: vec![],
    }
}

/// Each foreign key of the table at `index` as a relation field, by its domain relation's name when it has one.
pub(super) fn foreign_keys(
    schema: &Schema,
    places: &BTreeMap<Place, usize>,
    index: usize,
    table: &Value,
    model: Option<&Value>,
) -> Result<Vec<ModelField>, String> {
    let mut result = Vec::new();
    for key in table.get("foreignKeys").and_then(Value::as_array).into_iter().flatten() {
        let target = key.get("target");
        let place = target.and_then(|t| Some((text(t, "namespaceId")?.to_owned(), text(t, "tableName")?.to_owned())));
        let Some(&target_index) = place.as_ref().and_then(|place| places.get(place)) else {
            continue;
        };
        let source = &schema.models[index];
        let fields = texts(key.pointer("/source/columns"))
            .iter()
            .map(|c| field_of(source, c))
            .collect::<Result<Vec<_>, _>>()?;
        let references = texts(target.and_then(|t| t.get("columns")))
            .iter()
            .map(|c| field_of(&schema.models[target_index], c))
            .collect::<Result<Vec<_>, _>>()?;
        let target_name = &schema.models[target_index].name;
        let domain = model.and_then(|model| {
            entries(model.get("relations")).find(|(_, relation)| {
                text(relation, "cardinality").is_some_and(|c| c.ends_with(":1"))
                    && relation.pointer("/to/model").and_then(Value::as_str) == Some(target_name)
                    && texts(relation.pointer("/on/localFields")) == fields
            })
        });
        let name = domain.map_or_else(
            || text(key, "name").map_or_else(|| format!("{}_{}_fkey", source.database_name(), fields.join("_")), str::to_owned),
            |(name, _)| name.clone(),
        );
        let relation = Relation {
            name: name.clone(),
            fields,
            references,
            on_delete: Some(action(text(key, "onDelete"))),
            on_update: Some(action(text(key, "onUpdate"))),
        };
        result.push(relation_field(name, target_index, Arity::Required, relation));
    }
    Ok(result)
}

/// Each implicit many-to-many relation of a model as a list relation field without fields, named as its join table
/// is (`_TagToUser` is `TagToUser`).
pub(super) fn many_to_many(joins: &BTreeSet<Place>, by_model: &BTreeMap<(String, String), usize>, model: &Value) -> Vec<ModelField> {
    let mut result = Vec::new();
    for (name, relation) in entries(model.get("relations")) {
        let through = relation.get("through");
        let place = through.and_then(|t| Some((text(t, "namespaceId")?.to_owned(), text(t, "table")?.to_owned())));
        let target = relation
            .get("to")
            .and_then(|to| Some((text(to, "namespace")?.to_owned(), text(to, "model")?.to_owned())));
        let (Some(place), Some(target)) = (place, target) else { continue };
        let Some(&target) = by_model.get(&target).filter(|_| joins.contains(&place)) else {
            continue;
        };
        let relation = Relation {
            name: place.1.strip_prefix('_').unwrap_or(&place.1).to_owned(),
            ..Relation::default()
        };
        result.push(relation_field(name.clone(), target, Arity::List, relation));
    }
    result
}
