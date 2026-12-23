//! One statement's tokens, from sqlparser's tokenizer, and the source text between them. The parser's tree says what a
//! statement declares; the tokens give back an expression exactly as the file writes it, which the tree's own
//! rendering would reformat (`::text` as `::TEXT`).

use sqlparser::keywords::Keyword;
use sqlparser::tokenizer::{Location, Token, TokenWithSpan};

/// The source without its comments, string literals and PostgreSQL dollar-quoted bodies, to look for what only one
/// dialect writes outside them. MySQL's `/*!...*/` comments hold statements mysqldump runs, so they stay.
pub fn code(source: &str) -> String {
    let mut code = String::with_capacity(source.len());
    let mut rest = source;
    while let Some(c) = rest.chars().next() {
        if rest.starts_with("--") {
            rest = rest.find('\n').map_or("", |end| &rest[end..]);
        } else if rest.starts_with("/*") && !rest.starts_with("/*!") {
            rest = rest[2..].find("*/").map_or("", |end| &rest[end + 4..]);
        } else if c == '\'' {
            rest = &rest[string_end(rest)..];
        } else if let Some(tag) = dollar_tag(rest) {
            rest = rest[tag.len()..].find(tag).map_or("", |end| &rest[2 * tag.len() + end..]);
        } else {
            code.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    code
}

/// The length of the string literal `text` starts with, through its closing quote: a quote doubled or after a
/// backslash (mysqldump's escape) is part of it.
fn string_end(text: &str) -> usize {
    let mut chars = text.char_indices().skip(1);
    while let Some((at, c)) = chars.next() {
        match c {
            '\\' => {
                chars.next();
            }
            '\'' if text[at + 1..].starts_with('\'') => {
                chars.next();
            }
            '\'' => return at + 1,
            _ => {}
        }
    }
    text.len()
}

/// The PostgreSQL dollar-quote tag (`$$`, `$body$`) `text` starts with.
fn dollar_tag(text: &str) -> Option<&str> {
    let inner = text.strip_prefix('$')?;
    let name = inner
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .unwrap_or(inner.len());
    (inner[name..].starts_with('$') && !inner.starts_with(|c: char| c.is_ascii_digit())).then(|| &text[..name + 2])
}

/// Byte offsets of the source's lines, to turn token locations into text.
pub struct Source<'a> {
    text: &'a str,
    lines: Vec<usize>,
}

impl<'a> Source<'a> {
    pub fn new(text: &'a str) -> Self {
        let lines = std::iter::once(0).chain(text.match_indices('\n').map(|(at, _)| at + 1)).collect();
        Self { text, lines }
    }

    /// The byte offset of a 1-based line and character column.
    pub fn offset(&self, location: Location) -> usize {
        let start = usize::try_from(location.line)
            .ok()
            .and_then(|line| line.checked_sub(1))
            .and_then(|line| self.lines.get(line).copied());
        let Some(start) = start else {
            return self.text.len();
        };
        let column = usize::try_from(location.column).unwrap_or(1).saturating_sub(1);
        self.text[start..]
            .char_indices()
            .nth(column)
            .map_or(self.text.len(), |(at, _)| start + at)
    }

    pub fn between(&self, from: Location, to: Location) -> &'a str {
        let (from, to) = (self.offset(from), self.offset(to));
        self.text.get(from..to.max(from)).unwrap_or_default()
    }

    /// The rest of the line from `location`, trimmed.
    pub fn line_from(&self, location: Location) -> &'a str {
        let from = self.offset(location);
        self.text[from..].lines().next().unwrap_or_default().trim()
    }
}

/// A statement's tokens, without whitespace and comments.
pub struct Tokens<'s, 'a> {
    source: &'s Source<'a>,
    pub tokens: Vec<TokenWithSpan>,
}

impl<'s, 'a> Tokens<'s, 'a> {
    pub fn new(source: &'s Source<'a>, tokens: Vec<TokenWithSpan>) -> Self {
        Self { source, tokens }
    }

    pub fn len(&self) -> usize {
        self.tokens.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    /// The line the statement starts on.
    pub fn line(&self) -> usize {
        self.tokens
            .first()
            .map_or(0, |token| usize::try_from(token.span.start.line).unwrap_or(0))
    }

    /// The statement's first line, as listed when it isn't read.
    pub fn first_line(&self) -> &'a str {
        self.tokens.first().map_or("", |token| self.source.line_from(token.span.start))
    }

    /// The leading words, upper-cased: `CREATE`, `FUNCTION`, ...
    pub fn words(&self) -> Vec<String> {
        self.tokens
            .iter()
            .map_while(|token| match &token.token {
                Token::Word(word) => Some(word.value.to_ascii_uppercase()),
                _ => None,
            })
            .collect()
    }

    /// The source text of tokens `from..=to`.
    pub fn text(&self, from: usize, to: usize) -> String {
        match (self.tokens.get(from), self.tokens.get(to)) {
            (Some(first), Some(last)) if from <= to => self.source.between(first.span.start, last.span.end).to_owned(),
            _ => String::new(),
        }
    }

    pub fn is(&self, at: usize, token: &Token) -> bool {
        self.tokens.get(at).is_some_and(|t| &t.token == token)
    }

    pub fn keyword(&self, at: usize, keyword: Keyword) -> bool {
        matches!(self.tokens.get(at), Some(TokenWithSpan { token: Token::Word(word), .. }) if word.keyword == keyword)
    }

    /// The `)` that closes the `(` at `open`.
    pub fn closing(&self, open: usize) -> Option<usize> {
        let mut depth = 0usize;
        for (at, token) in self.tokens.iter().enumerate().skip(open) {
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

    /// The indexes in `from..to` outside any parentheses opened in that range;
    /// a `(` at the top level is itself included.
    pub fn top_level(&self, from: usize, to: usize) -> Vec<usize> {
        let mut depth = 0usize;
        let mut found = Vec::new();
        for (at, token) in self.tokens.iter().enumerate().take(to).skip(from) {
            match token.token {
                Token::LParen => {
                    if depth == 0 {
                        found.push(at);
                    }
                    depth += 1;
                }
                Token::RParen => depth = depth.saturating_sub(1),
                _ if depth == 0 => found.push(at),
                _ => {}
            }
        }
        found
    }

    /// The first top-level token in `from..to` that `test` accepts.
    pub fn find(&self, from: usize, to: usize, test: impl Fn(&Token) -> bool) -> Option<usize> {
        self.top_level(from, to).into_iter().find(|&at| test(&self.tokens[at].token))
    }

    pub fn find_keyword(&self, from: usize, to: usize, keyword: Keyword) -> Option<usize> {
        self.find(from, to, |token| matches!(token, Token::Word(word) if word.keyword == keyword))
    }

    /// The first top-level `(` in `from..to`.
    pub fn open(&self, from: usize, to: usize) -> Option<usize> {
        self.find(from, to, |token| *token == Token::LParen)
    }

    /// The ranges `(start, end)`, end exclusive, between top-level commas in `from..to`.
    pub fn items(&self, from: usize, to: usize) -> Vec<(usize, usize)> {
        let mut items = Vec::new();
        let mut start = from;
        for at in self.top_level(from, to) {
            if self.is(at, &Token::Comma) {
                items.push((start, at));
                start = at + 1;
            }
        }
        if start < to {
            items.push((start, to));
        }
        items
    }

    /// The text inside the parentheses that open at `open`; with `unwrap`,
    /// without a further pair around all of it (a `CHECK ((a > 0))`'s own).
    pub fn inside(&self, open: usize, unwrap: bool) -> Option<String> {
        let close = self.closing(open)?;
        let (mut from, mut to) = (open + 1, close.checked_sub(1)?);
        if unwrap && self.is(from, &Token::LParen) && self.closing(from) == Some(to) {
            (from, to) = (from + 1, to - 1);
        }
        Some(self.text(from, to))
    }
}
