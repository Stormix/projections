//! A TypeScript tokenizer, enough to find decorators, classes and calls without the TypeScript compiler: it skips
//! comments, and reads strings, template literals (with their substitutions) and regular expression literals as one
//! token each, so a `@Get(` inside any of them is never read as a decorator. A template literal's substitutions are
//! read as code (their regular expressions included) and discarded; [`template`] reads one literal's parts again when
//! a path is built from it. Each opening bracket records where its closing one
//! is, so the scanner never searches for it, and nesting deeper than [`MAX_NESTING`] is an error rather than a stack
//! overflow.

mod literals;

use crate::constants::MAX_NESTING;
use anyhow::{Result, bail};

/// What a token is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// An identifier or keyword, `#private` names included.
    Ident,
    /// A `'…'` or `"…"` string.
    Str,
    /// A `` `…` `` template literal.
    Template,
    Number,
    /// A `/…/flags` regular expression literal.
    Regex,
    /// Punctuation or an operator.
    Punct,
}

/// One token of a source file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Token {
    pub kind: Kind,
    /// Its text, as written.
    pub text: String,
    /// A string's value, or a template literal's when it has no substitutions.
    pub value: Option<String>,
    /// The line it starts on, from 1.
    pub line: usize,
    /// Whether whitespace or a comment comes before it.
    pub spaced: bool,
    /// For an opening bracket (`(`, `[` or `{`), how many tokens after it the bracket that closes it is; `None` when
    /// nothing closes it.
    pub closer: Option<usize>,
}

impl Token {
    /// Whether it is the punctuation `text`.
    pub fn is(&self, text: &str) -> bool {
        self.kind == Kind::Punct && self.text == text
    }

    /// Whether it is the identifier or keyword `text`.
    pub fn is_word(&self, text: &str) -> bool {
        self.kind == Kind::Ident && self.text == text
    }
}

/// Operators read as one token, longest first.
const OPERATORS: [&str; 16] = [
    "...", "===", "!==", "=>", "?.", "++", "--", "&&", "||", "??", "==", "!=", "<=", ">=", "**", "::",
];

/// Keywords after which a `/` starts a regular expression rather than a division.
const BEFORE_EXPRESSION: [&str; 14] = [
    "return",
    "typeof",
    "instanceof",
    "in",
    "of",
    "new",
    "delete",
    "void",
    "throw",
    "case",
    "do",
    "else",
    "yield",
    "await",
];

/// Keywords whose parenthesized head a statement follows, so a `/` after its `)` starts a regular expression.
const CONTROL: [&str; 4] = ["if", "while", "for", "with"];

/// The tokens of `source`; an error names the line of a string, template literal or comment that never ends, or of
/// brackets and substitutions nested deeper than [`MAX_NESTING`].
pub fn tokenize(source: &str) -> Result<Vec<Token>> {
    let mut lexer = Lexer {
        chars: source.chars().collect(),
        at: 0,
        line: 1,
        tokens: Vec::new(),
        spaced: false,
        open: Vec::new(),
        closes: Vec::new(),
        control: false,
        outer: 0,
        parts: None,
    };
    lexer.skip_shebang();
    lexer.run(false)?;
    Ok(lexer.tokens)
}

/// A template literal's parts: the text around its substitutions, escapes read, and each substitution as written.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Template {
    /// The text before, between and after the substitutions: one more than there are substitutions.
    pub texts: Vec<String>,
    /// Each `${…}` substitution's code, as written.
    pub substitutions: Vec<String>,
}

/// The parts of the template literal `text` is (a [`Kind::Template`] token's text), or `None` when it is something else.
pub fn template(text: &str) -> Option<Template> {
    let mut lexer = Lexer {
        chars: text.chars().collect(),
        at: 0,
        line: 1,
        tokens: Vec::new(),
        spaced: false,
        open: Vec::new(),
        closes: Vec::new(),
        control: false,
        outer: 0,
        parts: Some(Template::default()),
    };
    if lexer.peek(0) != Some('`') {
        return None;
    }
    lexer.template().ok()?;
    if lexer.at != lexer.chars.len() {
        return None;
    }
    lexer.parts
}

pub(crate) struct Lexer {
    chars: Vec<char>,
    at: usize,
    line: usize,
    tokens: Vec<Token>,
    spaced: bool,
    /// The brackets open in [`Lexer::tokens`]: each one's index, and whether it opens a control statement's head.
    open: Vec<(usize, bool)>,
    /// Whether the last token is the `)` that closes a control statement's head.
    control: bool,
    /// How deep the enclosing template substitutions and their brackets nest.
    outer: usize,
    /// Where a regular expression's body read from each position, in or out of a `[…]` class, closes (or that it
    /// doesn't): each position is read at most twice however many `/` try to start one, so scanning stays linear.
    closes: Vec<u32>,
    /// The parts of the outermost template literal, when [`template`] reads one.
    parts: Option<Template>,
}

fn ident_start(c: char) -> bool {
    c == '_' || c == '$' || c.is_alphabetic()
}

fn ident_part(c: char) -> bool {
    ident_start(c) || c.is_alphanumeric() || c == '\u{200c}' || c == '\u{200d}'
}

impl Lexer {
    fn peek(&self, ahead: usize) -> Option<char> {
        self.chars.get(self.at + ahead).copied()
    }

    fn skip_shebang(&mut self) {
        if self.peek(0) == Some('#') && self.peek(1) == Some('!') {
            while self.peek(0).is_some_and(|c| c != '\n') {
                self.at += 1;
            }
        }
    }

    /// Reads tokens to the end, or, for a substitution (`substitution`), past the `}` that closes it.
    fn run(&mut self, substitution: bool) -> Result<()> {
        let line = self.line;
        while let Some(c) = self.peek(0) {
            if self.skip_space(c)? {
                continue;
            }
            if substitution && c == '}' && self.open.is_empty() {
                self.at += 1;
                return Ok(());
            }
            let (start, line) = (self.at, self.line);
            let spaced = std::mem::take(&mut self.spaced);
            let (kind, value) = self.token(c)?;
            let text = self.chars[start..self.at].iter().collect();
            self.push(Token {
                kind,
                text,
                value,
                line,
                spaced,
                closer: None,
            })?;
        }
        if substitution {
            bail!("line {line}: a template literal's substitution never ends");
        }
        Ok(())
    }

    /// Adds `token`, matching brackets as they close.
    fn push(&mut self, token: Token) -> Result<()> {
        let index = self.tokens.len();
        self.control = false;
        if token.kind == Kind::Punct {
            match token.text.as_str() {
                "(" | "[" | "{" => {
                    if self.outer + self.open.len() >= MAX_NESTING {
                        bail!("line {}: brackets nest deeper than {MAX_NESTING}", token.line);
                    }
                    let control = token.text == "(" && self.control_head();
                    self.open.push((index, control));
                }
                ")" | "]" | "}" => {
                    if let Some((opener, control)) = self.open.pop() {
                        self.tokens[opener].closer = Some(index - opener);
                        self.control = control && token.text == ")";
                    }
                }
                _ => {}
            }
        }
        self.tokens.push(token);
        Ok(())
    }

    /// Whether a `(` here opens a control statement's head: the last token is `if`, `while`, `for` or `with`, and not a
    /// member's name (`obj.if(4)`).
    fn control_head(&self) -> bool {
        let keyword = self.tokens.last().is_some_and(|last| CONTROL.iter().any(|word| last.is_word(word)));
        keyword && !self.property(1)
    }

    /// Reads a template literal's `${…}` substitution, past the `}` that closes it, as code of its own whose tokens
    /// are discarded.
    pub(super) fn substitution(&mut self) -> Result<()> {
        let depth = self.outer + self.open.len() + 1;
        if depth >= MAX_NESTING {
            bail!("line {}: template literals nest deeper than {MAX_NESTING}", self.line);
        }
        let tokens = std::mem::take(&mut self.tokens);
        let open = std::mem::take(&mut self.open);
        let (control, spaced, outer) = (self.control, self.spaced, self.outer);
        (self.control, self.spaced, self.outer) = (false, false, depth);
        let read = self.run(true);
        (self.tokens, self.open, self.control, self.spaced, self.outer) = (tokens, open, control, spaced, outer);
        read
    }

    /// Skips the whitespace or comment at `c`, if it is one.
    fn skip_space(&mut self, c: char) -> Result<bool> {
        let skipped = match (c, self.peek(1)) {
            ('\n', _) => {
                self.line += 1;
                self.at += 1;
                true
            }
            (c, _) if c.is_whitespace() || c == '\u{feff}' => {
                self.at += 1;
                true
            }
            ('/', Some('/')) => {
                self.skip_line_comment();
                true
            }
            ('/', Some('*')) => {
                self.skip_block_comment()?;
                true
            }
            _ => false,
        };
        self.spaced |= skipped;
        Ok(skipped)
    }

    fn skip_line_comment(&mut self) {
        while self.peek(0).is_some_and(|c| c != '\n') {
            self.at += 1;
        }
    }

    fn skip_block_comment(&mut self) -> Result<()> {
        let line = self.line;
        self.at += 2;
        loop {
            match (self.peek(0), self.peek(1)) {
                (None, _) => bail!("line {line}: a comment never ends"),
                (Some('*'), Some('/')) => {
                    self.at += 2;
                    return Ok(());
                }
                (Some('\n'), _) => self.line += 1,
                _ => {}
            }
            self.at += 1;
        }
    }

    /// Reads the token that starts with `c`: its kind, and its value when it is a string.
    fn token(&mut self, c: char) -> Result<(Kind, Option<String>)> {
        let next = self.peek(1);
        Ok(match c {
            '\'' | '"' => (Kind::Str, Some(self.string(c)?)),
            '`' => self.template()?,
            '/' if self.regex_allowed() && self.regex() => (Kind::Regex, None),
            c if c.is_ascii_digit() || (c == '.' && next.is_some_and(|n| n.is_ascii_digit())) => {
                self.number();
                (Kind::Number, None)
            }
            c if ident_start(c) || (c == '#' && next.is_some_and(ident_start)) => {
                self.at += 1;
                while self.peek(0).is_some_and(ident_part) {
                    self.at += 1;
                }
                (Kind::Ident, None)
            }
            _ => {
                self.punct();
                (Kind::Punct, None)
            }
        })
    }

    /// Whether a `/` here starts a regular expression: at the start, after an operator or opening bracket, or after
    /// a keyword that an expression follows; not after a value, a closing bracket or `++` and `--`.
    fn regex_allowed(&self) -> bool {
        let Some(last) = self.tokens.last() else {
            return true;
        };
        match last.kind {
            Kind::Punct if last.text == ")" => self.control,
            Kind::Punct => !matches!(last.text.as_str(), ")" | "]" | "}" | "++" | "--"),
            Kind::Ident => BEFORE_EXPRESSION.contains(&last.text.as_str()) && !self.property(1),
            _ => false,
        }
    }

    /// Whether the token `back` from the end is a property's name (`obj.return`, `obj?.if`), which is never a keyword.
    fn property(&self, back: usize) -> bool {
        let before = self.tokens.len().checked_sub(back + 1).and_then(|index| self.tokens.get(index));
        before.is_some_and(|before| before.is(".") || before.is("?."))
    }

    fn number(&mut self) {
        while let Some(c) = self.peek(0) {
            let exponent_sign = (c == '+' || c == '-') && matches!(self.chars.get(self.at.wrapping_sub(1)), Some('e' | 'E'));
            if !(c.is_ascii_alphanumeric() || c == '_' || c == '.' || exponent_sign) {
                break;
            }
            self.at += 1;
        }
    }

    fn punct(&mut self) {
        let rest: String = self.chars[self.at..(self.at + 3).min(self.chars.len())].iter().collect();
        let length = OPERATORS
            .iter()
            .find(|operator| rest.starts_with(*operator))
            .map_or(1, |operator| operator.len());
        self.at += length;
    }
}

#[cfg(test)]
mod tests;
