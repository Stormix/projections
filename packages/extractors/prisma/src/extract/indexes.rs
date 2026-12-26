//! Constraint entities for ids, unique constraints and indexes.

use super::builder::Builder;
use super::canonical::{canonical, identified_options, normalized_sql};
use super::{column_id, column_name, has_column, id, table_id};
use crate::model::{Index, IndexField, IndexKind, Model};
use anyhow::Result;
use projections_extractor_sdk::stable;
use serde_json::{Map, Value, json};

/// A field's column with its order after it (`placed_at desc nulls last`), or its column alone.
fn ordered(model: &Model, field: &IndexField) -> String {
    let name = column_name(model, &field.name);
    match field.sort {
        Some(sort) => format!("{name} {sort}"),
        None => name.to_owned(),
    }
}

/// What a Prisma 8 index has besides its columns or SQL: ` using <type>`, ` with <options>` (JSON with its keys in
/// order) and ` where <predicate>`, each when it has it. In its identity (`identified`), each option's value and the
/// predicate as Prisma compares them, so a spelling Prisma treats as the same keeps the ID; in its label, as the
/// contract writes them.
fn qualifiers(index: &Index, identified: bool) -> String {
    let mut result = String::new();
    if let Some(method) = &index.method {
        result.push_str(&format!(" using {method}"));
    }
    // Options without keys are none to Prisma's content hash, so the identity and label leave them out.
    let keyless = index.options.as_ref().and_then(Value::as_object).is_some_and(Map::is_empty);
    if let Some(options) = index.options.as_ref().filter(|_| !keyless) {
        let options = if identified {
            identified_options(options)
        } else {
            canonical(options)
        };
        result.push_str(&format!(" with {options}"));
    }
    if let Some(predicate) = &index.predicate {
        let predicate = if identified { normalized_sql(predicate) } else { predicate.clone() };
        result.push_str(&format!(" where {predicate}"));
    }
    result
}

/// A column as an index Prisma 8 named itself is identified by it: its name as JSON, then its order outside the quotes
/// when it gives one (`"placed_at" desc nulls last`), so a column named `placed_at desc` (`"placed_at desc"`) stays apart.
fn identified(model: &Model, field: &IndexField) -> String {
    let name = json!(column_name(model, &field.name)).to_string();
    match field.sort {
        Some(sort) => format!("{name} {sort}"),
        None => name,
    }
}

/// What identifies an index Prisma 8 named itself (one with a prefix), always: its content, as Prisma identifies it
/// (it refuses two with the same content and allows two with one prefix). That is its columns, each with its order
/// (`["placed_at" desc nulls last]`), or an expression index's SQL as Prisma compares it, as JSON (`"lower(handle)"`),
/// then its qualifiers
/// (`["slug"] using hash`). One with columns and none of these is `["slug"]`, as prisma-schema identifies it.
fn generated_identity(model: &Model, index: &Index) -> String {
    let base = match &index.expression {
        Some(expression) => json!(normalized_sql(expression)).to_string(),
        None => {
            let columns: Vec<String> = index.fields.iter().map(|field| identified(model, field)).collect();
            format!("[{}]", columns.join(","))
        }
    };
    format!("{base}{}", qualifiers(index, true))
}

/// The label of an index Prisma 8 named itself: its kind, its columns with their orders (or its SQL), and its
/// qualifiers (`index (placed_at desc) using btree`).
fn generated_label(model: &Model, index: &Index, kind: &str) -> String {
    let shown = match &index.expression {
        Some(expression) => expression.clone(),
        None => index
            .fields
            .iter()
            .map(|field| ordered(model, field))
            .collect::<Vec<_>>()
            .join(", "),
    };
    format!("{kind} ({shown}){}", qualifiers(index, false))
}

pub(super) fn index(builder: &mut Builder, model: &Model, index: &Index) -> Result<()> {
    let table = table_id(model);
    let kind = match index.kind {
        IndexKind::Id => "primary-key",
        IndexKind::Unique => "unique",
        IndexKind::Normal | IndexKind::Fulltext => "index",
    };
    let fields: Vec<Value> = index
        .fields
        .iter()
        .map(|field| {
            let mut entry = Map::new();
            entry.insert("name".into(), json!(column_name(model, &field.name)));
            if let Some(sort) = field.sort {
                entry.insert("sortOrder".into(), json!(sort));
            }
            if let Some(length) = field.length {
                entry.insert("length".into(), json!(length));
            }
            if let Some(class) = &field.operator_class {
                entry.insert("operatorClass".into(), json!(class));
            }
            Value::Object(entry)
        })
        .collect();
    let columns: Vec<&str> = index.fields.iter().map(|field| column_name(model, &field.name)).collect();
    let (part, label) = match &index.prefix {
        Some(_) => (generated_identity(model, index), generated_label(model, index, kind)),
        None => (
            index.db_name.clone().unwrap_or_else(|| stable(&json!(columns))),
            index.db_name.clone().unwrap_or_else(|| format!("{kind} ({})", columns.join(", "))),
        ),
    };
    let identity = id("constraint", &[&table, kind, &part]);
    // A Prisma 7 name written with `map:` beside an index Prisma 8 named on the same columns, without an order, type,
    // or predicate, has the same identity: the extraction keeps the first, as @githubnext/projections-prisma does.
    if builder.contract && builder.ids.contains(&identity) {
        return Ok(());
    }
    let mut data = Map::new();
    data.insert("table".into(), json!(table));
    if let Some(algorithm) = &index.algorithm {
        data.insert("algorithm".into(), json!(algorithm));
    }
    if let Some(clustered) = index.clustered {
        data.insert("clustered".into(), json!(clustered));
    }
    data.insert("type".into(), json!(kind));
    match index.kind {
        IndexKind::Normal => {
            data.insert("indexType".into(), json!("normal"));
        }
        IndexKind::Fulltext => {
            data.insert("indexType".into(), json!("fulltext"));
        }
        _ => {}
    }
    data.insert("fields".into(), Value::Array(fields));
    if let Some(expression) = &index.expression {
        data.insert("expression".into(), json!(expression));
    }
    if let Some(predicate) = &index.predicate {
        data.insert("where".into(), json!(predicate));
    }
    if let Some(options) = &index.options {
        data.insert("options".into(), options.clone());
    }
    data.insert("databaseName".into(), json!(index.db_name));
    let constraint = builder.entity("constraint", identity, &label, Value::Object(data), index.span)?;
    builder.relationship("contains", &table, &constraint, "", None, index.span)?;
    for field in &index.fields {
        // Unsupported and ignored fields are database columns outside the extraction.
        if has_column(model, &field.name) {
            builder.relationship("constrains", &constraint, &column_id(model, &field.name), "", None, index.span)?;
        }
    }
    Ok(())
}
