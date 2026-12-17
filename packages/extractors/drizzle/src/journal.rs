//! Flatten a drizzle-kit 0.x snapshot into the same [rows](crate::model::Row) as the 1.0 reader.

use crate::model::{At, DEFAULT_SCHEMA, Dialect, Row};
use anyhow::{Context as _, Result, bail};
use projections_extractor_sdk::{KeyLines, json_pointer};
use serde_json::{Value, json};

pub const JOURNAL: &str = "meta/_journal.json";

fn supported(dialect: Dialect) -> &'static str {
    match dialect {
        Dialect::Postgresql => "7",
        Dialect::Mysql => "5",
        Dialect::Sqlite => "6",
    }
}

/// A tag such as `0003_happy_wolf` selects `meta/0003_snapshot.json`.
pub fn snapshot_of(tag: &str) -> String {
    format!("meta/{}_snapshot.json", tag.split('_').next().unwrap_or(tag))
}

/// An empty journal has no migrations. A malformed final entry is an error.
pub fn latest(journal: &Value) -> Result<Option<&str>> {
    let entries = journal["entries"].as_array().context("missing journal entries")?;
    let Some(entry) = entries.last() else { return Ok(None) };
    let tag = entry["tag"].as_str().context("the last migration has no tag")?;
    if tag.is_empty() || tag.contains(['/', '\\']) || tag.starts_with('_') {
        bail!("invalid migration tag {tag:?}");
    }
    Ok(Some(tag))
}

/// Reject malformed tables before missing columns can appear as deletions.
pub fn dialect(snapshot: &Value, path: &str) -> Result<Dialect> {
    let named = snapshot["dialect"].as_str().unwrap_or_default();
    let Some(dialect) = Dialect::named(named) else {
        bail!("{path} is a drizzle-kit snapshot for {named:?}, which isn't read: only PostgreSQL, MySQL and SQLite are");
    };
    let version = snapshot["version"].as_str().unwrap_or_default();
    if version != supported(dialect) {
        bail!(
            "{path} is a version {version:?} {} snapshot, and only version {:?}, which drizzle-kit 0.31 writes, is read; run `drizzle-kit up` to upgrade it",
            dialect.name(),
            supported(dialect)
        );
    }
    let tables = snapshot["tables"]
        .as_object()
        .with_context(|| format!("{path} must have a tables object"))?;
    for (key, table) in tables {
        if !table["name"].is_string() {
            bail!("{path} has no table name at tables.{key}");
        }
        let columns = table["columns"]
            .as_object()
            .with_context(|| format!("{path} must have a columns object at tables.{key}"))?;
        for (column_key, column) in columns {
            if !column["name"].is_string() || !column["type"].is_string() {
                bail!("{path} has an invalid column at tables.{key}.columns.{column_key}");
            }
        }
        for field in [
            "indexes",
            "foreignKeys",
            "compositePrimaryKeys",
            "uniqueConstraints",
            "checkConstraints",
            "checkConstraint",
        ] {
            if table.get(field).is_some_and(|value| !value.is_object()) {
                bail!("{path} must have an object at tables.{key}.{field}");
            }
        }
    }
    for field in ["enums", "views"] {
        if snapshot.get(field).is_some_and(|value| !value.is_object()) {
            bail!("{path} must have an object at {field}");
        }
    }
    Ok(dialect)
}

fn entries(value: &Value) -> impl Iterator<Item = (&String, &Value)> {
    value.as_object().into_iter().flatten()
}

struct Reader<'a> {
    snapshot: usize,
    lines: &'a KeyLines,
    dialect: Dialect,
    rows: Vec<Row>,
}

impl Reader<'_> {
    fn add(&mut self, kind: &str, fields: Value, pointer: &[&str]) {
        let Value::Object(fields) = fields else {
            unreachable!("rows are objects")
        };
        let line = self.lines.nearest(&json_pointer(pointer)).unwrap_or(1);
        self.rows.push(Row {
            kind: kind.to_owned(),
            fields,
            at: At {
                snapshot: self.snapshot,
                line,
            },
        });
    }

    fn schema(&self, value: &Value) -> Value {
        if !self.dialect.has_schemas() {
            return Value::Null;
        }
        json!(value.as_str().filter(|schema| !schema.is_empty()).unwrap_or(DEFAULT_SCHEMA))
    }

    fn table(&mut self, key: &str, table: &Value) {
        let (schema, name) = (self.schema(&table["schema"]), &table["name"]);
        let pointer = ["tables", key];
        let rls = table["isRLSEnabled"].as_bool().unwrap_or(false);
        self.add("tables", json!({"schema": schema, "name": name, "isRlsEnabled": rls}), &pointer);
        let on = |fields: Value| {
            let mut fields = fields;
            fields["schema"] = schema.clone();
            fields["table"] = name.clone();
            fields
        };
        let columns = &table["columns"];
        let mut primary = vec![];
        for (column_key, column) in entries(columns) {
            if column["primaryKey"] == true {
                primary.extend(column["name"].as_str());
            }
            let fields = on(json!({
                "name": column["name"], "type": column["type"], "typeSchema": column.get("typeSchema"),
                "notNull": column["notNull"], "default": column.get("default"), "generated": column.get("generated"),
                "identity": column.get("identity"), "autoIncrement": column.get("autoincrement"),
            }));
            self.add("columns", fields, &["tables", key, "columns", column_key]);
        }
        // MySQL can put even a single-column key in `compositePrimaryKeys`.
        if let Some((pk_key, key_value)) = entries(&table["compositePrimaryKeys"]).next() {
            self.add(
                "pks",
                on(json!({"columns": key_value["columns"]})),
                &["tables", key, "compositePrimaryKeys", pk_key],
            );
        } else if !primary.is_empty() {
            self.add("pks", on(json!({"columns": primary})), &pointer);
        }
        for (unique_key, unique) in entries(&table["uniqueConstraints"]) {
            let fields =
                on(json!({"name": unique["name"], "columns": unique["columns"], "nullsNotDistinct": unique.get("nullsNotDistinct")}));
            self.add("uniques", fields, &["tables", key, "uniqueConstraints", unique_key]);
        }
        for (index_key, index) in entries(&table["indexes"]) {
            // Only PostgreSQL distinguishes an expression from a column name explicitly.
            let index_columns: Vec<Value> = index["columns"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|column| match column.as_str() {
                    Some(text) => json!({"value": text, "isExpression": !entries(columns).any(|(_, c)| c["name"] == text), "asc": true}),
                    None => json!({"value": column["expression"], "isExpression": column["isExpression"], "asc": column["asc"]}),
                })
                .collect();
            let fields = on(json!({
                "name": index["name"], "columns": index_columns, "isUnique": index["isUnique"], "where": index.get("where"),
                "method": index.get("method"), "using": index.get("using"),
            }));
            self.add("indexes", fields, &["tables", key, "indexes", index_key]);
        }
        for (fk_key, fk) in entries(&table["foreignKeys"]) {
            let fields = on(json!({
                "name": fk["name"], "columns": fk["columnsFrom"], "schemaTo": self.schema(&fk["schemaTo"]), "tableTo": fk["tableTo"],
                "columnsTo": fk["columnsTo"], "onDelete": fk.get("onDelete"), "onUpdate": fk.get("onUpdate"),
            }));
            self.add("fks", fields, &["tables", key, "foreignKeys", fk_key]);
        }
        // MySQL uses the singular `checkConstraint`.
        for field in ["checkConstraints", "checkConstraint"] {
            for (check_key, check) in entries(&table[field]) {
                self.add(
                    "checks",
                    on(json!({"name": check["name"], "value": check["value"]})),
                    &["tables", key, field, check_key],
                );
            }
        }
    }
}

/// `index` identifies this snapshot in [`crate::Database::snapshots`].
pub fn rows(snapshot: &Value, index: usize, lines: &KeyLines, dialect: Dialect) -> Vec<Row> {
    let mut reader = Reader {
        snapshot: index,
        lines,
        dialect,
        rows: vec![],
    };
    for (key, table) in entries(&snapshot["tables"]) {
        reader.table(key, table);
    }
    for (key, item) in entries(&snapshot["enums"]) {
        let fields = json!({"schema": reader.schema(&item["schema"]), "name": item["name"], "values": item["values"]});
        reader.add("enums", fields, &["enums", key]);
    }
    for (key, view) in entries(&snapshot["views"]) {
        let fields = json!({
            "schema": reader.schema(&view["schema"]), "name": view["name"], "definition": view.get("definition"),
            "materialized": view.get("materialized"), "isExisting": view.get("isExisting"),
        });
        reader.add("views", fields, &["views", key]);
    }
    reader.rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_journal_entry_names_its_snapshot_by_its_prefix() {
        assert_eq!(snapshot_of("0003_happy_wolf"), "meta/0003_snapshot.json");
        assert_eq!(snapshot_of("20240101120000_init"), "meta/20240101120000_snapshot.json");
        let journal = json!({"entries": [{"tag": "0000_a"}, {"tag": "0001_b"}]});
        assert_eq!(latest(&journal).unwrap(), Some("0001_b"));
        assert_eq!(latest(&json!({"entries": []})).unwrap(), None);
        assert!(latest(&json!({})).is_err());
        assert!(latest(&json!({"entries": [{"tag":"0000_a"},{}]})).is_err());
        assert!(latest(&json!({"entries": [{"tag":"../elsewhere"}]})).is_err());
    }

    #[test]
    fn only_the_snapshot_versions_drizzle_kit_0_31_writes_are_read() {
        assert_eq!(
            dialect(&json!({"dialect": "postgresql", "version": "7", "tables": {}}), "s").unwrap(),
            Dialect::Postgresql
        );
        assert_eq!(
            dialect(&json!({"dialect": "turso", "version": "6", "tables": {}}), "s").unwrap(),
            Dialect::Sqlite
        );
        let old = dialect(&json!({"dialect": "postgresql", "version": "5"}), "s")
            .unwrap_err()
            .to_string();
        assert!(old.contains("drizzle-kit up"), "{old}");
        let other = dialect(&json!({"dialect": "singlestore", "version": "1"}), "s")
            .unwrap_err()
            .to_string();
        assert!(other.contains("isn't read"), "{other}");
    }

    #[test]
    fn malformed_tables_cannot_look_like_a_schema_deletion() {
        let mut snapshot = json!({"dialect":"postgresql","version":"7"});
        assert!(dialect(&snapshot, "s").is_err());
        for tables in [
            json!([]),
            json!({"books":null}),
            json!({"books":{"name":"books","columns":[]}}),
            json!({"books":{"name":"books","columns":{"id":{}}}}),
            json!({"books":{"name":"books","columns":{},"indexes":[]}}),
        ] {
            snapshot["tables"] = tables;
            assert!(dialect(&snapshot, "s").is_err(), "{snapshot}");
        }
    }
}
