//! The schema so far: the tables, views, keys, indexes, enums and extensions the statements applied declare, each with
//! where it was declared. [`crate::apply`] changes it a statement at a time; [`crate::model`] draws it.

use crate::constants::MAX_LISTED_SKIPPED;
use crate::script::Statement;
use serde_json::{Map, Value};
use sqlparser::ast::{DataType, Expr};
use std::collections::BTreeMap;

// Reserved keys used only while applying statements. Finalized schemas and projections omit them.
pub(crate) const STANDALONE_UNIQUE_INDEX: &str = "\0sql-ddl:standalone-unique-index";

pub(crate) fn clear_replay_data(data: &mut Map<String, Value>) {
    data.retain(|key, _| !key.starts_with("\0sql-ddl:"));
}

/// Where something was declared: the file and the line.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Origin {
    pub source: String,
    pub line: usize,
}

impl Origin {
    pub fn new(source: &str, line: usize) -> Self {
        Origin {
            source: source.to_owned(),
            line,
        }
    }
}

/// A column's default: its expression, its text as the file writes it, and the name of the constraint that declares
/// it, when one does (SQL Server's `CONSTRAINT DF_... DEFAULT`).
#[derive(Clone, Debug, PartialEq)]
pub struct Default {
    pub expr: Expr,
    pub text: String,
    pub name: Option<String>,
}

/// How the database fills a column it isn't given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Identity {
    /// A sequence's next value: PostgreSQL's `serial` and `DEFAULT nextval(...)`.
    Sequence,
    /// `GENERATED ... AS IDENTITY`.
    Identity,
    /// MySQL's `AUTO_INCREMENT` and SQLite's `AUTOINCREMENT`.
    AutoIncrement,
}

/// A generated column's expression, as written, and whether it is stored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Generated {
    pub expression: String,
    pub stored: bool,
}

#[derive(Clone, Debug)]
pub struct Column {
    pub name: String,
    pub origin: Origin,
    /// Its type, as the parser reads it.
    pub data_type: DataType,
    /// Where its type was last set, when a statement after the one that declared it changed it (`ALTER COLUMN ...
    /// TYPE`, MySQL's `MODIFY` and `CHANGE`).
    pub retyped: Option<Origin>,
    pub nullable: bool,
    pub primary_key: bool,
    pub default: Option<Default>,
    pub identity: Option<Identity>,
    pub generated: Option<Generated>,
    /// `comment` and `collation`, and whatever a stage adds.
    pub options: Map<String, Value>,
    /// The comments beside it in its table's list: on the lines above it, and after it on its own line.
    pub comments: Vec<String>,
}

impl Column {
    /// Where its current type was set: where it was last changed, else where the column was declared.
    pub fn type_origin(&self) -> &Origin {
        self.retyped.as_ref().unwrap_or(&self.origin)
    }
}

/// A key, index or check: `primary-key`, `unique`, `index`, `check` or `exclusion`.
#[derive(Clone, Debug)]
pub struct Constraint {
    pub kind: &'static str,
    pub name: Option<String>,
    pub columns: Vec<String>,
    pub origin: Origin,
    /// `expression`, `where`, `using`, `include`, `notValid`, `deferrable`, `nullsNotDistinct`, `indexType`, and
    /// `order`, `collation`, `opclass` and `length`, each by column.
    pub data: Map<String, Value>,
}

impl Constraint {
    pub(crate) fn standalone_index(&self) -> bool {
        self.kind == "index" || self.data.contains_key(STANDALONE_UNIQUE_INDEX)
    }

    /// Renames its column `from` to `to`, in its columns and its options by column ([`BY_COLUMN`]).
    pub fn rename_column(&mut self, from: &str, to: &str, case_insensitive: bool) {
        let renamed = |name: String| if same(&name, from, case_insensitive) { to.to_owned() } else { name };
        self.columns = std::mem::take(&mut self.columns).into_iter().map(renamed).collect();
        for key in BY_COLUMN {
            if let Some(options) = self.data.get_mut(key).and_then(Value::as_object_mut) {
                *options = std::mem::take(options).into_iter().map(|(name, v)| (renamed(name), v)).collect();
            }
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Table {
    pub name: String,
    pub origin: Origin,
    pub view: bool,
    pub columns: Vec<Column>,
    pub constraints: Vec<Constraint>,
    /// `comment`, `charset`, `collation`, `temporary`, `unlogged`, `withoutRowid` and `strict`, or a view's `definition`
    /// and `materialized`.
    pub data: Map<String, Value>,
    /// The table's other options, as written: `ENGINE=InnoDB`.
    pub settings: Vec<String>,
    /// The comments on the lines above the statement that created it.
    pub comments: Vec<String>,
    /// Whether its column and constraint names match whatever their case, as MySQL's, SQL Server's and SQLite's do.
    pub case_insensitive: bool,
}

/// Whether two names are the same, in any case when `case_insensitive`.
pub fn same(a: &str, b: &str, case_insensitive: bool) -> bool {
    a == b || case_insensitive && a.eq_ignore_ascii_case(b)
}

/// The options of a key's or index's data that are by column, each keyed by its column's name.
pub const BY_COLUMN: [&str; 4] = ["order", "collation", "opclass", "length"];

/// `names`, columns of `table`, each as the table declares it.
fn declared(table: &Table, names: &mut [String]) {
    for name in names {
        if let Some(column) = table.column(name) {
            name.clone_from(&column.name);
        }
    }
}

impl Table {
    /// Whether `a` and `b` name the same column or constraint of it.
    pub fn same(&self, a: &str, b: &str) -> bool {
        same(a, b, self.case_insensitive)
    }

    pub fn column(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|c| self.same(&c.name, name))
    }

    pub fn column_mut(&mut self, name: &str) -> Option<&mut Column> {
        let case_insensitive = self.case_insensitive;
        self.columns.iter_mut().find(|c| same(&c.name, name, case_insensitive))
    }

    /// Its constraint or index named `name`: constraint names are scoped to their table.
    pub fn constraint_mut(&mut self, name: &str) -> Option<&mut Constraint> {
        let case_insensitive = self.case_insensitive;
        self.constraints
            .iter_mut()
            .find(|c| c.name.as_deref().is_some_and(|n| same(n, name, case_insensitive)))
    }

    /// The columns of its primary key, if it has one.
    pub fn primary_key(&self) -> Option<&Constraint> {
        self.constraints.iter().find(|c| c.kind == "primary-key")
    }
}

#[derive(Clone, Debug)]
pub struct ForeignKey {
    pub name: Option<String>,
    pub from: String,
    pub to: String,
    pub columns: Vec<String>,
    /// The referenced columns; empty until [`Schema::finish`] when the key names none (the referenced table's primary
    /// key), and still empty when the referenced table isn't known.
    pub references: Vec<String>,
    pub on_delete: Option<&'static str>,
    pub on_update: Option<&'static str>,
    pub origin: Origin,
    /// `notValid` and `deferrable`.
    pub data: Map<String, Value>,
}

/// An enum type, an extension or a sequence.
#[derive(Clone, Debug)]
pub struct Named {
    pub name: String,
    pub origin: Origin,
    /// An enum's `values`.
    pub data: Map<String, Value>,
}

/// A statement that wasn't applied: where it is, its first line and its kind.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Skipped {
    pub origin: Origin,
    pub text: String,
    pub kind: String,
}

/// The kinds of statement that define a table's shape: one of them not read leaves a table missing or wrong, so it's
/// listed, and reported, before statements of other kinds.
pub const TABLE_KINDS: [&str; 2] = ["CREATE TABLE", "ALTER TABLE"];

/// Whether a statement of `kind` defines a table's shape ([`TABLE_KINDS`]).
pub fn defines_table(kind: &str) -> bool {
    TABLE_KINDS.contains(&kind)
}

#[derive(Debug, Default)]
pub struct Schema {
    pub tables: Vec<Table>,
    pub foreign_keys: Vec<ForeignKey>,
    pub enums: Vec<Named>,
    pub extensions: Vec<Named>,
    pub sequences: Vec<Named>,
    /// Statements not applied, in the order they were read, up to [`MAX_LISTED_SKIPPED`]; past it, one that
    /// [`defines_table`] takes the place of the last listed that doesn't.
    pub skipped: Vec<Skipped>,
    /// How many statements weren't applied, listed or not, and of each kind.
    pub skipped_count: usize,
    pub skipped_kinds: BTreeMap<String, usize>,
    /// What applying left in doubt: a table created again, a column dropped that doesn't exist.
    pub notes: Vec<String>,
    /// Whether table names match whatever their case, as SQL Server's and SQLite's do; the tables it creates match
    /// their columns' and constraints' names so too.
    pub case_insensitive: bool,
}

impl Schema {
    /// Whether `a` and `b` name the same table.
    pub fn same(&self, a: &str, b: &str) -> bool {
        same(a, b, self.case_insensitive)
    }

    pub fn find(&self, name: &str) -> Option<usize> {
        self.tables.iter().position(|t| self.same(&t.name, name))
    }

    pub fn table(&self, name: &str) -> Option<&Table> {
        self.find(name).map(|at| &self.tables[at])
    }

    pub fn table_mut(&mut self, name: &str) -> Option<&mut Table> {
        self.find(name).map(|at| &mut self.tables[at])
    }

    /// Lists `statement`, of the file `source`, as not applied, by its kind and the start of its text
    /// ([`Statement::preview`]).
    pub fn skip(&mut self, statement: &Statement, source: &str) {
        let skipped = Skipped {
            origin: Origin::new(source, statement.line()),
            text: statement.preview(),
            kind: statement.kind(),
        };
        self.record(skipped, MAX_LISTED_SKIPPED);
    }

    /// Counts `skipped`, and lists it while fewer than `limit` are listed; past `limit`, one that [`defines_table`]
    /// takes the place of the last listed that doesn't, so a missing table is never crowded out by procedures.
    pub fn record(&mut self, skipped: Skipped, limit: usize) {
        self.skipped_count += 1;
        *self.skipped_kinds.entry(skipped.kind.clone()).or_default() += 1;
        if self.skipped.len() < limit {
            self.skipped.push(skipped);
        } else if defines_table(&skipped.kind)
            && let Some(other) = self.skipped.iter().rposition(|listed| !defines_table(&listed.kind))
        {
            self.skipped.remove(other);
            self.skipped.push(skipped);
        }
    }

    /// Once every statement is applied (a key may reference a table declared after it): fills in each foreign key that
    /// names no columns with its referenced table's primary key, and names each table and column a key, index or
    /// foreign key refers to as it was declared, as a database that matches names in any case finds them: `users(id)`
    /// is `Users(Id)` when that's how they were created.
    pub fn finish(&mut self) {
        let (tables, case_insensitive) = (&self.tables, self.case_insensitive);
        let table = |name: &str| tables.iter().find(|t| same(&t.name, name, case_insensitive));
        for key in &mut self.foreign_keys {
            clear_replay_data(&mut key.data);
            if let Some(from) = table(&key.from) {
                key.from.clone_from(&from.name);
                declared(from, &mut key.columns);
            }
            let Some(target) = table(&key.to) else { continue };
            key.to.clone_from(&target.name);
            if key.references.is_empty()
                && let Some(primary) = target.primary_key()
            {
                key.references = primary.columns.clone();
            }
            declared(target, &mut key.references);
        }
        for table in &mut self.tables {
            clear_replay_data(&mut table.data);
            // PostgreSQL needs creation order to bind foreign keys during replay. Consumers
            // such as Rails expect the primary key first, with every other constraint in order.
            if let Some(at) = table.constraints.iter().position(|c| c.kind == "primary-key") {
                table.constraints[..=at].rotate_right(1);
            }
            let Table {
                columns,
                constraints,
                case_insensitive,
                ..
            } = table;
            let spelled = |name: &str| {
                let column = columns.iter().find(|c| same(&c.name, name, *case_insensitive));
                column.map_or_else(|| name.to_owned(), |c| c.name.clone())
            };
            for constraint in constraints {
                clear_replay_data(&mut constraint.data);
                for name in &mut constraint.columns {
                    *name = spelled(name);
                }
                for key in BY_COLUMN {
                    if let Some(options) = constraint.data.get_mut(key).and_then(Value::as_object_mut) {
                        *options = std::mem::take(options).into_iter().map(|(name, v)| (spelled(&name), v)).collect();
                    }
                }
            }
        }
    }

    /// Fills in the foreign keys to `table` that name no columns with its primary key as it is now, before a change to
    /// it: one that drops a key column must see the keys that depend on it.
    pub fn resolve_references(&mut self, table: &str) {
        let Some(primary) = self.table(table).and_then(Table::primary_key).map(|p| p.columns.clone()) else {
            return;
        };
        let case_insensitive = self.case_insensitive;
        for key in self.foreign_keys.iter_mut() {
            if key.references.is_empty() && same(&key.to, table, case_insensitive) {
                key.references.clone_from(&primary);
            }
        }
    }

    /// The note that says how many statements weren't applied, of which kinds, those that [`defines_table`] first:
    /// `3 statements aren't read (1 ALTER TABLE, 2 CREATE FUNCTION); metadata.skipped lists each.`
    pub fn unread(&self) -> Option<String> {
        if self.skipped_count == 0 {
            return None;
        }
        let (tables, others): (Vec<_>, Vec<_>) = self.skipped_kinds.iter().partition(|(kind, _)| defines_table(kind));
        let kinds: Vec<String> = tables
            .into_iter()
            .chain(others)
            .map(|(kind, count)| format!("{count} {kind}"))
            .collect();
        let count = self.skipped_count;
        let statements = if count == 1 { "statement isn't" } else { "statements aren't" };
        Some(format!(
            "{count} {statements} read ({}); metadata.skipped lists each.",
            kinds.join(", ")
        ))
    }
}
