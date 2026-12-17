use super::Dialect;
use sqlparser::dialect::{MySqlDialect, PostgreSqlDialect, SQLiteDialect};
use sqlparser::tokenizer::{Location, Token, Tokenizer};

pub(super) fn without_brackets(sql_type: &str) -> (&str, u64) {
    let mut base = sql_type.trim_end();
    let mut dimensions = 0;
    while let Some(rest) = base.strip_suffix("[]") {
        base = rest.trim_end();
        dimensions += 1;
    }
    (base, dimensions)
}

/// Normalize `numeric(8, 2)` to `numeric(8,2)` without changing quoted enum values.
pub(super) fn compact_arguments(sql_type: &str) -> String {
    let Some(open) = sql_type.find('(') else {
        return sql_type.to_owned();
    };
    let (name, arguments) = sql_type.split_at(open);
    let mut compact = String::from(name);
    let mut quoted = false;
    let mut characters = arguments.chars().peekable();
    while let Some(character) = characters.next() {
        compact.push(character);
        match character {
            '\'' => quoted = !quoted,
            ',' if !quoted => {
                while characters.peek() == Some(&' ') {
                    characters.next();
                }
            }
            _ => {}
        }
    }
    compact
}

/// 0.x can qualify column references with their own table in checks and partial indexes.
pub(super) fn unqualified(dialect: Dialect, expression: &str, table: &str) -> String {
    let dialect: &dyn sqlparser::dialect::Dialect = match dialect {
        Dialect::Postgresql => &PostgreSqlDialect {},
        Dialect::Mysql => &MySqlDialect {},
        Dialect::Sqlite => &SQLiteDialect {},
    };
    let Ok(mut tokens) = Tokenizer::new(dialect, expression).tokenize_with_location() else {
        return expression.to_owned();
    };
    tokens.retain(|t| !matches!(t.token, Token::Whitespace(_)));
    let mut qualifiers = tokens
        .windows(3)
        .enumerate()
        .filter_map(|(i, parts)| {
            let Token::Word(name) = &parts[0].token else { return None };
            if name.quote_style.is_none()
                || name.value != table
                || parts[1].token != Token::Period
                || !matches!(parts[2].token, Token::Word(_))
                || (i > 0 && tokens[i - 1].token == Token::Period)
                || tokens.get(i + 3).is_some_and(|t| t.token == Token::Period)
                || parts[0].span.end != parts[1].span.start
            {
                return None;
            }
            Some(parts[0].span.start..parts[1].span.end)
        })
        .peekable();

    // Keep the original spelling, comments and whitespace outside the matched spans.
    let mut at = Location::new(1, 1);
    let mut text = String::with_capacity(expression.len());
    for ch in expression.chars() {
        if qualifiers.peek().is_some_and(|span| at == span.end) {
            qualifiers.next();
        }
        if !qualifiers.peek().is_some_and(|span| span.contains(&at)) {
            text.push(ch);
        }
        if ch == '\n' {
            at = Location::new(at.line + 1, 1);
        } else {
            at.column += 1;
        }
    }
    text
}
