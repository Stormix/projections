//! Normalize: a statement's tokens as the parser reads them, for syntax a dialect writes that sqlparser doesn't parse
//! and that changes nothing the schema shows. Each rewrite keeps every token's place in the file, so what's read from
//! a statement still points at its text.
//!
//! - SQL Server: `CLUSTERED` and `NONCLUSTERED`; a table's or index's filegroup (`ON [PRIMARY]`, `TEXTIMAGE_ON`) and
//!   storage options (`WITH (PAD_INDEX = OFF)`) after a closing parenthesis; `FOREIGN KEY` before a column's
//!   `REFERENCES`; `ADD a int, b int`, which adds each column; and in `CREATE TABLE`'s list, a comma before its closing
//!   parenthesis and a table constraint after a column without a comma, both of which SQL Server accepts
//!   ([`lists`]).
//! - Oracle: `ADD (a NUMBER, b DATE)` and `MODIFY (a NUMBER)`, which add or change each column; and `DROP TABLE`'s
//!   `CASCADE CONSTRAINTS` and `PURGE`.

use crate::dialect::Dialect;
use sqlparser::keywords::Keyword;
use sqlparser::tokenizer::{Span, Token, TokenWithSpan};

mod lists;

fn keyword(token: &TokenWithSpan, keyword: Keyword) -> bool {
    matches!(&token.token, Token::Word(word) if word.keyword == keyword && word.quote_style.is_none())
}

fn word(token: &TokenWithSpan, text: &str) -> bool {
    matches!(&token.token, Token::Word(word) if word.quote_style.is_none() && word.value.eq_ignore_ascii_case(text))
}

/// A token the rewrite adds, at the place of `at`, taking no text of its own.
fn added(token: Token, at: &TokenWithSpan) -> TokenWithSpan {
    TokenWithSpan::new(token, Span::new(at.span.start, at.span.start))
}

/// The index of the `)` that closes the `(` at `open`.
fn closing(tokens: &[TokenWithSpan], open: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (at, token) in tokens.iter().enumerate().skip(open) {
        match token.token {
            Token::LParen => depth += 1,
            Token::RParen => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
    }
    None
}

/// The words a statement starts with: `ALTER TABLE`, `DROP TABLE`.
fn starts(tokens: &[TokenWithSpan], first: Keyword, second: Keyword) -> bool {
    tokens.first().is_some_and(|t| keyword(t, first)) && tokens.get(1).is_some_and(|t| keyword(t, second))
}

/// `tokens`, rewritten as the parser reads them in `dialect`.
pub fn normalize(tokens: Vec<TokenWithSpan>, dialect: Dialect) -> Vec<TokenWithSpan> {
    match dialect {
        Dialect::MsSql => tsql(lists::create_table(tokens)),
        Dialect::Oracle => oracle(tokens),
        _ => tokens,
    }
}

fn tsql(tokens: Vec<TokenWithSpan>) -> Vec<TokenWithSpan> {
    let alter = starts(&tokens, Keyword::ALTER, Keyword::TABLE);
    let mut kept: Vec<TokenWithSpan> = Vec::with_capacity(tokens.len());
    let (mut at, mut depth, mut adding) = (0, 0usize, false);
    while at < tokens.len() {
        let token = &tokens[at];
        let after_paren = kept.last().is_some_and(|t| t.token == Token::RParen);
        let next = tokens.get(at + 1);
        if word(token, "CLUSTERED") || word(token, "NONCLUSTERED") {
            at += 1;
            continue;
        }
        // A filegroup: `ON [PRIMARY]`, `TEXTIMAGE_ON [PRIMARY]`, not `ON DELETE` or `ON UPDATE`.
        let filegroup = keyword(token, Keyword::ON)
            && after_paren
            && next.is_some_and(|n| !keyword(n, Keyword::DELETE) && !keyword(n, Keyword::UPDATE));
        if filegroup || word(token, "TEXTIMAGE_ON") {
            at += 2;
            continue;
        }
        // Storage options after a column list: `WITH (PAD_INDEX = OFF, ...)`.
        if keyword(token, Keyword::WITH) && after_paren && next.is_some_and(|n| n.token == Token::LParen) {
            at = closing(&tokens, at + 1).map_or(tokens.len(), |close| close + 1);
            continue;
        }
        if keyword(token, Keyword::FOREIGN)
            && next.is_some_and(|n| keyword(n, Keyword::KEY))
            && tokens.get(at + 2).is_some_and(|n| keyword(n, Keyword::REFERENCES))
        {
            at += 2;
            continue;
        }
        match &token.token {
            Token::LParen => depth += 1,
            Token::RParen => depth = depth.saturating_sub(1),
            _ => {}
        }
        if alter && depth == 0 {
            if keyword(token, Keyword::ADD) {
                adding = next.is_some_and(|n| {
                    !keyword(n, Keyword::CONSTRAINT)
                        && !keyword(n, Keyword::PRIMARY)
                        && !keyword(n, Keyword::UNIQUE)
                        && !keyword(n, Keyword::FOREIGN)
                        && !keyword(n, Keyword::CHECK)
                });
            } else if matches!(token.token, Token::Comma) && adding && next.is_some_and(|n| !keyword(n, Keyword::ADD)) {
                kept.push(token.clone());
                kept.push(added(Token::make_keyword("ADD"), &tokens[at + 1]));
                at += 1;
                continue;
            }
        }
        kept.push(token.clone());
        at += 1;
    }
    kept
}

fn oracle(tokens: Vec<TokenWithSpan>) -> Vec<TokenWithSpan> {
    if starts(&tokens, Keyword::DROP, Keyword::TABLE) {
        let mut kept = tokens;
        kept.retain(|t| !keyword(t, Keyword::PURGE) && !word(t, "CONSTRAINTS"));
        return kept;
    }
    if !starts(&tokens, Keyword::ALTER, Keyword::TABLE) {
        return tokens;
    }
    let mut kept: Vec<TokenWithSpan> = Vec::with_capacity(tokens.len());
    let mut at = 0;
    while at < tokens.len() {
        let token = &tokens[at];
        let list = (keyword(token, Keyword::ADD) || keyword(token, Keyword::MODIFY))
            && tokens.get(at + 1).is_some_and(|t| t.token == Token::LParen)
            && tokens.get(at + 2).is_some_and(|t| {
                matches!(&t.token, Token::Word(_))
                    && ![
                        Keyword::CONSTRAINT,
                        Keyword::PRIMARY,
                        Keyword::UNIQUE,
                        Keyword::FOREIGN,
                        Keyword::CHECK,
                    ]
                    .iter()
                    .any(|k| keyword(t, *k))
            });
        let Some(close) = list.then(|| closing(&tokens, at + 1)).flatten() else {
            kept.push(token.clone());
            at += 1;
            continue;
        };
        // `ADD (a NUMBER, b DATE)` is `ADD a NUMBER, ADD b DATE`.
        let verb = token.token.clone();
        kept.push(token.clone());
        let mut depth = 0usize;
        for inner in &tokens[at + 2..close] {
            match inner.token {
                Token::LParen => depth += 1,
                Token::RParen => depth = depth.saturating_sub(1),
                Token::Comma if depth == 0 => {
                    kept.push(inner.clone());
                    kept.push(added(verb.clone(), inner));
                    continue;
                }
                _ => {}
            }
            kept.push(inner.clone());
        }
        at = close + 1;
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlparser::parser::Parser;
    use sqlparser::tokenizer::Tokenizer;

    fn parses(sql: &str, dialect: Dialect) -> String {
        let parser = dialect.parser();
        let tokens: Vec<TokenWithSpan> = Tokenizer::new(&*parser, sql)
            .tokenize_with_location()
            .unwrap()
            .into_iter()
            .filter(|t| !matches!(t.token, Token::Whitespace(_)))
            .collect();
        let mut parser = Parser::new(&*parser).with_tokens_with_locations(normalize(tokens, dialect));
        parser
            .parse_statement()
            .map(|s| s.to_string())
            .unwrap_or_else(|e| format!("ERR {e}"))
    }

    #[test]
    fn reads_tsql_storage_clauses_and_lists_of_columns() {
        for sql in [
            "CREATE NONCLUSTERED INDEX [IX] ON [dbo].[Orders] ([CustomerId] ASC) INCLUDE ([Total]) WITH (ONLINE = ON) ON [PRIMARY]",
            "CREATE TABLE [dbo].[T] ([Id] INT NOT NULL, CONSTRAINT [PK_T] PRIMARY KEY CLUSTERED ([Id] ASC) WITH (PAD_INDEX = OFF) ON [PRIMARY]) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]",
            "CREATE TABLE Orders (CustomerId int NOT NULL CONSTRAINT FK_O FOREIGN KEY REFERENCES Customers (Id) ON DELETE CASCADE)",
        ] {
            assert!(
                !parses(sql, Dialect::MsSql).starts_with("ERR"),
                "{sql}: {}",
                parses(sql, Dialect::MsSql)
            );
        }
        let added = parses(
            "ALTER TABLE dbo.Orders ADD Total DECIMAL(10, 2) NULL, Note NVARCHAR(50) NULL",
            Dialect::MsSql,
        );
        assert!(added.contains("ADD COLUMN Note") || added.contains("ADD Note"), "{added}");
    }

    #[test]
    fn reads_oracle_lists_of_columns_and_drop_options() {
        let added = parses(
            "ALTER TABLE books ADD (language VARCHAR2(8) DEFAULT 'en' NOT NULL, pages NUMBER(5))",
            Dialect::Oracle,
        );
        assert!(added.contains("pages"), "{added}");
        assert!(!parses("ALTER TABLE books MODIFY (title VARCHAR2(1000 CHAR))", Dialect::Oracle).starts_with("ERR"));
        assert!(!parses("DROP TABLE legacy CASCADE CONSTRAINTS PURGE", Dialect::Oracle).starts_with("ERR"));
    }
}
