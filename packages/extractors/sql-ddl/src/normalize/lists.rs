//! SQL Server's `CREATE TABLE` list as it reads it: a comma before the list's closing parenthesis is passed over, and a
//! table constraint right after a column, without a comma between, is the list's next item. PostgreSQL, MySQL, SQLite
//! and Oracle reject both, so only the SQL Server dialect reads them so.

use super::{added, keyword, starts, word};
use sqlparser::keywords::Keyword;
use sqlparser::tokenizer::{Token, TokenWithSpan};

/// `tokens`, a `CREATE TABLE`'s list rewritten with the commas SQL Server doesn't need: none before its closing
/// parenthesis, and one before a table constraint that follows a column. Any other statement is as it was.
pub(super) fn create_table(tokens: Vec<TokenWithSpan>) -> Vec<TokenWithSpan> {
    if !starts(&tokens, Keyword::CREATE, Keyword::TABLE) {
        return tokens;
    }
    let mut kept: Vec<TokenWithSpan> = Vec::with_capacity(tokens.len());
    let mut depth = 0usize;
    for (at, token) in tokens.iter().enumerate() {
        match token.token {
            Token::LParen => depth += 1,
            Token::RParen => depth = depth.saturating_sub(1),
            _ => {}
        }
        if depth == 1 {
            let closes = tokens.get(at + 1).is_some_and(|next| next.token == Token::RParen);
            if token.token == Token::Comma && closes {
                continue;
            }
            if !separated(&kept) && table_constraint(&tokens, at) {
                kept.push(added(Token::Comma, token));
            }
        }
        kept.push(token.clone());
    }
    kept
}

/// Whether what's kept so far needs no comma before the next item: it ends with a comma, the list's opening, or a
/// constraint's name, which its key follows.
fn separated(kept: &[TokenWithSpan]) -> bool {
    let last = kept.last().is_some_and(|t| matches!(t.token, Token::Comma | Token::LParen));
    last || kept.iter().rev().nth(1).is_some_and(|t| keyword(t, Keyword::CONSTRAINT))
}

/// Whether a table constraint starts at `at`: `[CONSTRAINT <name>] PRIMARY KEY`, `UNIQUE` or `FOREIGN KEY` with a list
/// of columns. A column's own constraint never has one, so one with a list after a column is the table's.
fn table_constraint(tokens: &[TokenWithSpan], at: usize) -> bool {
    let at = match tokens.get(at) {
        Some(token) if keyword(token, Keyword::CONSTRAINT) => at + 2,
        _ => at,
    };
    let Some(token) = tokens.get(at) else { return false };
    let mut list = if keyword(token, Keyword::PRIMARY) || keyword(token, Keyword::FOREIGN) {
        match tokens.get(at + 1) {
            Some(next) if keyword(next, Keyword::KEY) => at + 2,
            _ => return false,
        }
    } else if keyword(token, Keyword::UNIQUE) {
        at + 1
    } else {
        return false;
    };
    while tokens.get(list).is_some_and(|t| word(t, "CLUSTERED") || word(t, "NONCLUSTERED")) {
        list += 1;
    }
    tokens.get(list).is_some_and(|t| t.token == Token::LParen)
}
