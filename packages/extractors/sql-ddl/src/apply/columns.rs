//! Columns: those a `CREATE TABLE` or `ALTER TABLE ... ADD` declares, their options, and the changes `ALTER TABLE`
//! makes to them.

use super::Applier;
use super::tables::primary;
use crate::dialect::Dialect;
use crate::schema::{Column, Constraint, Default, ForeignKey, Generated, Identity, Table};
use crate::values::{is_null, is_sequence, line_of, mentions};
use serde_json::{Map, Value, json};
use sqlparser::ast::{
    AlterColumnOperation, ColumnDef, ColumnOption, DataType, Expr, ForeignKeyConstraint, GeneratedAs, GeneratedExpressionMode, Ident,
    MySQLColumnPosition,
};
use sqlparser::keywords::Keyword;
use sqlparser::tokenizer::Token;

/// Sets a column's default: none for `NULL`, its sequence for a sequence's next value, else the expression and its
/// text. A default replaces a sequence's, and a sequence a default; an identity or auto-increment declared otherwise
/// stays.
pub(super) fn set_default(column: &mut Column, expr: &Expr, text: Option<String>, name: Option<String>) {
    let sequence = is_sequence(expr);
    if column.identity == Some(Identity::Sequence) && !sequence {
        column.identity = None;
    }
    if is_null(expr) {
        column.default = None;
    } else if sequence {
        column.default = None;
        column.identity = column.identity.or(Some(Identity::Sequence));
    } else {
        column.default = Some(Default {
            expr: expr.clone(),
            text: text.unwrap_or_else(|| expr.to_string()),
            name,
        });
    }
}

/// Drops a column's default, and the sequence a default filled it from.
fn drop_default(column: &mut Column) {
    column.default = None;
    if column.identity == Some(Identity::Sequence) {
        column.identity = None;
    }
}

/// Adds `column` to `table` where MySQL's `FIRST` or `AFTER` places it, else last.
fn place(table: &mut Table, column: Column, position: Option<&MySQLColumnPosition>) {
    let at = match position {
        Some(MySQLColumnPosition::First) => Some(0),
        Some(MySQLColumnPosition::After(after)) => table
            .columns
            .iter()
            .position(|c| table.same(&c.name, &after.value))
            .map(|at| at + 1),
        None => None,
    };
    match at {
        Some(at) => table.columns.insert(at, column),
        None => table.columns.push(column),
    }
}

/// What a column's options declare beside the column itself: its keys and checks, and the foreign keys it references.
#[derive(Default)]
pub(super) struct Declared {
    pub constraints: Vec<Constraint>,
    /// Each column's `REFERENCES`: the column, its line and the key.
    pub foreign_keys: Vec<(String, usize, ForeignKeyConstraint)>,
    /// The name a column's `CONSTRAINT <name> PRIMARY KEY` gives the table's primary key.
    pub primary_name: Option<String>,
}

impl Declared {
    /// Its keys, indexes and checks, and its foreign keys from `table`.
    pub(super) fn keys(self, applier: &Applier, table: &str) -> (Vec<Constraint>, Vec<ForeignKey>) {
        let foreign_keys = self
            .foreign_keys
            .into_iter()
            .map(|(column, line, key)| applier.foreign_key(table, &key, vec![column], line, false))
            .collect();
        (self.constraints, foreign_keys)
    }
}

impl<'x, 's, 'a> Applier<'x, 's, 'a> {
    /// A column `definition` declares, whose text is `item` of the statement's tokens. Its keys, checks and references
    /// are added to `declared`.
    pub(super) fn column(&self, definition: &ColumnDef, item: Option<(usize, usize)>, declared: &mut Declared) -> Column {
        let line = line_of(&definition.name, self.tokens().line());
        let mut column = Column {
            name: definition.name.value.clone(),
            origin: self.origin(line),
            data_type: definition.data_type.clone(),
            retyped: None,
            nullable: true,
            primary_key: false,
            default: None,
            identity: None,
            generated: None,
            options: Map::new(),
            comments: vec![],
        };
        let options: Vec<(Option<&Ident>, &ColumnOption)> = definition.options.iter().map(|o| (o.name.as_ref(), &o.option)).collect();
        self.column_options(&mut column, &options, item, declared);
        column
    }

    /// Applies a column's `options` to it, adding what they declare beside it to `declared`.
    pub(super) fn column_options(
        &self,
        column: &mut Column,
        options: &[(Option<&Ident>, &ColumnOption)],
        item: Option<(usize, usize)>,
        declared: &mut Declared,
    ) {
        let tokens = self.tokens();
        // The text after a keyword of the column's item, up to the next option.
        let after = |keyword: Keyword| {
            let (start, end) = item?;
            let at = tokens.find_keyword(start, end, keyword)?;
            Some((at, end))
        };
        for (option_name, option) in options {
            let name = option_name.map(|name| name.value.clone());
            match option {
                ColumnOption::Null => column.nullable = true,
                ColumnOption::NotNull => column.nullable = false,
                ColumnOption::Default(expr) => {
                    let text = after(Keyword::DEFAULT).map(|(at, end)| {
                        let stop = tokens
                            .find(at + 2, end, |token| {
                                matches!(token, Token::Word(word) if matches!(word.keyword,
                                    Keyword::NOT | Keyword::NULL | Keyword::CONSTRAINT | Keyword::CHECK | Keyword::PRIMARY
                                    | Keyword::UNIQUE | Keyword::REFERENCES | Keyword::GENERATED | Keyword::COLLATE
                                    | Keyword::COMMENT | Keyword::ON | Keyword::AUTO_INCREMENT | Keyword::AUTOINCREMENT
                                    | Keyword::CHARACTER | Keyword::INVISIBLE | Keyword::AFTER | Keyword::FIRST))
                            })
                            .unwrap_or(end);
                        tokens.text(at + 1, stop - 1)
                    });
                    set_default(column, expr, text, name);
                }
                ColumnOption::PrimaryKey(_) => {
                    column.primary_key = true;
                    // SQLite's key columns may hold NULL unless they're declared NOT NULL (see `sqlite_keys`).
                    if self.dialect != Dialect::Sqlite {
                        column.nullable = false;
                    }
                    declared.primary_name = name.or(declared.primary_name.take());
                }
                ColumnOption::Unique(_) => declared.constraints.push(Constraint {
                    kind: "unique",
                    name,
                    columns: vec![column.name.clone()],
                    origin: column.origin.clone(),
                    data: Map::new(),
                }),
                ColumnOption::ForeignKey(key) => {
                    let mut key = key.clone();
                    key.name = option_name.cloned().or(key.name);
                    declared.foreign_keys.push((column.name.clone(), column.origin.line, key));
                }
                ColumnOption::Check(check) => {
                    let nested = matches!(*check.expr, Expr::Nested(_));
                    let expression = after(Keyword::CHECK)
                        .and_then(|(at, end)| tokens.inside(tokens.open(at, end)?, nested))
                        .unwrap_or_else(|| check.expr.to_string());
                    declared.constraints.push(Constraint {
                        kind: "check",
                        name: name.or_else(|| check.name.as_ref().map(|name| name.value.clone())),
                        columns: vec![],
                        origin: column.origin.clone(),
                        data: Map::from_iter([("expression".to_owned(), json!(expression))]),
                    });
                }
                ColumnOption::Comment(comment) => {
                    column.options.insert("comment".into(), json!(comment));
                }
                ColumnOption::Collation(name) => {
                    column.options.insert("collation".into(), json!(crate::values::joined(name)));
                }
                ColumnOption::DialectSpecific(words)
                    if words.iter().any(|token| {
                        matches!(token, Token::Word(word) if matches!(word.keyword, Keyword::AUTO_INCREMENT | Keyword::AUTOINCREMENT))
                    }) =>
                {
                    column.identity = Some(Identity::AutoIncrement);
                }
                ColumnOption::Generated {
                    generation_expr: Some(expr),
                    generation_expr_mode,
                    generated_as,
                    ..
                } => {
                    let expression = after(Keyword::GENERATED)
                        .and_then(|(at, end)| tokens.inside(tokens.open(at, end)?, false))
                        .unwrap_or_else(|| expr.to_string());
                    let stored = *generation_expr_mode == Some(GeneratedExpressionMode::Stored) || *generated_as == GeneratedAs::ExpStored;
                    column.generated = Some(Generated { expression, stored });
                }
                ColumnOption::Generated { generation_expr: None, .. } | ColumnOption::Identity(_) => {
                    column.identity = Some(Identity::Identity);
                }
                _ => {}
            }
        }
    }

    pub(super) fn alter_column(&mut self, table: &str, name: &Ident, op: &AlterColumnOperation, item: Option<(usize, usize)>) -> bool {
        let tokens = self.tokens();
        let text = item.and_then(|(start, end)| {
            let at = tokens.find_keyword(start, end, Keyword::DEFAULT)?;
            Some(tokens.text(at + 1, end - 1))
        });
        let at = self.origin(line_of(name, tokens.line()));
        let Some(column) = self.schema.table_mut(table).and_then(|t| t.column_mut(&name.value)) else {
            return false;
        };
        match op {
            AlterColumnOperation::SetDefault { value } => set_default(column, value, text, None),
            AlterColumnOperation::DropDefault => drop_default(column),
            AlterColumnOperation::SetNotNull => column.nullable = false,
            AlterColumnOperation::DropNotNull => column.nullable = true,
            AlterColumnOperation::SetDataType { data_type, .. } => {
                column.data_type = data_type.clone();
                column.retyped = Some(at);
            }
            AlterColumnOperation::AddGenerated { .. } => column.identity = Some(Identity::Identity),
            _ => return false,
        }
        true
    }

    pub(super) fn add_column(
        &mut self,
        table: &str,
        definition: &ColumnDef,
        if_not_exists: bool,
        position: Option<&MySQLColumnPosition>,
        item: Option<(usize, usize)>,
    ) -> bool {
        if self.schema.table(table).and_then(|t| t.column(&definition.name.value)).is_some() {
            if !if_not_exists {
                let line = line_of(&definition.name, self.tokens().line());
                self.note(line, format!("adds column {table}.{}, which already exists", definition.name.value));
            }
            return true;
        }
        let mut declared = Declared::default();
        let column = self.column(definition, item, &mut declared);
        let (name, key, origin) = (column.name.clone(), column.primary_key, column.origin.clone());
        let primary_name = declared.primary_name.take();
        let (constraints, foreign_keys) = declared.keys(self, table);
        let primary_key = key.then(|| {
            let mut key = primary(vec![name], origin);
            key.name = primary_name;
            self.name_primary(table, &mut key, &[]);
            key
        });
        let Some(target) = self.schema.table_mut(table) else { return false };
        place(target, column, position);
        if let Some(key) = primary_key {
            target.constraints.retain(|c| c.kind != "primary-key");
            target.constraints.insert(0, key);
            super::tables::sqlite_keys(target, self.dialect);
        }
        target.constraints.extend(constraints);
        self.add_foreign_keys(foreign_keys);
        true
    }

    /// MySQL's `CHANGE` and `MODIFY`: the column `names.0` defined again, as `names.1`, with its new type and options.
    pub(super) fn redefine_column(
        &mut self,
        table: &str,
        (name, new_name): (&Ident, &Ident),
        data_type: &DataType,
        options: &[ColumnOption],
        position: Option<&MySQLColumnPosition>,
        item: Option<(usize, usize)>,
    ) -> bool {
        let from = name.value.as_str();
        let to = new_name.value.as_str();
        let Some(existing) = self.schema.table(table).and_then(|t| t.column(from)) else {
            return false;
        };
        let retyped = Some(self.origin(line_of(name, self.tokens().line())));
        // MySQL's `MODIFY` and `CHANGE` define the column again; Oracle's `MODIFY` changes only what it names.
        let mut column = match self.dialect {
            Dialect::Oracle => Column {
                data_type: data_type.clone(),
                retyped,
                ..existing.clone()
            },
            _ => Column {
                name: to.to_owned(),
                data_type: data_type.clone(),
                retyped,
                nullable: true,
                default: None,
                identity: None,
                generated: None,
                options: Map::new(),
                ..existing.clone()
            },
        };
        let mut declared = Declared::default();
        let options: Vec<(Option<&Ident>, &ColumnOption)> = options.iter().map(|option| (None, option)).collect();
        self.column_options(&mut column, &options, item, &mut declared);
        // The primary key stays, and its NOT NULL, when the new definition leaves it out.
        if column.primary_key {
            column.nullable = false;
        }
        if from != to {
            self.rename_column(table, name, new_name);
        }
        let (constraints, foreign_keys) = declared.keys(self, table);
        let Some(target) = self.schema.table_mut(table) else { return false };
        match position {
            Some(_) => {
                let case_insensitive = target.case_insensitive;
                target.columns.retain(|c| !crate::schema::same(&c.name, to, case_insensitive));
                place(target, column, position);
            }
            None => {
                if let Some(slot) = target.column_mut(to) {
                    *slot = column;
                }
            }
        }
        target.constraints.extend(constraints);
        self.add_foreign_keys(foreign_keys);
        true
    }

    pub(super) fn drop_column(&mut self, table: &str, name: &str, if_exists: bool, line: usize) -> bool {
        let mysql = self.dialect == Dialect::Mysql;
        self.resolve_before_column_change(table, Some(name));
        let Some(target) = self.schema.table_mut(table) else { return false };
        let case_insensitive = target.case_insensitive;
        let is = |column: &String| crate::schema::same(column, name, case_insensitive);
        let before = target.columns.len();
        target.columns.retain(|c| !is(&c.name));
        if target.columns.len() == before {
            if !if_exists {
                self.note(line, format!("drops column {table}.{name}, which doesn't exist"));
            }
            return true;
        }
        // MySQL takes the column out of each index, and drops an index left with none; the other databases drop every
        // index and constraint that depends on it, by its columns, its expression, its predicate or what it includes.
        if mysql {
            for constraint in &mut target.constraints {
                constraint.columns.retain(|c| !is(c));
            }
        }
        target.constraints.retain(|c| {
            let empty = c.columns.is_empty() && c.kind != "check" && !c.data.contains_key("expression");
            !empty && !c.columns.iter().any(is) && !depends(c, name)
        });
        let (table_name, ci_tables) = (table.to_owned(), self.schema.case_insensitive);
        self.schema.foreign_keys.retain(|key| {
            let from = crate::schema::same(&key.from, &table_name, ci_tables) && key.columns.iter().any(is);
            let to = crate::schema::same(&key.to, &table_name, ci_tables) && key.references.iter().any(is);
            !from && !to
        });
        true
    }

    pub(super) fn rename_column(&mut self, table: &str, old_name: &Ident, new_name: &Ident) -> bool {
        let (from, to) = (old_name.value.as_str(), new_name.value.as_str());
        let Some(column) = self.schema.table_mut(table).and_then(|t| t.column_mut(from)) else {
            return false;
        };
        column.name = to.to_owned();
        self.resolve_before_column_change(table, None);
        let Some(target) = self.schema.table_mut(table) else { return false };
        let case_insensitive = target.case_insensitive;
        let rename = |columns: &mut Vec<String>| {
            for column in columns.iter_mut().filter(|c| crate::schema::same(c, from, case_insensitive)) {
                *column = to.to_owned();
            }
        };
        for constraint in &mut target.constraints {
            constraint.rename_column(from, to, case_insensitive);
        }
        crate::expressions::rename(target, self.dialect, old_name, new_name);
        let ci_tables = self.schema.case_insensitive;
        for key in &mut self.schema.foreign_keys {
            if crate::schema::same(&key.from, table, ci_tables) {
                rename(&mut key.columns);
            }
            if crate::schema::same(&key.to, table, ci_tables) {
                rename(&mut key.references);
            }
        }
        true
    }
}

/// Whether a constraint's expression, predicate or included columns name the column `name`: one an expression index
/// or a check depends on goes with it.
fn depends(constraint: &Constraint, name: &str) -> bool {
    let text = |key: &str| {
        constraint
            .data
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|text| mentions(text, name))
    };
    let included = constraint.data.get("include").and_then(Value::as_array).is_some_and(|columns| {
        columns
            .iter()
            .filter_map(Value::as_str)
            .any(|column| column.eq_ignore_ascii_case(name))
    });
    text("expression") || text("where") || included
}
