use crate::model::{Enum, Schema, Table, View};
use projections_extractor_sdk::database::{self, Constraint, Emitter, ForeignKey, Origin, item_id};
use projections_extractor_sdk::stable;
use serde_json::{Map, Value, json};

pub const EVIDENCE: &str = crate::EXTRACTOR;

fn named_id(kind: &str, schema: Option<&str>, name: &str) -> String {
    match schema {
        Some(schema) => item_id(kind, &[schema, name]),
        None => item_id(kind, &[name]),
    }
}

/// PostgreSQL IDs include the schema, even for `public`.
pub fn table_id(table: &Table) -> String {
    named_id("table", table.schema.as_deref(), &table.name)
}

pub fn column_id(table: &Table, name: &str) -> String {
    database::column_id(&table_id(table), name)
}

pub fn enum_id(item: &Enum) -> String {
    named_id("enum", item.schema.as_deref(), &item.name)
}

pub fn view_id(view: &View) -> String {
    named_id("view", view.schema.as_deref(), &view.name)
}

fn shown(schema: Option<&str>, name: &str) -> String {
    match schema {
        Some(schema) if schema != crate::model::DEFAULT_SCHEMA => format!("{schema}.{name}"),
        _ => name.to_owned(),
    }
}

struct Card<'a> {
    id: String,
    table: &'a Table,
}

impl database::Table for Card<'_> {
    fn id(&self) -> &str {
        &self.id
    }
    fn has_column(&self, name: &str) -> bool {
        self.table.column(name).is_some()
    }
}

fn data(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Map<String, Value> {
    entries.into_iter().map(|(key, value)| (key.to_owned(), value)).collect()
}

/// Pass snapshot paths in the same order as [`crate::Database::snapshots`].
pub fn extraction(schema: &Schema, sources: &[String]) -> (Vec<Value>, Vec<Value>) {
    let origin = |at: crate::model::At| Origin::new(EVIDENCE, &sources[at.snapshot], at.line);
    let mut emitter = Emitter::new();
    for item in &schema.enums {
        let mut fields = data([("values", json!(item.values))]);
        if let Some(schema) = &item.schema {
            fields.insert("namespace".into(), json!(schema));
        }
        emitter.entity(
            "enum",
            enum_id(item),
            &shown(item.schema.as_deref(), &item.name),
            Value::Object(fields),
            origin(item.at),
        );
    }
    let cards: Vec<Card> = schema
        .tables
        .iter()
        .map(|table| Card {
            id: table_id(table),
            table,
        })
        .collect();
    for card in &cards {
        let table = card.table;
        let mut fields = Map::new();
        if let Some(schema) = &table.schema {
            fields.insert("namespace".into(), json!(schema));
        }
        if table.row_level_security {
            fields.insert("rowLevelSecurity".into(), json!(true));
        }
        emitter.entity(
            "table",
            card.id.clone(),
            &shown(table.schema.as_deref(), &table.name),
            Value::Object(fields),
            origin(table.at),
        );
        for column in &table.columns {
            let primary_key = table.in_primary_key(&column.name);
            let mut fields = data([
                ("type", json!(column.sql_type)),
                ("nullable", json!(!column.not_null && !primary_key)),
                ("primaryKey", json!(primary_key)),
                ("list", json!(column.dimensions > 0)),
                ("hasDefault", json!(column.default.is_some())),
                ("default", json!(column.default)),
            ]);
            if column.dimensions > 1 {
                fields.insert("dimensions".into(), json!(column.dimensions));
            }
            if column.auto_increment {
                fields.insert("autoIncrement".into(), json!(true));
            }
            if let Some(identity) = &column.identity {
                fields.insert("identity".into(), json!(identity));
            }
            if let Some((expression, storage)) = &column.generated {
                fields.insert("generated".into(), json!(expression));
                fields.insert("generatedType".into(), json!(storage));
            }
            let Some(id) = emitter.column(card, &column.name, fields, origin(column.at)) else {
                continue;
            };
            if let Some(item) = column
                .type_schema
                .as_deref()
                .and_then(|type_schema| schema.enumeration(Some(type_schema), &column.sql_type))
            {
                emitter.relationship("enum-type", &id, &enum_id(item), "", Map::new(), origin(column.at));
            }
        }
        if let Some(key) = &table.primary_key {
            emitter.constraint(card, Constraint::primary_key(&key.columns), origin(key.at));
        }
        for unique in &table.uniques {
            let label = unique
                .name
                .clone()
                .unwrap_or_else(|| format!("unique ({})", unique.columns.join(", ")));
            let mut fields = data([("databaseName", json!(unique.name))]);
            if unique.nulls_not_distinct {
                fields.insert("nullsNotDistinct".into(), json!(true));
            }
            let constraint = Constraint::new("unique", stable(&json!(unique.columns)), label, &unique.columns).with_data(fields);
            emitter.constraint(card, constraint, origin(unique.at));
        }
        for index in &table.indexes {
            let covered: Vec<String> = index.columns.iter().map(|column| column.expression.clone()).collect();
            let kind = if index.unique { "unique" } else { "index" };
            let mut fields = data([("databaseName", json!(index.name))]);
            if index.unique {
                fields.insert("index".into(), json!(true));
            }
            if index.columns.iter().any(|column| column.descending) {
                let orders: Vec<&str> = index
                    .columns
                    .iter()
                    .map(|column| if column.descending { "desc" } else { "asc" })
                    .collect();
                fields.insert("orders".into(), json!(orders));
            }
            if index.columns.iter().any(|column| column.is_expression) {
                let expressions: Vec<&str> = index
                    .columns
                    .iter()
                    .filter(|column| column.is_expression)
                    .map(|column| column.expression.as_str())
                    .collect();
                fields.insert("expressions".into(), json!(expressions));
            }
            if let Some(condition) = &index.condition {
                fields.insert("where".into(), json!(condition));
            }
            if let Some(method) = &index.method {
                fields.insert("method".into(), json!(method));
            }
            let constraint = Constraint::new(kind, &index.name, &index.name, &covered).with_data(fields);
            emitter.constraint(card, constraint, origin(index.at));
        }
        for check in &table.checks {
            let fields = data([("expression", json!(check.expression))]);
            emitter.constraint(
                card,
                Constraint::new("check", &check.name, &check.name, &[]).with_data(fields),
                origin(check.at),
            );
        }
    }
    for card in &cards {
        for key in &card.table.foreign_keys {
            let target = cards
                .iter()
                .find(|other| other.table.schema == key.schema_to && other.table.name == key.table_to);
            let named = target.map_or_else(|| shown(key.schema_to.as_deref(), &key.table_to), |target| target.id.clone());
            let mut fields = data([("databaseName", json!(key.name))]);
            for (field, action) in [("onDelete", &key.on_delete), ("onUpdate", &key.on_update)] {
                if let Some(action) = action {
                    fields.insert(field.into(), json!(action));
                }
            }
            let target = target.map(|target| target as &dyn database::Table);
            let mut foreign = ForeignKey::new(&key.columns, &key.columns_to, target, &named).with_data(fields);
            if let Some(name) = &key.name {
                foreign.label = name.clone();
            }
            emitter.foreign_key(card, foreign, origin(key.at));
        }
    }
    for view in &schema.views {
        let mut fields = data([("materialized", json!(view.materialized)), ("definition", json!(view.definition))]);
        if let Some(schema) = &view.schema {
            fields.insert("namespace".into(), json!(schema));
        }
        emitter.entity(
            "view",
            view_id(view),
            &shown(view.schema.as_deref(), &view.name),
            Value::Object(fields),
            origin(view.at),
        );
    }
    emitter.finish()
}
