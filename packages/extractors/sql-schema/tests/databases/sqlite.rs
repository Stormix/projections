//! SQLite: each case run by the `sqlite3` shell into a database file of its own, then read back from its catalog
//! (`sqlite_master` and the `table_xinfo`, `index_list`, `index_xinfo` and `foreign_key_list` pragmas) and from the
//! `CREATE` statements SQLite keeps, as it has rewritten them.

use crate::expressions::order;
use crate::run::{Ran, output};
use crate::shape::{Check, Column, ForeignKey, Index, Shape, Table};
use projections_extractor_sql_ddl::sqlparser::ast::{
    ColumnOption, CreateIndex, CreateTable, Expr, Ident, ReferentialAction, Statement, TableConstraint,
};
use projections_extractor_sql_ddl::sqlparser::dialect::SQLiteDialect;
use projections_extractor_sql_ddl::sqlparser::keywords::Keyword;
use projections_extractor_sql_ddl::sqlparser::parser::Parser;
use projections_extractor_sql_ddl::sqlparser::tokenizer::Token;
use serde_json::Value;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

/// The `sqlite3` shell.
pub const PROGRAM: &str = "sqlite3";

/// A database file of its own for each case, in a directory removed when it's dropped.
pub struct Sqlite {
    directory: tempfile::TempDir,
    count: usize,
}

impl Sqlite {
    /// Whether the `sqlite3` shell runs.
    pub fn available() -> bool {
        Command::new(PROGRAM)
            .arg("--version")
            .output()
            .is_ok_and(|out| out.status.success())
    }

    pub fn new() -> Self {
        let directory = tempfile::tempdir().expect("a temporary directory");
        std::fs::write(init(&directory.path().join("case.sqlite")), "").expect("an empty startup file");
        Sqlite { directory, count: 0 }
    }

    /// The engine's version, for the report.
    pub fn version() -> String {
        Command::new(PROGRAM)
            .arg("--version")
            .output()
            .map(|out| {
                String::from_utf8_lossy(&out.stdout)
                    .split_whitespace()
                    .next()
                    .unwrap_or_default()
                    .to_owned()
            })
            .unwrap_or_default()
    }

    /// Runs `files` in order, each as one script that goes on past a statement SQLite rejects, as the model does, into a
    /// new database, and reads its schema back.
    pub fn run(&mut self, files: &[(String, String)]) -> Ran {
        self.count += 1;
        let database = self.directory.path().join(format!("case-{}.sqlite", self.count));
        let mut errors = Vec::new();
        for (path, sql) in files {
            let mut child = Command::new(PROGRAM)
                .arg("-batch")
                .arg("-init")
                .arg(init(&database))
                // SQLite's own default, which Apple's build changes: a rename rewrites the references to it.
                .args(["-cmd", "PRAGMA legacy_alter_table = OFF"])
                .arg(&database)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .expect("sqlite3 runs");
            child
                .stdin
                .take()
                .expect("its input")
                .write_all(sql.as_bytes())
                .expect("sqlite3 reads the script");
            let out = child.wait_with_output().expect("sqlite3 finishes");
            errors.extend(
                String::from_utf8_lossy(&out.stderr)
                    .lines()
                    .filter(|line| !line.trim().is_empty())
                    .map(|line| format!("{path}: {line}")),
            );
        }
        let shape = read(&database);
        let _ = std::fs::remove_file(&database);
        Ran { shape, errors }
    }
}

/// The empty startup file beside `database` the shell reads instead of the user's `~/.sqliterc`, whose settings
/// (`.bail on`) and output (`.print`) would change what it runs and says.
fn init(database: &Path) -> std::path::PathBuf {
    database.with_file_name("empty.sqliterc")
}

/// The rows a query returns, by `sqlite3 -json`.
fn query(database: &Path, sql: &str) -> Vec<Value> {
    let out = output(
        Command::new(PROGRAM)
            .arg("-init")
            .arg(init(database))
            .arg("-json")
            .arg(database)
            .arg(sql),
    );
    match out.trim().is_empty() {
        true => vec![],
        false => serde_json::from_str::<Value>(&out)
            .unwrap_or_else(|error| panic!("sqlite3 -json: {error}: {out}"))
            .as_array()
            .cloned()
            .unwrap_or_default(),
    }
}

fn text(row: &Value, key: &str) -> Option<String> {
    row.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn number(row: &Value, key: &str) -> i64 {
    row.get(key).and_then(Value::as_i64).unwrap_or_default()
}

/// The user's tables: not SQLite's own (`sqlite_sequence`, `sqlite_stat1`).
const USER: &str = "m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'";

/// What a `CREATE TABLE` SQLite keeps says that the pragmas don't: its checks, and each column's `AUTOINCREMENT` and
/// generation expression.
#[derive(Default)]
struct Declared {
    checks: Vec<(Option<String>, String)>,
    autoincrement: Vec<String>,
    /// Columns declared `PRIMARY KEY DESC`, which SQLite doesn't make the rowid.
    descending_keys: Vec<String>,
    generated: Vec<(String, String)>,
    /// The name its primary key is declared with, which SQLite's catalog doesn't keep.
    key_name: Option<String>,
    /// Each unique key declared with a name, in order.
    unique_names: Vec<NamedUnique>,
    /// Each foreign key declared with a name, in order.
    foreign_key_names: Vec<NamedKey>,
}

/// A unique key declared with a name: its columns, lower-cased, each with the collation the declaration gives it, if
/// any (otherwise the index takes the column's own).
struct NamedUnique {
    columns: Vec<(String, Option<String>)>,
    name: String,
}

/// A foreign key declared with a name: its columns, its target and the columns it references (none when it references
/// the target's primary key), lower-cased, and its actions.
struct NamedKey {
    columns: Vec<String>,
    target: String,
    references: Vec<String>,
    on_delete: String,
    on_update: String,
    name: String,
}

/// An index column's name and the collation it's declared with: `email COLLATE NOCASE` is `email`, with `nocase`.
fn index_column(expression: &Expr) -> (String, Option<String>) {
    match expression {
        Expr::Collate { expr, collation } => (index_column(expr).0, Some(collation.to_string().to_lowercase())),
        Expr::Identifier(ident) => (ident.value.to_lowercase(), None),
        Expr::CompoundIdentifier(parts) => (parts.last().map(|p| p.value.to_lowercase()).unwrap_or_default(), None),
        other => (other.to_string().to_lowercase(), None),
    }
}

/// A referential action as both sides compare it: `no action` when none is given.
fn action(action: Option<&ReferentialAction>) -> String {
    action.map_or_else(|| "no action".to_owned(), |action| action.to_string().to_lowercase())
}

/// A name from SQLite's catalog, which has it unquoted, quoted as SQL writes it: `main.users` is one name, not a table
/// in `main`.
fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// The names of `columns`, lower-cased, to match a declaration with what the catalog says.
fn lowered(columns: impl IntoIterator<Item = String>) -> Vec<String> {
    columns
        .into_iter()
        .map(|column| column.trim_matches(['"', '`']).to_lowercase())
        .collect()
}

impl Declared {
    /// Records a key's name, when it's declared with one: `columns` are its own, or else the column it's declared on.
    fn name(&mut self, constraint: &ColumnOption, name: Option<&Ident>, column: Option<&str>) {
        let own = |columns: Vec<String>| match (columns.is_empty(), column) {
            (true, Some(column)) => lowered([column.to_owned()]),
            _ => lowered(columns),
        };
        let Some(name) = name.map(|name| name.value.clone()) else {
            return;
        };
        match constraint {
            ColumnOption::PrimaryKey(_) => self.key_name = Some(name),
            ColumnOption::Unique(unique) => {
                let mut columns: Vec<(String, Option<String>)> = unique.columns.iter().map(|c| index_column(&c.column.expr)).collect();
                if columns.is_empty() {
                    columns = own(vec![]).into_iter().map(|column| (column, None)).collect();
                }
                self.unique_names.push(NamedUnique { columns, name });
            }
            ColumnOption::ForeignKey(key) => self.foreign_key_names.push(NamedKey {
                columns: own(key.columns.iter().map(|c| c.value.clone()).collect()),
                // The table's name as SQLite reads it, whichever way it's quoted (`"parents"`, `[parents]`).
                target: key
                    .foreign_table
                    .0
                    .last()
                    .and_then(|part| part.as_ident())
                    .map(|ident| ident.value.to_lowercase())
                    .unwrap_or_default(),
                references: lowered(key.referred_columns.iter().map(|c| c.value.clone())),
                on_delete: action(key.on_delete.as_ref()),
                on_update: action(key.on_update.as_ref()),
                name,
            }),
            _ => {}
        }
    }
}

fn declared(sql: &str) -> Declared {
    let mut found = Declared::default();
    let Ok(statements) = Parser::parse_sql(&SQLiteDialect {}, sql) else {
        return found;
    };
    let Some(Statement::CreateTable(CreateTable { columns, constraints, .. })) = statements.into_iter().next() else {
        return found;
    };
    for column in &columns {
        let autoincrement = column.options.iter().any(|option| {
            matches!(&option.option, ColumnOption::DialectSpecific(tokens)
                if tokens.iter().any(|token| matches!(token, Token::Word(word) if word.keyword == Keyword::AUTOINCREMENT)))
        });
        if autoincrement {
            found.autoincrement.push(column.name.value.clone());
        }
        let descending = column.options.iter().any(|option| {
            matches!(&option.option, ColumnOption::DialectSpecific(tokens)
                if tokens.iter().any(|token| matches!(token, Token::Word(word) if word.keyword == Keyword::DESC)))
        });
        if descending {
            found.descending_keys.push(column.name.value.clone());
        }
        for option in &column.options {
            match &option.option {
                ColumnOption::Check(check) => found.checks.push((
                    option.name.as_ref().or(check.name.as_ref()).map(|n| n.value.clone()),
                    check.expr.to_string(),
                )),
                ColumnOption::Generated {
                    generation_expr: Some(expression),
                    ..
                } => found.generated.push((column.name.value.clone(), expression.to_string())),
                key @ (ColumnOption::PrimaryKey(_) | ColumnOption::Unique(_) | ColumnOption::ForeignKey(_)) => {
                    let named = option.name.as_ref().or(match key {
                        ColumnOption::PrimaryKey(key) => key.name.as_ref(),
                        ColumnOption::Unique(unique) => unique.name.as_ref(),
                        ColumnOption::ForeignKey(foreign) => foreign.name.as_ref(),
                        _ => None,
                    });
                    found.name(key, named, Some(&column.name.value));
                }
                _ => {}
            }
        }
    }
    for constraint in &constraints {
        match constraint {
            TableConstraint::Check(check) => found
                .checks
                .push((check.name.as_ref().map(|n| n.value.clone()), check.expr.to_string())),
            TableConstraint::PrimaryKey(key) => {
                found.name(&ColumnOption::PrimaryKey(key.clone()), key.name.as_ref(), None);
            }
            TableConstraint::Unique(unique) => {
                found.name(&ColumnOption::Unique(unique.clone()), unique.name.as_ref(), None);
            }
            TableConstraint::ForeignKey(key) => {
                found.name(&ColumnOption::ForeignKey(key.clone()), key.name.as_ref(), None);
            }
            _ => {}
        }
    }
    found
}

/// What a `CREATE INDEX` SQLite keeps says that the pragmas don't: its predicate, and its column list when it indexes
/// an expression.
fn index_statement(sql: &str) -> (Option<String>, String) {
    let parsed = Parser::parse_sql(&SQLiteDialect {}, sql)
        .ok()
        .and_then(|statements| statements.into_iter().next());
    match parsed {
        Some(Statement::CreateIndex(CreateIndex { predicate, columns, .. })) => (
            predicate.map(|p| p.to_string()),
            columns.iter().map(ToString::to_string).collect::<Vec<_>>().join(", "),
        ),
        _ => (None, String::new()),
    }
}

fn read(database: &Path) -> Shape {
    let mut shape = Shape::default();
    let objects = query(
        database,
        &format!("SELECT m.type, m.name, m.tbl_name, m.sql FROM sqlite_master m WHERE {USER} ORDER BY m.name"),
    );
    let columns = query(
        database,
        &format!(
            "SELECT m.name AS tbl, p.cid, p.name, p.type, p.\"notnull\", p.dflt_value, p.pk, p.hidden \
             FROM sqlite_master m JOIN pragma_table_xinfo(m.name) p WHERE m.type = 'table' AND {USER} ORDER BY m.name, p.cid"
        ),
    );
    let indexes = query(
        database,
        &format!(
            "SELECT m.name AS tbl, il.name, il.\"unique\", il.origin, il.partial \
             FROM sqlite_master m JOIN pragma_index_list(m.name) il WHERE m.type = 'table' AND {USER} ORDER BY m.name, il.name"
        ),
    );
    let index_columns = query(
        database,
        &format!(
            "SELECT il.name AS idx, ix.seqno, ix.cid, ix.name, ix.\"desc\", ix.coll, ix.key \
             FROM sqlite_master m JOIN pragma_index_list(m.name) il JOIN pragma_index_xinfo(il.name) ix \
             WHERE m.type = 'table' AND {USER} ORDER BY il.name, ix.seqno"
        ),
    );
    let keys = query(
        database,
        &format!(
            "SELECT m.name AS tbl, fk.id, fk.seq, fk.\"table\" AS target, fk.\"from\", fk.\"to\", fk.on_update, fk.on_delete \
             FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) fk WHERE m.type = 'table' AND {USER} \
             ORDER BY m.name, fk.id, fk.seq"
        ),
    );
    let sql_of = |kind: &str, name: &str| {
        objects
            .iter()
            .find(|o| text(o, "type").as_deref() == Some(kind) && text(o, "name").as_deref() == Some(name))
            .and_then(|o| text(o, "sql"))
            .unwrap_or_default()
    };
    let primary_key = |table: &str| -> Vec<String> {
        let mut key: Vec<(i64, String)> = columns
            .iter()
            // SQLite's names are case-insensitive: a key's target may be written `parents` for `Parents`.
            .filter(|c| text(c, "tbl").is_some_and(|t| t.eq_ignore_ascii_case(table)) && number(c, "pk") > 0)
            .map(|c| (number(c, "pk"), text(c, "name").unwrap_or_default()))
            .collect();
        key.sort();
        key.into_iter().map(|(_, name)| name).collect()
    };
    for object in &objects {
        let (kind, name) = (text(object, "type").unwrap_or_default(), text(object, "name").unwrap_or_default());
        match kind.as_str() {
            "view" => shape.tables.push(Table {
                name: quoted(&name),
                kind: "view",
                columns: vec![],
            }),
            "table" => {
                let sql = sql_of("table", &name);
                let declared = declared(&sql);
                let key = primary_key(&name);
                // A primary key column can't be null in a table without a rowid, nor when it's the rowid itself (an
                // `INTEGER PRIMARY KEY`, but not `INTEGER PRIMARY KEY DESC`), though `table_info` says it can.
                let without_rowid = sql
                    .rsplit(')')
                    .next()
                    .is_some_and(|rest| rest.to_ascii_uppercase().contains("WITHOUT ROWID"));
                let rowid = |c: &Value| {
                    key.len() == 1
                        && text(c, "name") == key.first().cloned()
                        && text(c, "type").is_some_and(|t| t.eq_ignore_ascii_case("INTEGER"))
                        && !declared
                            .descending_keys
                            .iter()
                            .any(|n| text(c, "name").is_some_and(|name| n.eq_ignore_ascii_case(&name)))
                };
                let table_columns = columns
                    .iter()
                    .filter(|c| text(c, "tbl").as_deref() == Some(name.as_str()))
                    .map(|c| {
                        let column = text(c, "name").unwrap_or_default();
                        // table_xinfo's `hidden`: 2 a virtual generated column, 3 a stored one.
                        let hidden = number(c, "hidden");
                        let generated = (hidden == 2 || hidden == 3).then(|| {
                            let expression = declared
                                .generated
                                .iter()
                                .find(|(n, _)| n.eq_ignore_ascii_case(&column))
                                .map(|(_, e)| e.clone());
                            (expression, hidden == 3)
                        });
                        Column {
                            auto: declared.autoincrement.iter().any(|n| n.eq_ignore_ascii_case(&column)),
                            data_type: text(c, "type").unwrap_or_default(),
                            nullable: number(c, "notnull") == 0 && !(number(c, "pk") > 0 && without_rowid) && !rowid(c),
                            default: text(c, "dflt_value"),
                            generated,
                            name: column,
                        }
                    })
                    .collect();
                for (check_name, expression) in declared.checks {
                    shape.checks.push(Check {
                        table: quoted(&name),
                        name: check_name,
                        expression,
                        not_valid: false,
                    });
                }
                if !key.is_empty() {
                    shape.indexes.push(Index {
                        table: quoted(&name),
                        kind: "primary-key",
                        name: declared.key_name.clone(),
                        columns: key.into_iter().map(|c| (c, String::new())).collect(),
                        expression: None,
                        predicate: None,
                        using: None,
                        nulls_not_distinct: false,
                    });
                }
                shape.tables.push(Table {
                    name: quoted(&name),
                    kind: "table",
                    columns: table_columns,
                });
            }
            _ => {}
        }
    }
    // What each table's CREATE TABLE declares, each name taken by one key of the catalog's at most.
    let mut remaining: std::collections::HashMap<String, Declared> = std::collections::HashMap::new();
    for index in indexes.iter().filter(|i| text(i, "origin").as_deref() != Some("pk")) {
        let (table, name) = (text(index, "tbl").unwrap_or_default(), text(index, "name").unwrap_or_default());
        let keyed: Vec<&Value> = index_columns
            .iter()
            .filter(|c| text(c, "idx").as_deref() == Some(name.as_str()) && number(c, "key") == 1)
            .collect();
        // index_xinfo's `cid`: -2 for an expression.
        let expression_index = keyed.iter().any(|c| number(c, "cid") == -2);
        let (predicate, list) = match text(index, "origin").as_deref() {
            Some("c") => index_statement(&sql_of("index", &name)),
            _ => (None, String::new()),
        };
        shape.indexes.push(Index {
            table: quoted(&table),
            kind: if number(index, "unique") == 1 { "unique" } else { "index" },
            // A unique constraint's index is SQLite's own (`sqlite_autoindex_<table>_<n>`): its name is the one the
            // constraint is declared with, if any.
            name: match text(index, "origin").as_deref() {
                Some("c") => Some(name),
                _ => {
                    let declared = remaining.entry(table.clone()).or_insert_with(|| declared(&sql_of("table", &table)));
                    let columns: Vec<(String, String)> = keyed
                        .iter()
                        .map(|c| {
                            let collation = text(c, "coll").unwrap_or_default().to_lowercase();
                            (text(c, "name").unwrap_or_default().to_lowercase(), collation)
                        })
                        .collect();
                    // A collation the declaration doesn't give is the column's own, whatever it is.
                    let matches = |unique: &NamedUnique| {
                        unique.columns.len() == columns.len()
                            && unique.columns.iter().zip(&columns).all(|((name, collation), (column, used))| {
                                name == column && collation.as_ref().is_none_or(|collation| collation == used)
                            })
                    };
                    let at = declared.unique_names.iter().position(matches);
                    at.map(|at| declared.unique_names.remove(at).name)
                }
            },
            columns: keyed
                .iter()
                .map(|c| (text(c, "name").unwrap_or_default(), order(number(c, "desc") == 1, None)))
                .collect(),
            expression: expression_index.then_some(list),
            predicate: predicate.filter(|_| number(index, "partial") == 1),
            using: None,
            nulls_not_distinct: false,
        });
    }
    let mut at = 0;
    while at < keys.len() {
        let (table, id) = (text(&keys[at], "tbl").unwrap_or_default(), number(&keys[at], "id"));
        let rows: Vec<&Value> = keys[at..]
            .iter()
            .take_while(|k| text(k, "tbl").as_deref() == Some(table.as_str()) && number(k, "id") == id)
            .collect();
        at += rows.len();
        let target = text(rows[0], "target").unwrap_or_default();
        // A key that names no columns references the target's primary key.
        let references = match rows.iter().all(|r| text(r, "to").is_some()) {
            true => rows.iter().map(|r| text(r, "to").unwrap_or_default()).collect(),
            false => primary_key(&target),
        };
        let columns: Vec<String> = rows.iter().map(|r| text(r, "from").unwrap_or_default()).collect();
        // SQLite's catalog doesn't keep a key's name; its CREATE TABLE does. A key is matched with its declaration by
        // its columns, target, the columns it names there (none for the target's primary key) and actions.
        let named_to: Vec<String> = lowered(rows.iter().filter_map(|r| text(r, "to")));
        let (on_delete, on_update) = (text(rows[0], "on_delete"), text(rows[0], "on_update"));
        let actions = (
            on_delete.as_deref().unwrap_or("no action").to_lowercase(),
            on_update.as_deref().unwrap_or("no action").to_lowercase(),
        );
        let declared = remaining.entry(table.clone()).or_insert_with(|| declared(&sql_of("table", &table)));
        let at = declared.foreign_key_names.iter().position(|key| {
            key.columns == lowered(columns.clone())
                && key.target == target.to_lowercase()
                && key.references == named_to
                && (key.on_delete.clone(), key.on_update.clone()) == actions
        });
        let named = at.map(|at| declared.foreign_key_names.remove(at).name);
        shape.foreign_keys.push(ForeignKey {
            table: quoted(&table),
            name: named,
            columns,
            target: quoted(&target),
            references,
            on_delete,
            on_update,
            not_valid: false,
        });
    }
    shape
}
