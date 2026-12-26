//! Indexes, foreign keys and the other table constraints, wherever a statement declares them, and their drops and
//! renames.

use super::Applier;
use super::options::ByColumn;
use super::tables::primary;
use crate::dialect::Dialect;
use crate::schema::{Constraint, ForeignKey, Table, same};
use crate::values::{action, deferrable, object};
use serde_json::{Map, Value, json};
use sqlparser::ast::{Expr, ForeignKeyConstraint, Ident, IndexColumn, IndexType, NullsDistinctOption, OrderBySort, TableConstraint};
use sqlparser::keywords::Keyword;

/// What a table constraint declares: the table's primary key, another key, index or check, or a foreign key.
pub(super) enum Declaration {
    PrimaryKey(Constraint),
    Constraint(Constraint),
    ForeignKey(ForeignKey),
}

/// A key's or index's column by its name, and the collation it compares in, when it names one: `email`,
/// `email COLLATE NOCASE`.
fn named(expr: &Expr) -> Option<(&Ident, Option<String>)> {
    match expr {
        Expr::Identifier(ident) => Some((ident, None)),
        Expr::Collate { expr, collation } => match &**expr {
            Expr::Identifier(ident) => Some((ident, Some(crate::values::joined(collation)))),
            _ => None,
        },
        _ => None,
    }
}

/// A column's order, when it isn't ascending with the dialect's default for NULLs: `desc`, `NULLS FIRST`,
/// `DESC NULLS LAST`.
fn order(column: &IndexColumn) -> Option<String> {
    let options = &column.column.options;
    let nulls = options.nulls_first.map(|first| if first { "NULLS FIRST" } else { "NULLS LAST" });
    let desc = matches!(options.sort, Some(OrderBySort::Desc));
    match nulls {
        None if desc => Some("desc".to_owned()),
        None => None,
        Some(nulls) if desc => Some(format!("DESC {nulls}")),
        Some(nulls) => Some(nulls.to_owned()),
    }
}

/// Whether a name is in `names` more than once, in any case when `case_insensitive`.
fn repeats(names: &[String], case_insensitive: bool) -> bool {
    names
        .iter()
        .enumerate()
        .any(|(at, name)| names[..at].iter().any(|other| same(other, name, case_insensitive)))
}

/// Adds what `declaration` declares to `table`, the foreign key to `foreign_keys`. A primary key makes its columns
/// NOT NULL, but in SQLite (see `tables::sqlite_keys`), and replaces the table's other one.
pub(super) fn declare(table: &mut Table, foreign_keys: &mut Vec<ForeignKey>, declaration: Declaration, dialect: Dialect) {
    match declaration {
        Declaration::PrimaryKey(key) => {
            let case_insensitive = table.case_insensitive;
            let keyed = |name: &str| key.columns.iter().any(|c| same(c, name, case_insensitive));
            for column in table.columns.iter_mut().filter(|c| keyed(&c.name)) {
                column.primary_key = true;
                if dialect != Dialect::Sqlite {
                    column.nullable = false;
                }
            }
            table.constraints.retain(|c| c.kind != "primary-key");
            table.constraints.insert(0, key);
        }
        Declaration::Constraint(constraint) => table.constraints.push(constraint),
        Declaration::ForeignKey(key) => foreign_keys.push(key),
    }
}

impl<'x, 's, 'a> Applier<'x, 's, 'a> {
    /// A column list's columns, or its expression, with each column's `order`, `collation`, `opclass` and `length`, by
    /// column. A column listed twice with collations is an expression too, as SQLite reads it.
    pub(super) fn index_columns(&self, columns: &[IndexColumn], open: Option<usize>) -> (Vec<String>, Map<String, Value>) {
        let case_insensitive = self.dialect.case_insensitive_columns();
        match self.key_columns(columns) {
            Some((names, data)) if !(data.contains_key("collation") && repeats(&names, case_insensitive)) => (names, data),
            _ => self.index_expression(columns, open),
        }
    }

    /// A column list's columns, each as often as it's listed, with each column's `order`, `collation`, `opclass` and
    /// `length`, by column (each occurrence's, for a column listed more than once); `None` when a part of it names no
    /// column.
    fn key_columns(&self, columns: &[IndexColumn]) -> Option<(Vec<String>, Map<String, Value>)> {
        let mut names = Vec::new();
        let (mut orders, mut collations, mut opclasses, mut lengths) = Default::default();
        for column in columns {
            let (name, collation, length) = match (named(&column.column.expr), &column.column.expr) {
                (Some((ident, collation)), _) => (ident.value.clone(), collation.map(|c| json!(c)), None),
                // MySQL's prefix index: `name(20)`.
                (None, Expr::Function(function)) if self.dialect == Dialect::Mysql => {
                    let arguments = function.args.to_string();
                    let length = arguments.trim_matches(['(', ')']).parse::<i64>().ok()?;
                    (object(&function.name), None, Some(json!(length)))
                }
                _ => return None,
            };
            let opclass = column.operator_class.as_ref().map(|opclass| json!(object(opclass)));
            ByColumn::push(&mut orders, &name, order(column).map(|order| json!(order)));
            ByColumn::push(&mut collations, &name, collation);
            ByColumn::push(&mut opclasses, &name, opclass);
            ByColumn::push(&mut lengths, &name, length);
            names.push(name);
        }
        let case_insensitive = self.dialect.case_insensitive_columns();
        let mut data = Map::new();
        for (key, values) in [
            ("order", orders),
            ("collation", collations),
            ("opclass", opclasses),
            ("length", lengths),
        ] {
            let values = values.into_map(case_insensitive);
            if !values.is_empty() {
                data.insert(key.into(), Value::Object(values));
            }
        }
        Some((names, data))
    }

    /// An expression index: the text inside its column list, as written.
    fn index_expression(&self, columns: &[IndexColumn], open: Option<usize>) -> (Vec<String>, Map<String, Value>) {
        let expression = open
            .and_then(|open| self.tokens().inside(open, false))
            .unwrap_or_else(|| columns.iter().map(ToString::to_string).collect::<Vec<_>>().join(", "));
        (vec![], Map::from_iter([("expression".to_owned(), json!(expression))]))
    }

    /// The foreign key `key` declares from the columns `columns` of `table`, on `line`.
    pub(super) fn foreign_key(
        &self,
        table: &str,
        key: &ForeignKeyConstraint,
        columns: Vec<String>,
        line: usize,
        not_valid: bool,
    ) -> ForeignKey {
        let mut data = Map::new();
        if not_valid {
            data.insert("notValid".into(), json!(true));
        }
        deferrable(key.characteristics.as_ref(), &mut data);
        ForeignKey {
            name: key.name.as_ref().map(|name| name.value.clone()),
            from: table.to_owned(),
            to: self.name(&key.foreign_table),
            columns,
            // Without columns, the referenced table's primary key, which `Schema::finish` fills in.
            references: key.referred_columns.iter().map(|c| c.value.clone()).collect(),
            on_delete: key.on_delete.as_ref().map(action),
            on_update: key.on_update.as_ref().map(action),
            origin: self.origin(line),
            data,
        }
    }

    /// What a table constraint of `CREATE TABLE` or `ALTER TABLE ... ADD` on `table` declares, whose text is `item` of
    /// the statement's tokens; `None` when it isn't read. It changes nothing: [`declare`] adds it.
    pub(super) fn constraint(
        &self,
        table: &str,
        constraint: &TableConstraint,
        item: Option<(usize, usize)>,
        not_valid: bool,
        line: usize,
    ) -> Option<Declaration> {
        let tokens = self.tokens();
        // The text inside the parentheses after a keyword of the item.
        let inside = |keyword: Keyword, unwrap: bool| {
            let (start, end) = item?;
            let at = tokens.find_keyword(start, end, keyword)?;
            tokens.inside(tokens.open(at, end)?, unwrap)
        };
        let open = |keyword: Keyword| {
            let (start, end) = item?;
            tokens.open(tokens.find_keyword(start, end, keyword)?, end)
        };
        let origin = self.origin(line);
        let mut data = Map::new();
        let (kind, name, columns) = match constraint {
            TableConstraint::PrimaryKey(key) => {
                // As listed, a column listed twice twice: SQLite's rowid and a foreign key to the table follow every
                // occurrence. It's drawn once (`model::draw`).
                let (columns, data) = self.key_columns(&key.columns)?;
                let mut key_constraint = primary(columns, origin);
                key_constraint.name = key.name.as_ref().map(|name| name.value.clone());
                key_constraint.data = data;
                return Some(Declaration::PrimaryKey(key_constraint));
            }
            TableConstraint::ForeignKey(key) => {
                let columns = key.columns.iter().map(|c| c.value.clone()).collect();
                return Some(Declaration::ForeignKey(self.foreign_key(table, key, columns, line, not_valid)));
            }
            TableConstraint::Unique(unique) => {
                let (columns, options) = self.index_columns(&unique.columns, open(Keyword::UNIQUE));
                data = options;
                deferrable(unique.characteristics.as_ref(), &mut data);
                if matches!(unique.nulls_distinct, NullsDistinctOption::NotDistinct) {
                    data.insert("nullsNotDistinct".into(), json!(true));
                }
                ("unique", unique.name.as_ref().or(unique.index_name.as_ref()), columns)
            }
            TableConstraint::Index(index) => {
                let (columns, options) = self.index_columns(&index.columns, item.and_then(|(s, e)| tokens.open(s, e)));
                data = options;
                if let Some(using) = index.index_type.as_ref().filter(|t| !matches!(t, IndexType::BTree)) {
                    data.insert("using".into(), json!(using.to_string().to_ascii_lowercase()));
                }
                ("index", index.name.as_ref(), columns)
            }
            TableConstraint::FulltextOrSpatial(index) => {
                let (columns, options) = self.index_columns(&index.columns, item.and_then(|(s, e)| tokens.open(s, e)));
                data = options;
                let kind = if index.fulltext { "fulltext" } else { "spatial" };
                data.insert("indexType".into(), json!(kind));
                ("index", index.opt_index_name.as_ref(), columns)
            }
            TableConstraint::Check(check) => {
                let nested = matches!(*check.expr, Expr::Nested(_));
                let expression = inside(Keyword::CHECK, nested).unwrap_or_else(|| check.expr.to_string());
                data.insert("expression".into(), json!(expression));
                if not_valid {
                    data.insert("notValid".into(), json!(true));
                }
                ("check", check.name.as_ref(), vec![])
            }
            TableConstraint::Exclude(exclude) => {
                let expression = inside(Keyword::EXCLUDE, false)
                    .unwrap_or_else(|| exclude.elements.iter().map(ToString::to_string).collect::<Vec<_>>().join(", "));
                data.insert("expression".into(), json!(expression));
                if let Some(using) = &exclude.index_method {
                    data.insert("using".into(), json!(using.value.to_ascii_lowercase()));
                }
                if let Some(predicate) = exclude.where_clause.as_ref().and_then(|_| inside(Keyword::WHERE, false)) {
                    data.insert("where".into(), json!(predicate));
                }
                deferrable(exclude.characteristics.as_ref(), &mut data);
                ("exclusion", exclude.name.as_ref(), vec![])
            }
            _ => return None,
        };
        Some(Declaration::Constraint(Constraint {
            kind,
            name: name.map(|name| name.value.clone()),
            columns,
            origin,
            data,
        }))
    }

    /// `ALTER TABLE <table> ADD <constraint>`: whether it was read.
    pub(super) fn add_constraint(
        &mut self,
        table: &str,
        constraint: &TableConstraint,
        item: Option<(usize, usize)>,
        not_valid: bool,
        line: usize,
    ) -> bool {
        let Some(mut declaration) = self.constraint(table, constraint, item, not_valid, line) else {
            return false;
        };
        if let Declaration::ForeignKey(key) = &mut declaration {
            self.bind_reference(key);
        } else if let Declaration::PrimaryKey(key) = &mut declaration {
            self.name_primary(table, key, &[]);
        }
        let (dialect, schema) = (self.dialect, &mut *self.schema);
        let Some(at) = schema.find(table) else { return false };
        let target = &mut schema.tables[at];
        let later_primary = dialect == Dialect::Postgres && matches!(declaration, Declaration::PrimaryKey(_));
        declare(target, &mut schema.foreign_keys, declaration, dialect);
        // CREATE TABLE installs its primary index first. ALTER adds it after existing indexes.
        if later_primary {
            target.constraints.rotate_left(1);
        }
        true
    }
}
