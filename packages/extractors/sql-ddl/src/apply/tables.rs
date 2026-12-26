//! `CREATE TABLE`, the renames and `DROP TABLE`: tables and their columns.

use super::columns::Declared;
use super::constraints::declare;
use super::{Applier, constraint_item};
use crate::dialect::Dialect;
use crate::names::{qualify, split};
use crate::schema::{Constraint, Origin, Table, same};
use crate::script::Comment;
use serde_json::{Map, Value, json};
use sqlparser::ast::{CommentDef, CreateTable, CreateTableOptions, Expr, SqlOption, SqliteTableOption, Value as Literal};
use sqlparser::tokenizer::Location;

/// The options of `CREATE TABLE`: `temporary`, `unlogged`, SQLite's `withoutRowid` and `strict`, and MySQL's charset,
/// collation and comment, as data;
/// the rest, as written, as settings. MySQL's `AUTO_INCREMENT=` counter is left out: it changes with the rows.
fn table_options(create: &CreateTable) -> (Map<String, Value>, Vec<String>) {
    let mut data = Map::new();
    for (key, set) in [("temporary", create.temporary), ("unlogged", create.unlogged)] {
        if set {
            data.insert(key.into(), json!(true));
        }
    }
    let text = |value: &Expr| match value {
        Expr::Value(value) => match &value.value {
            Literal::SingleQuotedString(s) | Literal::DoubleQuotedString(s) => s.clone(),
            other => other.to_string(),
        },
        other => other.to_string(),
    };
    let comment = |comment: &CommentDef| match comment {
        CommentDef::WithEq(text) | CommentDef::WithoutEq(text) => json!(text),
    };
    let mut rest = Vec::new();
    let options = match &create.table_options {
        CreateTableOptions::Plain(options) => options.as_slice(),
        _ => &[],
    };
    for option in options {
        match option {
            SqlOption::Comment(text) => {
                data.insert("comment".into(), comment(text));
            }
            SqlOption::KeyValue { key, value } => match key.to_string().to_ascii_uppercase().as_str() {
                "DEFAULT CHARSET" | "CHARSET" | "DEFAULT CHARACTER SET" | "CHARACTER SET" => {
                    data.insert("charset".into(), json!(text(value)));
                }
                "DEFAULT COLLATE" | "COLLATE" => {
                    data.insert("collation".into(), json!(text(value)));
                }
                "AUTO_INCREMENT" => {}
                _ => rest.push(format!("{key}={value}")),
            },
            // `ENGINE=InnoDB`, as mysqldump writes it.
            SqlOption::NamedParenthesizedList(list) if list.values.is_empty() && list.name.is_some() => {
                rest.push(format!(
                    "{}={}",
                    list.key,
                    list.name.as_ref().map(|name| name.value.as_str()).unwrap_or_default()
                ));
            }
            _ => rest.push(option.to_string()),
        }
    }
    if let Some(text) = &create.comment {
        data.insert("comment".into(), comment(text));
    }
    for option in &create.sqlite_table_options.options {
        let key = match option {
            SqliteTableOption::WithoutRowid => "withoutRowid",
            SqliteTableOption::Strict => "strict",
        };
        data.insert(key.into(), json!(true));
    }
    (data, rest)
}

fn location(line: usize, column: usize) -> Location {
    Location::new(u64::try_from(line).unwrap_or_default(), u64::try_from(column).unwrap_or_default())
}

fn before(a: Location, b: Location) -> bool {
    (a.line, a.column) < (b.line, b.column)
}

/// SQLite's rule for which primary-key columns may hold NULL: none in a `WITHOUT ROWID` table or an `INTEGER PRIMARY
/// KEY` (the rowid's alias), the others only when declared `NOT NULL`. The other databases make every key column NOT
/// NULL as they read it.
pub(super) fn sqlite_keys(table: &mut Table, dialect: Dialect) {
    if dialect != Dialect::Sqlite {
        return;
    }
    let keys: Vec<String> = table.primary_key().map(|key| key.columns.clone()).unwrap_or_default();
    let rowid = match keys.as_slice() {
        [key] => table
            .column(key)
            .is_some_and(|c| c.data_type.to_string().eq_ignore_ascii_case("INTEGER")),
        _ => false,
    };
    if table.data.contains_key("withoutRowid") || rowid {
        let case_insensitive = table.case_insensitive;
        let keyed = |name: &str| keys.iter().any(|key| same(key, name, case_insensitive));
        for column in table.columns.iter_mut().filter(|c| keyed(&c.name)) {
            column.nullable = false;
        }
    }
}

/// A table's primary key on `columns`, unnamed.
pub(super) fn primary(columns: Vec<String>, origin: Origin) -> Constraint {
    Constraint {
        kind: "primary-key",
        name: None,
        columns,
        origin,
        data: Map::new(),
    }
}

impl<'x, 's, 'a> Applier<'x, 's, 'a> {
    /// The comments of each item `items` of a list that opens at `open` and closes at `close`: one after an item on its
    /// last line is the item's, and one on a line of its own the next item's.
    fn item_comments(&self, items: &[(usize, usize)], open: usize, close: usize) -> Vec<Vec<String>> {
        let tokens = &self.tokens().tokens;
        let mut found = vec![Vec::new(); items.len()];
        let (start, end) = (tokens[open].span.end, tokens[close].span.start);
        let inside = self.statement.comments.iter().filter(|c: &&Comment| {
            let at = location(c.line, c.column);
            before(start, at) && before(at, end)
        });
        for comment in inside {
            let at = location(comment.line, comment.column);
            let trailing = items.iter().position(|(_, last)| {
                let last = tokens[last.saturating_sub(1)].span.end;
                usize::try_from(last.line).ok() == Some(comment.line) && before(last, at)
            });
            let leading = || items.iter().position(|(first, _)| before(at, tokens[*first].span.start));
            if let Some(item) = trailing.or_else(leading) {
                found[item].push(comment.text.clone());
            }
        }
        found
    }

    /// `CREATE TABLE`: the table, its keys, indexes and checks, and its foreign keys, all of them or, when one of them
    /// isn't read, none.
    pub(super) fn create_table(&mut self, create: &CreateTable) -> bool {
        let name = self.name(&create.name);
        if self.excluded(&name) {
            return true;
        }
        if create.query.is_some() || create.like.is_some() || create.clone.is_some() {
            return false;
        }
        let tokens = self.tokens();
        let line = tokens.line();
        let exists = self.schema.find(&name).is_some();
        if exists && create.if_not_exists {
            return true;
        }
        // The list's items as written, to give back each expression's own text.
        let list = tokens.open(0, tokens.len()).and_then(|open| Some((open, tokens.closing(open)?)));
        let items = list.map(|(open, close)| tokens.items(open + 1, close)).unwrap_or_default();
        let mut comments = match list {
            Some((open, close)) => self.item_comments(&items, open, close),
            None => vec![],
        };
        comments.resize(items.len(), vec![]);
        let dialect = self.dialect;
        let (mut column_items, mut constraint_items) = (Vec::new(), Vec::new());
        for (item, comments) in items.into_iter().zip(comments) {
            match constraint_item(tokens, item.0, dialect) {
                true => constraint_items.push(item),
                false => column_items.push((item, comments)),
            }
        }
        let aligned = column_items.len() == create.columns.len() && constraint_items.len() == create.constraints.len();
        let (data, settings) = table_options(create);
        let mut table = Table {
            name: name.clone(),
            origin: self.origin(line),
            data,
            settings,
            comments: self.statement.leading().iter().map(|c| c.text.clone()).collect(),
            case_insensitive: dialect.case_insensitive_columns(),
            ..Table::default()
        };
        let mut declared = Declared::default();
        for (at, definition) in create.columns.iter().enumerate() {
            let item = column_items.get(at).filter(|_| aligned);
            let mut column = self.column(definition, item.map(|(range, _)| *range), &mut declared);
            column.comments = item.map(|(_, comments)| comments.clone()).unwrap_or_default();
            table.columns.push(column);
        }
        let primary_name = declared.primary_name.take();
        let (constraints, mut foreign_keys) = declared.keys(self, &name);
        table.constraints = constraints;
        // A key declared on its column: `id ... PRIMARY KEY`, with the name its `CONSTRAINT` gives it.
        let keys: Vec<String> = table.columns.iter().filter(|c| c.primary_key).map(|c| c.name.clone()).collect();
        if !keys.is_empty() {
            let mut key = primary(keys, table.origin.clone());
            key.name = primary_name;
            table.constraints.insert(0, key);
        }
        for (at, constraint) in create.constraints.iter().enumerate() {
            let item = constraint_items.get(at).copied().filter(|_| aligned);
            let line = item.map_or(line, |(start, _)| {
                usize::try_from(tokens.tokens[start].span.start.line).unwrap_or(line)
            });
            let Some(declaration) = self.constraint(&name, constraint, item, false, line) else {
                return false;
            };
            declare(&mut table, &mut foreign_keys, declaration, dialect);
        }
        sqlite_keys(&mut table, dialect);
        if exists {
            self.note(
                line,
                format!("creates table {name}, which already exists; the new definition replaces it"),
            );
            self.drop_table(&name);
        }
        self.name_created_primary(&mut table);
        self.schema.tables.push(table);
        self.add_foreign_keys(foreign_keys);
        true
    }

    /// Renames a table, and the keys that reference it, which the database keeps pointing at it.
    pub(super) fn rename_table(&mut self, from: &str, to: &str) -> bool {
        if self.excluded(from) {
            return true;
        }
        let Some(table) = self.schema.table_mut(from) else {
            return false;
        };
        table.name = to.to_owned();
        let case_insensitive = self.schema.case_insensitive;
        for key in &mut self.schema.foreign_keys {
            if same(&key.from, from, case_insensitive) {
                key.from = to.to_owned();
            }
            if same(&key.to, from, case_insensitive) {
                key.to = to.to_owned();
            }
        }
        true
    }

    /// The name `ALTER TABLE <from> RENAME TO <to>` gives a table: an unqualified `to` stays in `from`'s schema, except
    /// in MySQL, where it moves to the current database.
    pub(super) fn renamed(&self, from: &str, to: &str) -> String {
        match (split(from).0, split(to).0, self.dialect) {
            (Some(schema), None, dialect) if dialect != Dialect::Mysql => qualify(Some(schema), to),
            _ => to.to_owned(),
        }
    }

    /// SQLite shorthand follows the final primary key, even after a rebuild.
    /// Only bind it early if a dropped key column needs its dependants identified.
    pub(super) fn resolve_before_column_change(&mut self, table: &str, dropped: Option<&str>) {
        if self.dialect == Dialect::Sqlite {
            let Some(name) = dropped else { return };
            let Some(target) = self.schema.table(table) else { return };
            if !target
                .primary_key()
                .is_some_and(|key| key.columns.iter().any(|column| target.same(column, name)))
            {
                return;
            }
        }
        self.schema.resolve_references(table);
    }

    /// Drops a table or view and its own foreign keys. SQLite keeps references declared by surviving children,
    /// even when the parent is absent, as `PRAGMA foreign_key_list` reports.
    pub(super) fn drop_table(&mut self, name: &str) -> bool {
        let Some(at) = self.schema.find(name) else {
            return false;
        };
        let name = self.schema.tables.remove(at).name;
        let case_insensitive = self.schema.case_insensitive;
        let sqlite = self.dialect == Dialect::Sqlite;
        self.schema
            .foreign_keys
            .retain(|key| !same(&key.from, &name, case_insensitive) && (sqlite || !same(&key.to, &name, case_insensitive)));
        true
    }
}
