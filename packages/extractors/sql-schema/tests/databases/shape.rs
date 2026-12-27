//! Shape: a schema as either side reads it, before it's normalized; [`Shape::facts`] brings it to [`Facts`] the same
//! way for both, so the model and a database are compared by the same paths.

use crate::expressions::{Types, canonical, canonical_default, canonical_list};
use crate::facts::{Facts, NAME, action, identifier, postgres_type, qualified, spelled};

/// The database engine a schema is in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Engine {
    Postgres,
    Sqlite,
}

impl Engine {
    /// The engine's name, as the known divergences name it.
    pub fn name(self) -> &'static str {
        match self {
            Engine::Postgres => "postgresql",
            Engine::Sqlite => "sqlite",
        }
    }
}

#[derive(Default, Debug)]
pub struct Shape {
    pub tables: Vec<Table>,
    pub indexes: Vec<Index>,
    pub checks: Vec<Check>,
    pub foreign_keys: Vec<ForeignKey>,
    pub enums: Vec<Enum>,
}

#[derive(Debug)]
pub struct Table {
    pub name: String,
    /// `table`, `view` or `materialized view`.
    pub kind: &'static str,
    pub columns: Vec<Column>,
}

#[derive(Debug)]
pub struct Column {
    pub name: String,
    /// As written (the model) or as the database writes it.
    pub data_type: String,
    pub nullable: bool,
    pub default: Option<String>,
    /// Filled by the database: a serial's sequence, an identity, SQLite's `AUTOINCREMENT`.
    pub auto: bool,
    /// A generated column's expression (`None` when the side can't say it), and whether it's stored.
    pub generated: Option<(Option<String>, bool)>,
}

/// A primary key, a unique key or index, or another index.
#[derive(Debug)]
pub struct Index {
    pub table: String,
    /// `primary-key`, `unique` or `index`.
    pub kind: &'static str,
    pub name: Option<String>,
    /// Each column, and its order ([`crate::expressions::order`]): ` desc`, ` nulls first`, or nothing.
    pub columns: Vec<(String, String)>,
    /// An expression index's column list, as one expression.
    pub expression: Option<String>,
    pub predicate: Option<String>,
    /// Its access method when it isn't the default (B-tree).
    pub using: Option<String>,
    pub nulls_not_distinct: bool,
}

#[derive(Debug)]
pub struct Check {
    pub table: String,
    pub name: Option<String>,
    pub expression: String,
    pub not_valid: bool,
}

#[derive(Debug)]
pub struct ForeignKey {
    pub table: String,
    pub name: Option<String>,
    pub columns: Vec<String>,
    pub target: String,
    pub references: Vec<String>,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
    pub not_valid: bool,
}

#[derive(Debug)]
pub struct Enum {
    pub name: String,
    pub values: Vec<String>,
}

/// `yes` for a flag that holds.
const YES: &str = "yes";

fn names(names: &[String], engine: Engine) -> String {
    names.iter().map(|name| identifier(name, engine)).collect::<Vec<_>>().join(", ")
}

impl Shape {
    /// The column types of `table`, which its expressions are read against ([`canonical`]).
    fn types(&self, table: &str, engine: Engine) -> Types {
        self.tables
            .iter()
            .filter(|candidate| candidate.name == table)
            .flat_map(|candidate| &candidate.columns)
            .map(|column| (identifier(&column.name, engine), column.data_type.clone()))
            .collect()
    }

    /// The facts this schema states, in `engine`; its items in the order of `reference`'s, the other side's, where two
    /// share a path ([`align`]).
    pub fn facts(&self, engine: Engine, reference: Option<&Shape>) -> Facts {
        let mut facts = Facts::default();
        for item in &self.enums {
            // The labels as a JSON array: `a, b` and `a`, `b` are two enums.
            let labels = serde_json::to_string(&item.values).unwrap_or_default();
            facts.set(format!("enum {}", qualified(&item.name, engine)), labels);
        }
        for table in &self.tables {
            let name = qualified(&table.name, engine);
            facts.set(name.clone(), table.kind);
            if table.kind != "table" {
                continue;
            }
            let columns: Vec<String> = table.columns.iter().map(|column| column.name.clone()).collect();
            facts.set(format!("{name} / columns"), names(&columns, engine));
            let types = self.types(&table.name, engine);
            for column in &table.columns {
                let data_type = match engine {
                    Engine::Postgres => postgres_type(&column.data_type),
                    Engine::Sqlite => spelled(&column.data_type),
                };
                let at = facts.set(format!("{name} / column {}", identifier(&column.name, engine)), data_type);
                facts.set(format!("{at} / nullable"), if column.nullable { YES } else { "no" });
                if let Some(default) = &column.default {
                    facts.set(format!("{at} / default"), canonical_default(default, engine, &column.data_type));
                }
                if column.auto {
                    facts.set(format!("{at} / auto"), YES);
                }
                if let Some((generated, stored)) = &column.generated {
                    let how = if *stored { "stored" } else { "virtual" };
                    let value = generated
                        .as_deref()
                        .map_or_else(|| how.to_owned(), |e| format!("{} {how}", canonical(e, engine, &types)));
                    facts.set(format!("{at} / generated"), value);
                }
            }
        }
        let mut items = self.items(engine);
        if let Some(reference) = reference {
            items = align(items, &reference.items(engine), engine);
        }
        for item in items {
            let path = facts.set(item.path, item.value);
            if let Some(name) = &item.name {
                facts.set(format!("{path}{NAME}"), identifier(name, engine));
            }
            for (part, value) in item.parts {
                facts.set(format!("{path} / {part}"), value);
            }
        }
        facts
    }

    /// Its keys, indexes, checks and foreign keys, each at its path.
    fn items(&self, engine: Engine) -> Vec<Item> {
        let mut items = Vec::new();
        for index in &self.indexes {
            let types = self.types(&index.table, engine);
            let covers = match &index.expression {
                Some(text) => format!("({})", canonical_list(text, engine, &types)),
                None => index
                    .columns
                    .iter()
                    .map(|(column, order)| format!("{}{order}", identifier(column, engine)))
                    .collect::<Vec<_>>()
                    .join(", "),
            };
            let table = qualified(&index.table, engine);
            let mut path = match index.kind {
                "primary-key" => format!("{table} / primary key"),
                kind => format!("{table} / {kind} ({covers})"),
            };
            if let Some(predicate) = &index.predicate {
                path = format!("{path} where {}", canonical(predicate, engine, &types));
            }
            // A primary key is its columns; their order is its index's, which a rowid key has none of.
            let value = match index.kind {
                "primary-key" => names(&index.columns.iter().map(|(column, _)| column.clone()).collect::<Vec<_>>(), engine),
                kind => kind.to_owned(),
            };
            let mut parts = Vec::new();
            if let Some(using) = &index.using {
                parts.push(("using", using.to_lowercase()));
            }
            if index.nulls_not_distinct {
                parts.push(("nulls not distinct", YES.to_owned()));
            }
            items.push(Item {
                path,
                value,
                name: index.name.clone(),
                parts,
            });
        }
        for check in &self.checks {
            items.push(Item {
                path: format!(
                    "{} / check {}",
                    qualified(&check.table, engine),
                    canonical(&check.expression, engine, &self.types(&check.table, engine))
                ),
                value: "check".to_owned(),
                name: check.name.clone(),
                parts: if check.not_valid {
                    vec![("not valid", YES.to_owned())]
                } else {
                    vec![]
                },
            });
        }
        for key in &self.foreign_keys {
            let mut parts = vec![
                ("on delete", action(key.on_delete.as_deref())),
                ("on update", action(key.on_update.as_deref())),
            ];
            if key.not_valid {
                parts.push(("not valid", YES.to_owned()));
            }
            items.push(Item {
                path: format!(
                    "{} / foreign key ({}) references {} ({})",
                    qualified(&key.table, engine),
                    names(&key.columns, engine),
                    qualified(&key.target, engine),
                    names(&key.references, engine)
                ),
                value: "foreign key".to_owned(),
                name: key.name.clone(),
                parts,
            });
        }
        items
    }
}

/// A key, index, check or foreign key, before it's set: its path, its value, its name and its other parts.
struct Item {
    path: String,
    value: String,
    name: Option<String>,
    parts: Vec<(&'static str, String)>,
}

/// `items` in the order of the `reference` side's items at the same path: two items can share a path (an inline
/// `UNIQUE` and a unique index on the same column), and the second takes `<path>#2`, so each side's must be in the
/// same order. An item the reference names goes where the reference has it, then one alike in its value and parts
/// where the reference has that; the others fill the remaining places in their own order.
fn align(items: Vec<Item>, reference: &[Item], engine: Engine) -> Vec<Item> {
    let mut groups: Vec<(String, Vec<Item>)> = Vec::new();
    for item in items {
        match groups.iter_mut().find(|(path, _)| *path == item.path) {
            Some((_, group)) => group.push(item),
            None => groups.push((item.path.clone(), vec![item])),
        }
    }
    let mut aligned = Vec::new();
    for (path, group) in groups {
        let references: Vec<&Item> = reference.iter().filter(|item| item.path == path).collect();
        let mut rest: Vec<Option<Item>> = group.into_iter().map(Some).collect();
        let mut take = |matches: &dyn Fn(&Item) -> bool| {
            let at = rest.iter().position(|item| item.as_ref().is_some_and(matches))?;
            rest[at].take()
        };
        let mut placed: Vec<Option<Item>> = references
            .iter()
            .map(|reference| {
                let name = reference.name.as_deref().map(|name| identifier(name, engine));
                take(&|item| name.is_some() && item.name.as_deref().map(|name| identifier(name, engine)) == name)
            })
            .collect();
        // Then one alike in its value and parts (`on delete cascade`, say), so two unnamed items in a different
        // order don't read as two that changed.
        for (slot, reference) in placed.iter_mut().zip(&references) {
            if slot.is_none() {
                *slot = take(&|item| item.value == reference.value && item.parts == reference.parts);
            }
        }
        let mut rest = rest.into_iter().flatten();
        for slot in &mut placed {
            if slot.is_none() {
                *slot = rest.next();
            }
        }
        aligned.extend(placed.into_iter().flatten().chain(rest));
    }
    aligned
}

/// Where the model's `model` and a database's `database` differ, in `engine`.
pub fn compare(model: &Shape, database: &Shape, engine: Engine) -> Vec<crate::facts::Divergence> {
    crate::facts::diff(&model.facts(engine, None), &database.facts(engine, Some(model)))
}
