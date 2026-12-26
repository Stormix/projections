//! Apply: one statement's change to the schema so far. `CREATE`, `ALTER` and `DROP` of tables, views, indexes and enum
//! types, `COMMENT ON` and `CREATE EXTENSION` are applied as the database would apply them; any other statement, or a
//! part of one that isn't known, is reported as not read, for the caller to list.

mod alter;
mod cascade;
mod columns;
mod constraints;
mod index_changes;
mod indexes;
mod lookup;
mod objects;
mod options;
mod tables;
mod tsql;

use crate::dialect::Dialect;
use crate::schema::{Origin, Schema};
use crate::script::Statement;
use sqlparser::ast::{self, AlterTableOperation, UserDefinedTypeRepresentation};
use sqlparser::keywords::Keyword;
use sqlparser::tokenizer::Token;

use crate::text::Tokens;

type Predicate<T> = Box<dyn Fn(&T) -> bool>;

/// What a reading applies: the tables it leaves out, and the statements and `ALTER TABLE` operations it applies. By
/// default, every table, statement and operation the applier knows.
pub struct Rules {
    /// Tables left out, such as a migration tool's bookkeeping: their statements are read, and change nothing.
    pub excluded: Predicate<str>,
    /// Whether a statement is applied; one that isn't is not read.
    pub statements: Predicate<ast::Statement>,
    /// Whether an `ALTER TABLE` operation is applied; a statement with one that isn't is not read, and changes
    /// nothing.
    pub operations: Predicate<AlterTableOperation>,
}

impl std::default::Default for Rules {
    fn default() -> Self {
        Rules {
            excluded: Box::new(|_| false),
            statements: Box::new(|_| true),
            operations: Box::new(|_| true),
        }
    }
}

impl Rules {
    /// These rules, leaving out the tables `excluded` names as well.
    pub fn excluding(mut self, excluded: impl Fn(&str) -> bool + 'static) -> Self {
        let before = self.excluded;
        self.excluded = Box::new(move |table| before(table) || excluded(table));
        self
    }
}

/// What a session or a migration tool writes around a schema rather than the schema itself: settings, transactions,
/// locks, grants, ownership and sequences. A reading passes over these without listing them.
pub fn ignorable(words: &[String]) -> bool {
    let word = |at: usize| words.get(at).map(String::as_str);
    matches!(
        word(0),
        Some(
            "SET"
                | "RESET"
                | "SELECT"
                | "LOCK"
                | "UNLOCK"
                | "USE"
                | "BEGIN"
                | "START"
                | "COMMIT"
                | "END"
                | "ROLLBACK"
                | "SAVEPOINT"
                | "RELEASE"
                | "PRAGMA"
                | "GRANT"
                | "REVOKE"
                | "ANALYZE"
                | "VACUUM"
                | "DELIMITER"
        )
    ) || matches!(
        (word(0), word(1)),
        (Some("ALTER"), Some("SEQUENCE"))
            | (
                Some("CREATE" | "ALTER" | "DROP"),
                Some("SCHEMA" | "ROLE" | "USER" | "LOGIN" | "DATABASE")
            )
    ) || matches!(
        (word(0), word(1), word(2)),
        (Some("COMMENT"), Some("ON"), Some("EXTENSION" | "SCHEMA" | "DATABASE"))
    ) || matches!(word(0), Some("ALTER")) && words.windows(2).any(|pair| pair == ["OWNER", "TO"])
}

/// Whether a statement changes rows rather than the schema: `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `COPY`, `TRUNCATE`.
pub fn is_data(statement: &ast::Statement) -> bool {
    matches!(
        statement,
        ast::Statement::Insert(_)
            | ast::Statement::Update(_)
            | ast::Statement::Delete(_)
            | ast::Statement::Merge(_)
            | ast::Statement::Copy { .. }
            | ast::Statement::Truncate(_)
    )
}

/// Whether an item of a `CREATE TABLE`'s list starts a table constraint rather than a column.
fn constraint_item(tokens: &Tokens, at: usize, dialect: Dialect) -> bool {
    let Some(Token::Word(word)) = tokens.tokens.get(at).map(|t| &t.token) else {
        return false;
    };
    if word.quote_style.is_some() {
        return false;
    }
    match word.keyword {
        Keyword::CONSTRAINT | Keyword::PRIMARY | Keyword::UNIQUE | Keyword::FOREIGN | Keyword::CHECK => true,
        Keyword::EXCLUDE => matches!(tokens.tokens.get(at + 1).map(|t| &t.token), Some(Token::LParen | Token::Word(_))),
        // mysqldump quotes every name, so an unquoted KEY is an index; PostgreSQL may name a column `key`.
        Keyword::KEY | Keyword::INDEX | Keyword::FULLTEXT | Keyword::SPATIAL => dialect == Dialect::Mysql,
        _ => false,
    }
}

/// What applying one statement needs: the schema it changes, where the statement is, and the rules.
struct Applier<'x, 's, 'a> {
    schema: &'x mut Schema,
    dialect: Dialect,
    source: &'x str,
    rules: &'x Rules,
    statement: &'x Statement<'s, 'a>,
}

impl<'x, 's, 'a> Applier<'x, 's, 'a> {
    fn tokens(&self) -> &'x Tokens<'s, 'a> {
        &self.statement.tokens
    }

    fn origin(&self, line: usize) -> Origin {
        Origin::new(self.source, line)
    }

    /// A table's, view's or index's name as the dialect reads it ([`crate::names::name`]).
    fn name(&self, name: &ast::ObjectName) -> String {
        crate::names::name(self.dialect, name)
    }

    fn excluded(&self, table: &str) -> bool {
        (self.rules.excluded)(table)
    }

    fn note(&mut self, line: usize, text: String) {
        self.schema.notes.push(format!("{}:{line}: {text}", self.source));
    }
}

/// Applies `statement`, from the file `source`, read in `dialect`, to `schema` by `rules`; whether it was read. One
/// that wasn't (the parser doesn't know it, the rules don't apply it, or it changes something the schema doesn't
/// have) changes nothing, and is the caller's to list ([`Schema::skip`]). A statement on an excluded table is read
/// and changes nothing.
pub fn apply(schema: &mut Schema, statement: &Statement, source: &str, dialect: Dialect, rules: &Rules) -> bool {
    let notes = schema.notes.len();
    let read = apply_statement(schema, statement, source, dialect, rules);
    if !read {
        schema.notes.truncate(notes);
    }
    read
}

fn apply_statement(schema: &mut Schema, statement: &Statement, source: &str, dialect: Dialect, rules: &Rules) -> bool {
    schema.case_insensitive = dialect.case_insensitive_tables();
    // T-SQL a parser doesn't read: a default constraint added to a column, and a description.
    if dialect == Dialect::MsSql
        && let Some(read) = tsql::apply(schema, statement, rules)
    {
        return read;
    }
    let Some(ast) = &statement.ast else {
        return false;
    };
    if !(rules.statements)(ast) {
        return false;
    }
    let mut applier = Applier {
        schema,
        dialect,
        source,
        rules,
        statement,
    };
    applier.statement(ast)
}

impl Applier<'_, '_, '_> {
    fn statement(&mut self, ast: &ast::Statement) -> bool {
        match ast {
            ast::Statement::CreateTable(create) => self.create_table(create),
            ast::Statement::CreateIndex(index) => self.create_index(index),
            ast::Statement::AlterTable(alter) => self.alter_table(alter),
            ast::Statement::AlterIndex { name, operation } => self.alter_index(name, operation),
            ast::Statement::RenameTable(renames) => {
                let renames: Vec<(String, String)> = renames
                    .iter()
                    .map(|rename| (self.name(&rename.old_name), self.name(&rename.new_name)))
                    .collect();
                self.rename_tables(&renames)
            }
            ast::Statement::Drop {
                object_type,
                if_exists,
                names,
                table,
                ..
            } => self.drop(*object_type, names, *if_exists, table.as_ref()),
            ast::Statement::CreateType {
                name,
                representation: Some(UserDefinedTypeRepresentation::Enum { labels }),
            } => {
                let values: Vec<&str> = labels.iter().map(|label| label.value.as_str()).collect();
                self.create_enum(name, &values);
                true
            }
            ast::Statement::AlterType(alter) => self.alter_type(alter),
            ast::Statement::CreateSequence { name, if_not_exists, .. } => {
                self.create_sequence(name, *if_not_exists);
                true
            }
            ast::Statement::CreateExtension(extension) => {
                let name = extension.name.value.clone();
                if !self.schema.extensions.iter().any(|e| e.name == name) {
                    let origin = self.origin(self.tokens().line());
                    self.schema.extensions.push(crate::schema::Named {
                        name,
                        origin,
                        data: Default::default(),
                    });
                }
                true
            }
            ast::Statement::Comment {
                object_type,
                object_name,
                comment,
                ..
            } => self.comment(object_type, object_name, comment.as_deref()),
            ast::Statement::CreateView(view) => self.create_view(view),
            _ => false,
        }
    }
}
