//! Normalize differences between drizzle-kit versions so upgrades alone leave the schema unchanged.

mod sql;

use self::sql::{compact_arguments, unqualified, without_brackets};
use serde_json::{Map, Value};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Postgresql,
    Mysql,
    Sqlite,
}

impl Dialect {
    /// drizzle-kit 0.x calls PostgreSQL `postgresql` and 1.0 calls it `postgres`. Turso uses SQLite snapshots.
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "postgresql" | "postgres" => Some(Dialect::Postgresql),
            "mysql" => Some(Dialect::Mysql),
            "sqlite" | "turso" => Some(Dialect::Sqlite),
            _ => None,
        }
    }

    /// Canonical name used in extraction metadata.
    pub fn name(self) -> &'static str {
        match self {
            Dialect::Postgresql => "postgresql",
            Dialect::Mysql => "mysql",
            Dialect::Sqlite => "sqlite",
        }
    }

    pub fn has_schemas(self) -> bool {
        self == Dialect::Postgresql
    }
}

/// PostgreSQL's default schema. drizzle-kit 0.x writes it as an empty string.
pub const DEFAULT_SCHEMA: &str = "public";

/// Index in [`crate::Database::snapshots`] and line number within that file.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct At {
    pub snapshot: usize,
    pub line: usize,
}

/// One DDL entry. The 1.0 snapshot's `entityType` becomes `kind`.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub kind: String,
    pub fields: Map<String, Value>,
    pub at: At,
}

impl Row {
    fn text(&self, field: &str) -> Option<&str> {
        self.fields.get(field).and_then(Value::as_str)
    }

    fn flag(&self, field: &str) -> bool {
        self.fields.get(field).and_then(Value::as_bool).unwrap_or(false)
    }

    fn names(&self, field: &str) -> Vec<String> {
        self.fields
            .get(field)
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
            .unwrap_or_default()
    }

    fn schema(&self, dialect: Dialect, field: &str) -> Option<&str> {
        dialect
            .has_schemas()
            .then(|| self.text(field).filter(|name| !name.is_empty()).unwrap_or(DEFAULT_SCHEMA))
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Schema {
    pub dialect: Option<Dialect>,
    pub tables: Vec<Table>,
    pub enums: Vec<Enum>,
    pub views: Vec<View>,
}

impl Schema {
    pub fn table(&self, schema: Option<&str>, name: &str) -> Option<&Table> {
        self.tables
            .iter()
            .find(|table| table.schema.as_deref() == schema && table.name == name)
    }

    pub fn enumeration(&self, schema: Option<&str>, name: &str) -> Option<&Enum> {
        self.enums.iter().find(|item| item.schema.as_deref() == schema && item.name == name)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Table {
    pub schema: Option<String>,
    pub name: String,
    pub columns: Vec<Column>,
    pub primary_key: Option<PrimaryKey>,
    pub uniques: Vec<Unique>,
    pub indexes: Vec<Index>,
    pub foreign_keys: Vec<ForeignKey>,
    pub checks: Vec<Check>,
    pub row_level_security: bool,
    pub at: At,
}

impl Table {
    pub fn column(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|column| column.name == name)
    }

    pub fn in_primary_key(&self, name: &str) -> bool {
        self.primary_key
            .as_ref()
            .is_some_and(|key| key.columns.iter().any(|column| column == name))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Column {
    pub name: String,
    /// SQL type without array brackets, e.g. `numeric(8,2)`.
    pub sql_type: String,
    /// PostgreSQL schema of the column's enum type.
    pub type_schema: Option<String>,
    /// Zero for scalars. drizzle-kit 0.x encodes dimensions in the type, e.g. `text[][]`.
    pub dimensions: u64,
    pub not_null: bool,
    /// SQL expression for the default, including quotes around string literals.
    pub default: Option<String>,
    /// Generation expression and optional storage mode (`stored` or `virtual`).
    pub generated: Option<(String, Option<String>)>,
    /// PostgreSQL identity mode (`always` or `byDefault`).
    pub identity: Option<String>,
    pub auto_increment: bool,
    pub at: At,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PrimaryKey {
    pub columns: Vec<String>,
    pub at: At,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Unique {
    /// `None` if the name matches drizzle-kit's naming pattern.
    pub name: Option<String>,
    pub columns: Vec<String>,
    pub nulls_not_distinct: bool,
    pub at: At,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Index {
    pub name: String,
    pub columns: Vec<IndexColumn>,
    pub unique: bool,
    pub condition: Option<String>,
    /// Access method such as `gin` or `hash`. Omitted for the default B-tree.
    pub method: Option<String>,
    pub at: At,
}

/// A column name or SQL expression in an index.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexColumn {
    pub expression: String,
    pub is_expression: bool,
    pub descending: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ForeignKey {
    /// `None` if the name matches drizzle-kit's naming pattern.
    pub name: Option<String>,
    pub columns: Vec<String>,
    pub schema_to: Option<String>,
    pub table_to: String,
    pub columns_to: Vec<String>,
    /// Referential actions use lowercase SQL, e.g. `set null`.
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
    pub at: At,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    pub name: String,
    pub expression: String,
    pub at: At,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Enum {
    pub schema: Option<String>,
    pub name: String,
    pub values: Vec<String>,
    pub at: At,
}

#[derive(Debug, Clone, PartialEq)]
pub struct View {
    pub schema: Option<String>,
    pub name: String,
    pub definition: Option<String>,
    pub materialized: bool,
    pub at: At,
}

/// 0.x writes `cascade` and 1.0 writes `CASCADE`.
fn action(text: Option<&str>) -> Option<String> {
    text.map(str::to_lowercase)
}

/// 0.x can store numbers and booleans as JSON. 1.0 stores every default as SQL text.
fn default_text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Null => None,
        Value::String(text) => Some(text.clone()),
        other => Some(other.to_string()),
    }
}

/// Generated names vary by version (`books_title_unique` vs. `books_title_key`).
/// SQLite 1.0 also prefixes foreign key names with `fk_`.
fn generated_name(name: &str, table: &str, parts: &[&[String]], suffixes: &[&str]) -> bool {
    let mut stem = table.to_owned();
    for part in parts {
        for column in *part {
            stem.push('_');
            stem.push_str(column);
        }
    }
    suffixes
        .iter()
        .any(|suffix| name == format!("{stem}{suffix}") || name == format!("fk_{stem}{suffix}"))
}

// MySQL and SQLite snapshots can represent `unique()` as a constraint or a unique index.
fn fold_unique_indexes(table: &mut Table) {
    let (folded, kept): (Vec<Index>, Vec<Index>) = std::mem::take(&mut table.indexes).into_iter().partition(|index| {
        index.unique && index.condition.is_none() && index.columns.iter().all(|column| !column.is_expression && !column.descending)
    });
    table.indexes = kept;
    for index in folded {
        let columns: Vec<String> = index.columns.into_iter().map(|column| column.expression).collect();
        if table.uniques.iter().any(|unique| unique.columns == columns) {
            continue;
        }
        let generated = generated_name(&index.name, &table.name, &[&columns], &["_unique", "_key"]);
        table.uniques.push(Unique {
            name: (!generated).then_some(index.name),
            columns,
            nulls_not_distinct: false,
            at: index.at,
        });
    }
}

/// Preserves row order and groups columns by schema and table name.
pub fn schema_of(dialect: Dialect, rows: &[Row]) -> Schema {
    let of = |kind: &'static str| rows.iter().filter(move |row| row.kind == kind);
    let schema_field = |row: &Row| row.schema(dialect, "schema").map(str::to_owned);
    let mut by_table = HashMap::new();
    for row in rows {
        if let Some(table) = row.text("table") {
            by_table
                .entry((row.schema(dialect, "schema"), table))
                .or_insert_with(Vec::new)
                .push(row);
        }
    }
    let mut tables: Vec<Table> = of("tables")
        .filter_map(|row| {
            Some(Table {
                schema: schema_field(row),
                name: row.text("name")?.to_owned(),
                columns: vec![],
                primary_key: None,
                uniques: vec![],
                indexes: vec![],
                foreign_keys: vec![],
                checks: vec![],
                row_level_security: row.flag("isRlsEnabled"),
                at: row.at,
            })
        })
        .collect();
    for table in &mut tables {
        let members = by_table
            .get(&(table.schema.as_deref(), table.name.as_str()))
            .map(Vec::as_slice)
            .unwrap_or_default();
        let members_of = |kind: &'static str| members.iter().copied().filter(move |row| row.kind == kind);
        table.primary_key = members_of("pks").next().map(|row| PrimaryKey {
            columns: row.names("columns"),
            at: row.at,
        });
        table.columns = members_of("columns")
            .filter_map(|row| {
                let (base, brackets) = without_brackets(row.text("type")?);
                let generated = row.fields.get("generated").filter(|value| value.is_object()).and_then(|value| {
                    let expression = value["as"].as_str()?.to_owned();
                    Some((expression, value["type"].as_str().map(str::to_owned)))
                });
                Some(Column {
                    name: row.text("name")?.to_owned(),
                    sql_type: compact_arguments(base),
                    type_schema: dialect.has_schemas().then(|| row.text("typeSchema").map(str::to_owned)).flatten(),
                    dimensions: brackets + row.fields.get("dimensions").and_then(Value::as_u64).unwrap_or(0),
                    not_null: row.flag("notNull"),
                    default: default_text(row.fields.get("default")),
                    generated,
                    identity: row
                        .fields
                        .get("identity")
                        .and_then(|identity| identity["type"].as_str())
                        .map(str::to_owned),
                    auto_increment: row.flag("autoIncrement") || row.flag("autoincrement"),
                    at: row.at,
                })
            })
            .collect();
        table.uniques = members_of("uniques")
            .map(|row| {
                let columns = row.names("columns");
                let name = row.text("name").unwrap_or_default();
                let generated = generated_name(name, &table.name, &[&columns], &["_unique", "_key"]);
                Unique {
                    name: (!generated && !name.is_empty()).then(|| name.to_owned()),
                    columns,
                    nulls_not_distinct: row.flag("nullsNotDistinct"),
                    at: row.at,
                }
            })
            .collect();
        table.indexes = members_of("indexes")
            .filter_map(|row| {
                let columns = row.fields.get("columns")?.as_array()?;
                let columns = columns
                    .iter()
                    .filter_map(|column| {
                        let expression = column["value"].as_str()?;
                        Some(IndexColumn {
                            expression: expression.to_owned(),
                            is_expression: column["isExpression"].as_bool().unwrap_or(false),
                            descending: column["asc"].as_bool() == Some(false),
                        })
                    })
                    .collect();
                let method = row.text("method").or(row.text("using")).filter(|method| *method != "btree");
                Some(Index {
                    name: row.text("name")?.to_owned(),
                    columns,
                    unique: row.flag("isUnique"),
                    condition: row.text("where").map(|condition| unqualified(dialect, condition, &table.name)),
                    method: method.map(str::to_owned),
                    at: row.at,
                })
            })
            .collect();
        table.foreign_keys = members_of("fks")
            .filter_map(|row| {
                let (columns, columns_to) = (row.names("columns"), row.names("columnsTo"));
                let table_to = row.text("tableTo")?.to_owned();
                let name = row.text("name").unwrap_or_default();
                let parts = [&columns[..], std::slice::from_ref(&table_to), &columns_to[..]];
                let generated = generated_name(name, &table.name, &parts, &["_fk", "_fkey"]);
                Some(ForeignKey {
                    name: (!generated && !name.is_empty()).then(|| name.to_owned()),
                    columns,
                    schema_to: row.schema(dialect, "schemaTo").map(str::to_owned),
                    table_to,
                    columns_to,
                    on_delete: action(row.text("onDelete")),
                    on_update: action(row.text("onUpdate")),
                    at: row.at,
                })
            })
            .collect();
        table.checks = members_of("checks")
            .filter_map(|row| {
                Some(Check {
                    name: row.text("name")?.to_owned(),
                    expression: unqualified(dialect, row.text("value")?, &table.name),
                    at: row.at,
                })
            })
            .collect();
        if !dialect.has_schemas() {
            fold_unique_indexes(table);
        }
    }
    let enums = of("enums")
        .filter_map(|row| {
            Some(Enum {
                schema: schema_field(row),
                name: row.text("name")?.to_owned(),
                values: row.names("values"),
                at: row.at,
            })
        })
        .collect();
    let views = of("views")
        .filter(|row| !row.flag("isExisting"))
        .filter_map(|row| {
            Some(View {
                schema: schema_field(row),
                name: row.text("name")?.to_owned(),
                definition: row.text("definition").map(str::to_owned),
                materialized: row.flag("materialized"),
                at: row.at,
            })
        })
        .collect();
    Schema {
        dialect: Some(dialect),
        tables,
        enums,
        views,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_stay_with_their_table_across_schemas() {
        let row = |kind: &str, fields: Value| Row {
            kind: kind.to_owned(),
            fields: fields.as_object().unwrap().clone(),
            at: At::default(),
        };
        let rows = [
            row("tables", serde_json::json!({"name":"books"})),
            row("tables", serde_json::json!({"schema":"archive","name":"books"})),
            row(
                "columns",
                serde_json::json!({"schema":"archive","table":"books","name":"year","type":"integer"}),
            ),
            row(
                "columns",
                serde_json::json!({"schema":"public","table":"books","name":"title","type":"text"}),
            ),
        ];
        let model = schema_of(Dialect::Postgresql, &rows);
        for (schema, column) in [("public", "title"), ("archive", "year")] {
            let table = model.table(Some(schema), "books").unwrap();
            assert_eq!(table.columns.len(), 1);
            assert_eq!(table.columns[0].name, column);
        }
    }

    #[test]
    fn generated_constraint_names_are_recognized_across_versions() {
        let columns = ["email".to_owned()];
        assert!(generated_name("members_email_unique", "members", &[&columns], &["_unique", "_key"]));
        assert!(generated_name("members_email_key", "members", &[&columns], &["_unique", "_key"]));
        assert!(!generated_name("members_email_uq", "members", &[&columns], &["_unique", "_key"]));
        let (to, references) = (["books".to_owned()], ["id".to_owned()]);
        let book = ["book_id".to_owned()];
        let parts: [&[String]; 3] = [&book, &to, &references];
        assert!(generated_name("loans_book_id_books_id_fk", "loans", &parts, &["_fk", "_fkey"]));
        assert!(generated_name("fk_loans_book_id_books_id_fk", "loans", &parts, &["_fk", "_fkey"]));
        assert!(!generated_name("loans_book_fk", "loans", &parts, &["_fk", "_fkey"]));
    }
}
