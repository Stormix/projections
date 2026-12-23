//! Parse: a file's SQL, in a dialect, as its statements. Each statement is tokenized and parsed on its own, so one the
//! parser doesn't know is a statement without a tree rather than the end of the file.

use crate::batches::{Separators, block, fold, leading_words, masked, separators, tsql_start};
use crate::constants::{BYTE_ORDER_MARK, MAX_PREVIEW_CHARS};
use crate::dialect::Dialect;
use crate::normalize::normalize;
use crate::text::{Source, Tokens};
use anyhow::Result;
use sqlparser::ast;
use sqlparser::parser::Parser;
use sqlparser::tokenizer::{Token, TokenWithSpan, Tokenizer, Whitespace};

/// A comment, where it is and its text without `--`, `#` or `/* */`, trimmed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Comment {
    pub line: usize,
    pub column: usize,
    pub text: String,
}

#[derive(Default)]
struct Chunk {
    tokens: Vec<TokenWithSpan>,
    comments: Vec<Comment>,
    /// The line the statement before it ends on, `0` for the first.
    after: usize,
}

/// A file's SQL, split into statements at their semicolons.
pub struct Script<'a> {
    source: Source<'a>,
    dialect: Dialect,
    chunks: Vec<Chunk>,
}

/// One statement: its tokens (without whitespace and comments), the comments from the end of the one before it to its
/// own end, and what the parser read it as.
pub struct Statement<'s, 'a> {
    pub tokens: Tokens<'s, 'a>,
    pub comments: &'s [Comment],
    after: usize,
    /// The parser's tree, when it read every token: `None` for a statement it doesn't know, or one it read only the
    /// start of.
    pub ast: Option<ast::Statement>,
}

impl<'s, 'a> Statement<'s, 'a> {
    /// The line the statement starts on.
    pub fn line(&self) -> usize {
        self.tokens.line()
    }

    /// The leading words, upper-cased: `CREATE`, `TABLE`, ...
    pub fn words(&self) -> Vec<String> {
        self.tokens.words()
    }

    /// Its kind, as a note names it: `CREATE FUNCTION`, `ALTER TABLE`, from its first word on, past anything before it
    /// (a stray character such as a byte order mark), so a statement that isn't read is still named for what it is.
    pub fn kind(&self) -> String {
        let words: Vec<String> = self
            .tokens
            .tokens
            .iter()
            .skip_while(|token| !matches!(token.token, Token::Word(_)))
            .map_while(|token| match &token.token {
                Token::Word(word) => Some(word.value.to_ascii_uppercase()),
                _ => None,
            })
            .collect();
        kind(&words)
    }

    /// The start of its text, as a list of statements not read shows it: to the end of its first line or of the
    /// statement, whichever is first, and at most [`MAX_PREVIEW_CHARS`] characters.
    pub fn preview(&self) -> String {
        let (Some(first), Some(last)) = (self.tokens.tokens.first(), self.tokens.tokens.last()) else {
            return String::new();
        };
        let text = match first.span.start.line == last.span.end.line {
            true => self.tokens.text(0, self.tokens.len() - 1),
            false => self.tokens.first_line().to_owned(),
        };
        match text.char_indices().nth(MAX_PREVIEW_CHARS) {
            Some((at, _)) => format!("{}…", &text[..at]),
            None => text,
        }
    }

    /// The comments on the lines above it, after the line the statement before it ends on.
    pub fn leading(&self) -> Vec<&'s Comment> {
        let line = self.line();
        self.comments.iter().filter(|c| c.line > self.after && c.line < line).collect()
    }
}

/// A statement's kind, as a note names it: `CREATE FUNCTION`, `ALTER TABLE`.
pub fn kind(words: &[String]) -> String {
    const MODIFIERS: [&str; 12] = [
        "OR",
        "REPLACE",
        "UNIQUE",
        "MATERIALIZED",
        "TEMPORARY",
        "TEMP",
        "UNLOGGED",
        "ONLY",
        "IF",
        "NOT",
        "EXISTS",
        "ON",
    ];
    let mut kept = words.iter().filter(|word| !MODIFIERS.contains(&word.as_str()));
    match (kept.next(), kept.next()) {
        (Some(verb), Some(object)) if matches!(verb.as_str(), "CREATE" | "ALTER" | "DROP" | "COMMENT" | "GRANT") => {
            format!("{verb} {object}")
        }
        (Some(verb), _) => verb.clone(),
        _ => "statement".into(),
    }
}

/// `tokens` without a byte order mark that starts a line, as files concatenated into one leave one before a statement:
/// the tokenizer reads it as a character of its own, or as the start of the word after it. One in a string, a quoted
/// name or a comment is part of its token's text, and stays.
fn unmarked(tokens: Vec<TokenWithSpan>) -> Vec<TokenWithSpan> {
    tokens
        .into_iter()
        .filter_map(|mut token| {
            if token.span.start.column != 1 {
                return Some(token);
            }
            match &token.token {
                Token::Char(BYTE_ORDER_MARK) => None,
                Token::Word(word) if word.quote_style.is_none() && word.value.starts_with(BYTE_ORDER_MARK) => {
                    let value = &word.value[BYTE_ORDER_MARK.len_utf8()..];
                    token.token = Token::make_word(value, None);
                    token.span.start.column += 1;
                    Some(token)
                }
                _ => Some(token),
            }
        })
        .collect()
}

fn comment(token: &TokenWithSpan) -> Option<Comment> {
    let text = match &token.token {
        Token::Whitespace(Whitespace::SingleLineComment { comment, .. }) => comment.trim(),
        Token::Whitespace(Whitespace::MultiLineComment(comment)) => comment.trim(),
        _ => return None,
    };
    Some(Comment {
        line: usize::try_from(token.span.start.line).unwrap_or_default(),
        column: usize::try_from(token.span.start.column).unwrap_or_default(),
        text: text.to_owned(),
    })
}

/// Text of a SQL file the tokenizer can't read (an unclosed string or comment), and where: what [`Script::parse`]
/// fails with, read as `path:line: message`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyntaxError {
    /// The path [`Script::parse`] was given.
    pub path: String,
    pub line: usize,
    pub message: String,
}

impl std::fmt::Display for SyntaxError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}:{}: {}", self.path, self.line, self.message)
    }
}

impl std::error::Error for SyntaxError {}

impl<'a> Script<'a> {
    /// The statements of `source`, from the file `path`, tokenized in `dialect`, its unquoted identifiers folded to the
    /// case the database names them in; text the tokenizer can't read (an unclosed string or comment) fails, with its
    /// line.
    pub fn parse(source: &'a str, path: &str, dialect: Dialect) -> Result<Self> {
        Self::read(source, path, dialect, true)
    }

    /// The statements of a database's dump (pg_dump's, mysqldump's or sqlite3's), as its tool wrote them: its names
    /// as written, and its statements split at semicolons alone, `DELIMITER` lines among them.
    pub fn parse_dump(source: &'a str, path: &str, dialect: Dialect) -> Result<Self> {
        Self::read(source, path, dialect, false)
    }

    /// Reads `source`; `native` folds names and splits batches as the dialect's own tools do, else neither.
    fn read(source: &'a str, path: &str, dialect: Dialect, native: bool) -> Result<Self> {
        let parser = dialect.parser();
        let separators = match native {
            true => separators(source, dialect),
            false => Separators::default(),
        };
        let text = masked(source, &separators.ranges);
        let tokens = Tokenizer::new(&*parser, &text)
            .tokenize_with_location()
            .map(unmarked)
            .map_err(|error| SyntaxError {
                path: path.to_owned(),
                line: usize::try_from(error.location.line).unwrap_or_default(),
                message: error.message,
            })?;
        let lines = Source::new(source);
        let mut boundaries = separators.ranges.iter().map(|(start, _)| *start).peekable();
        let line_of = |offset: usize| source[..offset].matches('\n').count() + 1;
        let mut chunks = Vec::new();
        let mut chunk = Chunk::default();
        let (mut depth, mut last_line) = (0usize, 0u64);
        let flush = |chunk: &mut Chunk, chunks: &mut Vec<Chunk>, after: usize| {
            if !chunk.tokens.is_empty() {
                chunks.push(std::mem::replace(chunk, Chunk { after, ..Chunk::default() }));
            } else {
                chunk.after = after;
            }
        };
        // The word after each token, for T-SQL's statements that need no semicolons.
        let next_words: Vec<Option<String>> = {
            let mut next = None;
            let mut found = vec![None; tokens.len()];
            for (at, token) in tokens.iter().enumerate().rev() {
                found[at] = next.clone();
                match &token.token {
                    Token::Word(word) => next = Some(word.value.to_ascii_uppercase()),
                    Token::Whitespace(_) => {}
                    _ => next = None,
                }
            }
            found
        };
        for (at, mut token) in tokens.into_iter().enumerate() {
            let offset = lines.offset(token.span.start);
            while boundaries.peek().is_some_and(|boundary| *boundary <= offset) {
                let boundary = boundaries.next().expect("peeked");
                flush(&mut chunk, &mut chunks, line_of(boundary));
                depth = 0;
            }
            let words = || leading_words(&chunk.tokens);
            match &token.token {
                Token::SemiColon => {
                    let in_block = separators.blocks.iter().any(|(from, to)| (*from..*to).contains(&offset));
                    if !in_block && !block(&words(), dialect) {
                        flush(&mut chunk, &mut chunks, usize::try_from(token.span.end.line).unwrap_or_default());
                        depth = 0;
                    } else {
                        chunk.tokens.push(token);
                    }
                    continue;
                }
                Token::Whitespace(_) => {
                    chunk.comments.extend(comment(&token));
                    continue;
                }
                Token::LParen => depth += 1,
                Token::RParen => depth = depth.saturating_sub(1),
                Token::Word(word)
                    if dialect == Dialect::MsSql && depth == 0 && !chunk.tokens.is_empty() && token.span.start.line > last_line =>
                {
                    let upper = word.value.to_ascii_uppercase();
                    let words = words();
                    let next = next_words[at].as_deref();
                    if word.quote_style.is_none() && tsql_start(&upper, next, &words) && !block(&words, dialect) {
                        let after = usize::try_from(last_line).unwrap_or_default();
                        flush(&mut chunk, &mut chunks, after);
                    }
                }
                _ => {}
            }
            last_line = token.span.end.line;
            if native {
                fold(&mut token, dialect);
            }
            chunk.tokens.push(token);
        }
        if !chunk.tokens.is_empty() {
            chunks.push(chunk);
        }
        for chunk in &mut chunks {
            chunk.tokens = normalize(std::mem::take(&mut chunk.tokens), dialect);
        }
        Ok(Script {
            source: Source::new(source),
            dialect,
            chunks,
        })
    }

    pub fn dialect(&self) -> Dialect {
        self.dialect
    }

    /// The source, to read the text between tokens.
    pub fn source(&self) -> &Source<'a> {
        &self.source
    }

    /// Each statement, parsed.
    pub fn statements(&self) -> impl Iterator<Item = Statement<'_, 'a>> {
        let parser = self.dialect.parser();
        self.chunks.iter().map(move |chunk| {
            let tokens = Tokens::new(&self.source, chunk.tokens.clone());
            let ast = parse(&*parser, &tokens);
            Statement {
                tokens,
                comments: &chunk.comments,
                after: chunk.after,
                ast,
            }
        })
    }
}

/// The tree of a statement's `tokens`, when the parser reads all of them.
fn parse(dialect: &dyn sqlparser::dialect::Dialect, tokens: &Tokens) -> Option<ast::Statement> {
    let mut parser = Parser::new(dialect).with_tokens_with_locations(tokens.tokens.clone());
    let statement = parser.parse_statement().ok()?;
    let mut rest = Vec::new();
    loop {
        match parser.next_token().token {
            Token::EOF => break,
            Token::Word(word) => rest.push(word.value.to_ascii_uppercase()),
            other => rest.push(other.to_string()),
        }
    }
    // pg_dump ends a materialized view `WITH NO DATA`, which the parser leaves.
    let materialized = matches!(&statement, ast::Statement::CreateView(view) if view.materialized);
    let complete = rest.is_empty() || materialized && (rest == ["WITH", "NO", "DATA"] || rest == ["WITH", "DATA"]);
    complete.then_some(statement)
}
