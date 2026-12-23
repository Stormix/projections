//! Each model's table and columns, then its keys, indexes and constraints.

use super::columns::{column, column_data, column_of, implicit_key};
use super::through::through;
use super::values::{definition, flag, value};
use super::{Builder, column_id, table_id};
use crate::fields;
use crate::migrations::path;
use crate::python::{Expr, render};
use crate::state::{Field, Model, Opaque};
use anyhow::Result;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// The columns of each table built, by table name.
pub(super) type Columns = BTreeMap<String, BTreeSet<String>>;

/// A model's table and its columns.
pub(super) fn table(builder: &mut Builder, model: &Model, columns: &mut Columns) -> Result<()> {
    let settings = builder.settings;
    let table = model.table();
    let data = json!({
        "app": model.app,
        "model": format!("{}.{}", model.app, model.name),
        "managed": model.managed,
        "autoCreated": false,
        "comment": model.comment.as_ref().map_or(Value::Null, value),
        "tablespace": model.tablespace,
    });
    builder.entity("table", table_id(&table), &table, data, &model.origin)?;
    let known = columns.entry(table.clone()).or_default();
    let mut fields: Vec<(String, Field)> = model.fields.clone();
    if builder.automatic_key(model) {
        let mut key = implicit_key();
        key.origin = model.origin.clone();
        fields.insert(0, ("id".into(), key));
    }
    if model.order_with_respect_to.is_some() {
        let mut order = implicit_key();
        order.call.function = Box::new(Expr::Name("django.db.models.IntegerField".into()));
        order.call.kwargs = vec![("default".into(), Expr::Number("0".into()))];
        order.origin = model.origin.clone();
        fields.push(("_order".into(), order));
    }
    let implicit_id_key = !builder.declares_primary_key(model);
    for (name, field) in &fields {
        let class = builder.class(model, name, field);
        if matches!(class, Some("ManyToManyField" | "CompositePrimaryKey")) {
            continue;
        }
        let column = column(name, field, class);
        let database_type = match class {
            Some(class) if fields::is_foreign_key(class) => builder.target(model, field, 0).and_then(|t| t.database_type),
            Some("GeneratedField") => match field.call.kwarg("output_field") {
                Some(Expr::Call(output)) => path(&output.function)
                    .and_then(fields::django_class)
                    .and_then(|class| fields::database_type(class, output, settings.backend)),
                _ => None,
            },
            Some(class) => fields::database_type(class, &field.call, settings.backend),
            None => None,
        };
        let mut data = column_data(&table, name, field, class, database_type);
        if implicit_id_key && name == "id" {
            data["primaryKey"] = json!(true);
            data["unique"] = json!(true);
        }
        let identity = column_id(&table, &column);
        builder.entity("column", identity.clone(), &column, data, &field.origin)?;
        builder.relationship("contains", &table_id(&table), &identity, "", &field.origin);
        known.insert(column);
    }
    Ok(())
}

/// A model's keys, indexes and constraints, and its many-to-many tables.
pub(super) fn keys(builder: &mut Builder, model: &Model, columns: &mut Columns) -> Result<()> {
    let table = model.table();
    let known = columns[&table].clone();
    for (name, field) in &model.fields {
        field_keys(builder, model, name, field, &known, columns)?;
    }
    // The automatic key, or a declared `id` that doesn't show it is the key: Django makes it the key.
    if !builder.declares_primary_key(model) {
        let key = column_of(builder, model, "id");
        builder.constraint(&table, "primary-key", &[key], None, Map::new(), &model.origin, &known)?;
    }
    for (group, origin) in &model.unique_together {
        let group: Vec<String> = group.iter().map(|f| column_of(builder, model, f)).collect();
        builder.constraint(&table, "unique", &group, None, Map::new(), origin, &known)?;
    }
    for (group, origin) in &model.index_together {
        let group: Vec<String> = group.iter().map(|f| column_of(builder, model, f)).collect();
        builder.constraint(&table, "index", &group, None, Map::new(), origin, &known)?;
    }
    for item in &model.indexes {
        let names = item.fields();
        let group: Vec<String> = names.iter().map(|f| column_of(builder, model, f)).collect();
        let mut options = Map::new();
        options.insert("definition".into(), definition(&item.call));
        options.insert(
            "orders".into(),
            json!(
                names
                    .iter()
                    .map(|n| if n.starts_with('-') { "desc" } else { "asc" })
                    .collect::<Vec<_>>()
            ),
        );
        builder.constraint(&table, "index", &group, item.name(), options, &item.origin, &known)?;
    }
    for item in &model.constraints {
        let group: Vec<String> = item.fields().iter().map(|f| column_of(builder, model, f)).collect();
        let class = path(&item.call.function).unwrap_or_default();
        let kind = match class.rsplit('.').next() {
            Some("UniqueConstraint") => "unique",
            Some("CheckConstraint") => "check",
            _ => "constraint",
        };
        let mut options = Map::new();
        options.insert("definition".into(), definition(&item.call));
        builder.constraint(&table, kind, &group, item.name(), options, &item.origin, &known)?;
    }
    Ok(())
}

/// The keys a field declares: its primary key, uniqueness, index and foreign key.
fn field_keys(
    builder: &mut Builder,
    model: &Model,
    name: &str,
    field: &Field,
    known: &BTreeSet<String>,
    columns: &mut Columns,
) -> Result<()> {
    let table = model.table();
    let Some(class) = builder.quiet_class(field) else {
        return Ok(());
    };
    let call = &field.call;
    if class == "CompositePrimaryKey" {
        let keys: Vec<String> = call
            .args
            .iter()
            .filter_map(Expr::as_str)
            .map(|f| column_of(builder, model, f))
            .collect();
        builder.constraint(&table, "primary-key", &keys, None, Map::new(), &field.origin, known)?;
        return Ok(());
    }
    if class == "ManyToManyField" {
        through(builder, model, name, field, columns)?;
        return Ok(());
    }
    let column = column(name, field, Some(class));
    let primary_key = flag(call, "primary_key", false);
    let unique = flag(call, "unique", class == "OneToOneField");
    if primary_key {
        builder.constraint(
            &table,
            "primary-key",
            std::slice::from_ref(&column),
            None,
            Map::new(),
            &field.origin,
            known,
        )?;
    } else if unique {
        builder.constraint(
            &table,
            "unique",
            std::slice::from_ref(&column),
            None,
            Map::new(),
            &field.origin,
            known,
        )?;
    }
    if flag(call, "db_index", fields::is_foreign_key(class)) && !unique && !primary_key {
        builder.constraint(
            &table,
            "index",
            std::slice::from_ref(&column),
            None,
            Map::new(),
            &field.origin,
            known,
        )?;
    }
    if fields::is_foreign_key(class) {
        match builder.target(model, field, 0) {
            Some(target) => {
                let on_delete = call.arg(1, "on_delete").map_or(Value::Null, value);
                builder.foreign_key(
                    &table,
                    &column,
                    &target,
                    flag(call, "db_constraint", true),
                    on_delete,
                    &field.origin,
                    known,
                )?;
            }
            None => builder.opaque.push(Opaque {
                kind: "relation".into(),
                detail: format!(
                    "{}.{}.{name}: {}",
                    model.app,
                    model.name,
                    call.arg(0, "to").map(render).unwrap_or_default()
                ),
                origin: field.origin.clone(),
            }),
        }
    }
    Ok(())
}
