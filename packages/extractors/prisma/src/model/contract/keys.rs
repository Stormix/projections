//! A table's primary key, unique constraints and indexes, as a Prisma 7 schema's resolve: a key with Prisma 7's
//! conventional name as an unnamed one.

use super::super::types::{Index, IndexField, IndexKind, Model};
use super::{SPAN, text};
use serde_json::Value;

/// The contract's index type for a full-text index, which isn't an access method.
pub(super) const FULL_TEXT: &str = "fullText";

/// Prisma 7's spelling of an index's access method; the contract writes it in lowercase.
pub(super) fn algorithm(method: &str) -> String {
    match method {
        "btree" => "BTree".to_owned(),
        "hash" => "Hash".to_owned(),
        "gist" => "Gist".to_owned(),
        "gin" => "Gin".to_owned(),
        "spgist" => "SpGist".to_owned(),
        "brin" => "Brin".to_owned(),
        other => other.to_owned(),
    }
}

/// An index column's order, as a field's `sort`: its direction, then its nulls placement.
pub(super) fn sort(direction: Option<&str>, nulls: Option<&str>) -> Result<Option<&'static str>, String> {
    Ok(Some(match (direction, nulls) {
        (None, None) => return Ok(None),
        (Some("asc"), None) => "asc",
        (Some("desc"), None) => "desc",
        (None, Some("first")) => "nulls first",
        (None, Some("last")) => "nulls last",
        (Some("asc"), Some("first")) => "asc nulls first",
        (Some("asc"), Some("last")) => "asc nulls last",
        (Some("desc"), Some("first")) => "desc nulls first",
        (Some("desc"), Some("last")) => "desc nulls last",
        _ => return Err(format!("an index column has an unknown order ({direction:?}, nulls {nulls:?})")),
    }))
}

/// The name Prisma 7 gives a key the schema names none for: `<table>_pkey`, `<table>_<columns>_key` or
/// `<table>_<columns>_idx`.
pub(super) fn conventional(table: &str, columns: &[String], kind: IndexKind) -> String {
    match kind {
        IndexKind::Id => format!("{table}_pkey"),
        IndexKind::Unique => format!("{table}_{}_key", columns.join("_")),
        IndexKind::Normal | IndexKind::Fulltext => format!("{table}_{}_idx", columns.join("_")),
    }
}

/// The field of `model` stored in `column`.
pub(super) fn field_of(model: &Model, column: &str) -> Result<String, String> {
    model
        .fields
        .iter()
        .find(|field| field.database_name() == column)
        .map(|field| field.name.clone())
        .ok_or_else(|| {
            format!(
                "a key of table {} is on column {column}, which the table doesn't have",
                model.database_name()
            )
        })
}

/// A primary key, unique constraint or index of `model`'s table.
pub(super) fn index(model: &Model, kind: IndexKind, value: &Value) -> Result<Index, String> {
    let mut fields = Vec::new();
    let mut columns = Vec::new();
    for column in value.get("columns").and_then(Value::as_array).into_iter().flatten() {
        let (name, sort) = match column {
            Value::String(name) => (name.as_str(), None),
            ordered => (
                text(ordered, "name").ok_or("an index column has no name")?,
                sort(text(ordered, "direction"), text(ordered, "nulls"))?,
            ),
        };
        columns.push(name.to_owned());
        fields.push(IndexField {
            name: field_of(model, name)?,
            sort,
            length: None,
            operator_class: None,
        });
    }
    let (name, prefix, expression) = (text(value, "name"), text(value, "prefix"), text(value, "expression"));
    let named =
        name.filter(|name| prefix.is_some() || expression.is_some() || *name != conventional(model.database_name(), &columns, kind));
    let method = text(value, "type");
    Ok(Index {
        kind,
        db_name: named.map(str::to_owned),
        fields,
        algorithm: method.filter(|method| *method != FULL_TEXT).map(algorithm),
        clustered: None,
        span: SPAN,
        prefix: prefix.map(str::to_owned),
        method: method.map(str::to_owned),
        predicate: text(value, "where").map(str::to_owned),
        expression: expression.map(str::to_owned),
        options: value.get("options").cloned(),
    })
}

/// A table's primary key, unique constraints and indexes; a unique index is a unique constraint.
pub(super) fn indexes(model: &Model, table: &Value) -> Result<Vec<Index>, String> {
    let mut result = Vec::new();
    if let Some(key) = table.get("primaryKey") {
        result.push(index(model, IndexKind::Id, key)?);
    }
    for key in table.get("uniques").and_then(Value::as_array).into_iter().flatten() {
        result.push(index(model, IndexKind::Unique, key)?);
    }
    for key in table.get("indexes").and_then(Value::as_array).into_iter().flatten() {
        let kind = if key.get("unique").and_then(Value::as_bool) == Some(true) {
            IndexKind::Unique
        } else if text(key, "type") == Some(FULL_TEXT) {
            IndexKind::Fulltext
        } else {
            IndexKind::Normal
        };
        result.push(index(model, kind, key)?);
    }
    Ok(result)
}
