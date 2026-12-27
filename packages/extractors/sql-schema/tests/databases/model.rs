//! The model's side: a case replayed through sql-schema's own pipeline, which records the SQL it applied, file by file,
//! so the database runs exactly what the model read; and the extraction read back into a [`Shape`].

use crate::expressions::written_order;
use crate::shape::{Check, Column, Enum, ForeignKey, Index, Shape, Table};
use projections_extractor_sdk::{repository_files, testing};
use projections_extractor_sql_ddl::{Dialect, STAGE_APPLY, Stage, defaults, extract};
use serde_json::{Map, Value, json};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::Path;
use std::rc::Rc;

/// The dialect the pipeline chose and the files it applied, each its path and the SQL of it that runs.
type Applied = (Dialect, Vec<(String, String)>);

/// A case as the model read it.
pub struct Replayed {
    pub dialect: Dialect,
    /// Each file that runs, in order: its path and the SQL of it that runs (a migration's up section).
    pub files: Vec<(String, String)>,
    pub extraction: Value,
}

/// Replays the repository at `root` with `inputs` through sql-schema's pipeline; why not, when it fails or applies no
/// files.
pub fn replay(root: &Path, inputs: Value) -> Result<Replayed, String> {
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    let files = repository_files(&root).map_err(|error| error.to_string())?;
    let definition = json!({"id": "subject", "extractor": "sql-schema", "inputs": inputs});
    let cx = testing::context(&root, definition).with_files(files);
    let seen: Rc<RefCell<Option<Applied>>> = Rc::default();
    let record = {
        let seen = Rc::clone(&seen);
        Stage::new("record the files applied", move |database| {
            let files = database.files.iter().map(|file| (file.path.clone(), file.sql.clone())).collect();
            *seen.borrow_mut() = Some((database.dialect.unwrap_or(Dialect::Postgres), files));
            Ok(())
        })
    };
    let extraction = testing::extract(&cx, |cx| extract(cx, |options| defaults(options).after(STAGE_APPLY, [record])))
        .map_err(|error| format!("{error:#}"))?;
    let (dialect, files) = seen.take().ok_or("the pipeline didn't apply anything")?;
    match files.is_empty() {
        true => Err("it has no SQL files".to_owned()),
        false => Ok(Replayed {
            dialect,
            files,
            extraction,
        }),
    }
}

fn text(data: &Value, key: &str) -> Option<String> {
    data.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn strings(data: &Value, key: &str) -> Vec<String> {
    data.get(key)
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default()
}

fn flag(data: &Value, key: &str) -> bool {
    data.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// The name in an item ID's last part (`table:billing.invoices`), for a target the extraction has no entity for.
fn from_id(id: &str) -> String {
    let encoded = id.split_once(':').map_or(id, |(_, rest)| rest);
    let mut out = Vec::new();
    let bytes = encoded.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        let hex = (bytes[at] == b'%' && at + 2 < bytes.len())
            .then(|| u8::from_str_radix(&encoded[at + 1..at + 3], 16).ok())
            .flatten();
        match hex {
            Some(byte) => {
                out.push(byte);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The schema an extraction draws.
pub fn shape(extraction: &Value) -> Shape {
    let entities: Vec<&Value> = extraction["entities"]
        .as_array()
        .map(|items| items.iter().collect())
        .unwrap_or_default();
    let labels: HashMap<&str, String> = entities
        .iter()
        .filter_map(|entity| Some((entity["id"].as_str()?, entity["label"].as_str()?.to_owned())))
        .collect();
    let label = |id: &str| labels.get(id).cloned().unwrap_or_else(|| from_id(id));
    let mut shape = Shape::default();
    let mut tables: Vec<(String, Table)> = Vec::new();
    for entity in &entities {
        let (id, data) = (entity["id"].as_str().unwrap_or_default(), &entity["data"]);
        let kind = match (entity["kind"].as_str(), flag(data, "materialized")) {
            (Some("table"), _) => "table",
            (Some("view"), false) => "view",
            (Some("view"), true) => "materialized view",
            _ => continue,
        };
        let table = Table {
            name: label(id),
            kind,
            columns: vec![],
        };
        tables.push((id.to_owned(), table));
    }
    for entity in &entities {
        let data = &entity["data"];
        match entity["kind"].as_str() {
            Some("enum") => shape.enums.push(Enum {
                name: label(entity["id"].as_str().unwrap_or_default()),
                values: strings(data, "values"),
            }),
            Some("column") => {
                let table = data["table"].as_str().unwrap_or_default();
                let Some((_, table)) = tables.iter_mut().find(|(id, _)| id == table) else {
                    continue;
                };
                let generated = text(data, "generated").map(|expression| (Some(expression), flag(data, "stored")));
                table.columns.push(Column {
                    name: entity["label"].as_str().unwrap_or_default().to_owned(),
                    data_type: text(data, "type").unwrap_or_default(),
                    nullable: flag(data, "nullable"),
                    default: text(data, "default"),
                    auto: flag(data, "autoIncrement"),
                    generated,
                });
            }
            Some("constraint") => constraint(&mut shape, data, &label),
            _ => {}
        }
    }
    shape.tables = tables.into_iter().map(|(_, table)| table).collect();
    shape
}

/// A key, index, check or foreign key of the extraction, into `shape`.
fn constraint(shape: &mut Shape, data: &Value, label: &dyn Fn(&str) -> String) {
    let table = label(data["table"].as_str().unwrap_or_default());
    let name = text(data, "databaseName");
    let kind = match data["type"].as_str() {
        Some("primary-key") => "primary-key",
        Some("unique") => "unique",
        Some("index") => "index",
        Some("check") => {
            shape.checks.push(Check {
                table,
                name,
                expression: text(data, "expression").unwrap_or_default(),
                not_valid: flag(data, "notValid"),
            });
            return;
        }
        Some("foreign-key") => {
            shape.foreign_keys.push(ForeignKey {
                table,
                name,
                columns: strings(data, "columns"),
                target: label(data["target"].as_str().unwrap_or_default()),
                references: strings(data, "references"),
                on_delete: text(data, "onDelete"),
                on_update: text(data, "onUpdate"),
                not_valid: flag(data, "notValid"),
            });
            return;
        }
        _ => return,
    };
    // Each column's order, by its name as the columns spell it; a column listed twice (`a ASC, a DESC`) has one per
    // occurrence, `[null, "desc"]`.
    let order = data.get("order").and_then(Value::as_object).cloned().unwrap_or_else(Map::new);
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut ordered = |column: &str| {
        let occurrence = seen.entry(column.to_owned()).or_default();
        let written = match order.get(column) {
            Some(Value::Array(orders)) => orders.get(*occurrence).and_then(Value::as_str),
            Some(other) => other.as_str(),
            None => None,
        };
        *occurrence += 1;
        written.map_or_else(String::new, written_order)
    };
    shape.indexes.push(Index {
        table,
        kind,
        name,
        columns: strings(data, "columns").into_iter().map(|c| (c.clone(), ordered(&c))).collect(),
        expression: text(data, "expression"),
        predicate: text(data, "where"),
        using: text(data, "using").filter(|using| !using.eq_ignore_ascii_case("btree")),
        nulls_not_distinct: flag(data, "nullsNotDistinct"),
    });
}
