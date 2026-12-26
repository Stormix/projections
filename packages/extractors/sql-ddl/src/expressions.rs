//! Rewrites column references while retaining the source spelling of the rest of an expression.

use crate::dialect::Dialect;
use crate::names::{split, unquoted};
use crate::schema::Table;
use crate::text::Source;
use serde_json::Value;
use sqlparser::ast::{AccessExpr, Expr, Ident, Statement, Visit, visit_expressions};
use sqlparser::parser::Parser;
use sqlparser::tokenizer::Token;
use std::borrow::Cow;
use std::collections::HashSet;
use std::ops::ControlFlow;

/// Fold an unquoted PostgreSQL identifier as PostgreSQL reads it.
fn name(ident: &Ident, dialect: Dialect) -> Cow<'_, str> {
    if dialect == Dialect::Postgres && ident.quote_style.is_none() {
        return Cow::Owned(ident.value.to_ascii_lowercase());
    }
    Cow::Borrowed(&ident.value)
}

pub(crate) fn rename(table: &mut Table, dialect: Dialect, from: &Ident, to: &Ident) {
    if !matches!(dialect, Dialect::Postgres | Dialect::Sqlite) {
        return;
    }
    let parser = dialect.parser();
    // SQLite accepts a string token in the DDL name slot, but not as a column reference.
    let replacement = if dialect == Dialect::Sqlite && to.quote_style == Some('\'') {
        Ident::with_quote('"', &to.value).to_string()
    } else {
        to.to_string()
    };
    let table_name = unquoted(split(&table.name).1);
    let from = name(from, dialect);
    let same = |left: &str, right: &str| crate::schema::same(left, right, table.case_insensitive);
    let reference = |ident: &Ident| same(&name(ident, dialect), &from);
    let own_table = |ident: &Ident| same(&name(ident, dialect), &table_name);
    let expression = |text: &mut String| {
        if let Ok(mut reader) = Parser::new(parser.as_ref()).try_with_sql(text)
            && let Ok(expr) = reader.parse_expr()
            && reader.peek_token().token == Token::EOF
        {
            *text = patch(text, &expr, reference, own_table, &replacement, dialect);
        }
    };
    for column in &mut table.columns {
        if let Some(generated) = &mut column.generated {
            expression(&mut generated.expression);
        }
    }
    for constraint in &mut table.constraints {
        if let Some(Value::String(predicate)) = constraint.data.get_mut("where") {
            expression(predicate);
        }
        if let Some(Value::String(text)) = constraint.data.get_mut("expression") {
            match constraint.kind {
                "check" => expression(text),
                "index" | "unique" => {
                    // The expression field contains the entire key list, including order and operator classes.
                    const PREFIX: &str = "CREATE INDEX ix ON t (";
                    let wrapped = format!("{PREFIX}{text})");
                    if let Ok(statements) = Parser::parse_sql(parser.as_ref(), &wrapped)
                        && let [Statement::CreateIndex(index)] = statements.as_slice()
                    {
                        let updated = patch(&wrapped, &index.columns, reference, own_table, &replacement, dialect);
                        *text = updated[PREFIX.len()..updated.len() - 1].to_owned();
                    }
                }
                _ => {}
            }
        }
        if let Some(Value::Array(include)) = constraint.data.get_mut("include") {
            for column in include {
                if column.as_str().is_some_and(|column| same(column, &from)) {
                    *column = Value::String(to.value.clone());
                }
            }
        }
    }
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '$') || !c.is_ascii()
}

/// A standalone U& can introduce a Unicode identifier; the end of nu& cannot.
fn unicode_prefix(left: &str) -> bool {
    left.strip_suffix("u&")
        .or_else(|| left.strip_suffix("U&"))
        .is_some_and(|prefix| !prefix.ends_with(word))
}

/// Replace only the source ranges of identifiers the parser recognized as column references.
fn patch(
    text: &str,
    tree: &impl Visit,
    reference: impl Fn(&Ident) -> bool,
    own_table: impl Fn(&Ident) -> bool,
    replacement: &str,
    dialect: Dialect,
) -> String {
    let source = Source::new(text);
    let mut ranges = Vec::new();
    let mut fields = HashSet::new();
    let _ = visit_expressions(tree, |expr| {
        let ident = match expr {
            // The visitor also descends into the selector of (rec).field. Its root and
            // any subscript expressions can name columns, but the selector cannot.
            Expr::CompoundFieldAccess { access_chain, .. } => {
                for access in access_chain {
                    if let AccessExpr::Dot(Expr::Identifier(field)) = access {
                        fields.insert(field.span.start);
                    }
                }
                None
            }
            Expr::Identifier(ident) if !fields.contains(&ident.span.start) => Some(ident),
            Expr::CompoundIdentifier(parts) => match parts.as_slice() {
                // A qualified column ends in table.column, even when schema and table
                // share a name. PostgreSQL composite access uses (table.column).field.
                [.., owner, ident] if own_table(owner) => Some(ident),
                _ => None,
            },
            _ => None,
        };
        if let Some(ident) = ident.filter(|ident| reference(ident)) {
            let start = source.offset(ident.span.start);
            let end = source.offset(ident.span.end);
            if start < end {
                ranges.push((start, end));
            }
        }
        ControlFlow::<()>::Continue(())
    });
    ranges.sort_unstable();
    ranges.dedup();
    let mut updated = text.to_owned();
    for (start, end) in ranges.into_iter().rev() {
        // sqlparser splits PostgreSQL U&"name" into U, & and "name". Never rename
        // that U as a column, and replace the prefix along with the quoted name.
        let postgres = dialect == Dialect::Postgres;
        if postgres && text[start..end].eq_ignore_ascii_case("u") && text[end..].starts_with("&\"") {
            continue;
        }
        let start = if postgres && text[start..end].starts_with('"') && unicode_prefix(&text[..start]) {
            start - "U&".len()
        } else {
            start
        };
        // Removing delimiters can turn NOT"flag" into a single identifier.
        let left = &text[..start];
        let right = &updated[end..];
        // In PostgreSQL, U&"name" is a Unicode identifier, not a bitwise AND.
        let before =
            left.ends_with(word) && replacement.starts_with(word) || postgres && replacement.starts_with('"') && unicode_prefix(left);
        let after = right.starts_with(word) && replacement.ends_with(word)
            || postgres && replacement.eq_ignore_ascii_case("u") && (right.starts_with("&\"") || right.starts_with("&'"));
        updated.replace_range(start..end, replacement);
        if after {
            updated.insert(start + replacement.len(), ' ');
        }
        if before {
            updated.insert(start, ' ');
        }
    }
    updated
}
