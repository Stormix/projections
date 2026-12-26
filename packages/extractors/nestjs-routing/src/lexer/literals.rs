//! Strings, template literals and regular expression literals, each read as one token.

use super::Lexer;
use anyhow::{Result, bail};

impl Lexer {
    /// Reads the string the quote `quote` opens, returning its value.
    pub(super) fn string(&mut self, quote: char) -> Result<String> {
        let line = self.line;
        self.at += 1;
        let mut value = String::new();
        loop {
            match self.peek(0) {
                None | Some('\n') => bail!("line {line}: a string never ends"),
                Some(c) if c == quote => {
                    self.at += 1;
                    return Ok(value);
                }
                Some('\\') => value.extend(self.escape()),
                Some(c) => {
                    value.push(c);
                    self.at += 1;
                }
            }
        }
    }

    /// Reads the template literal at the backtick: a template token, with its value when it has no substitutions.
    pub(super) fn template(&mut self) -> Result<(super::Kind, Option<String>)> {
        let line = self.line;
        self.at += 1;
        let mut value = String::new();
        let mut substitutions = false;
        // Only the outermost literal's parts are kept: a nested one is inside a substitution, kept as written.
        let keep = self.parts.is_some() && self.outer == 0;
        loop {
            match (self.peek(0), self.peek(1)) {
                (None, _) => bail!("line {line}: a template literal never ends"),
                (Some('`'), _) => {
                    self.at += 1;
                    if let Some(parts) = self.parts.as_mut().filter(|_| keep) {
                        parts.texts.push(value.clone());
                    }
                    return Ok((super::Kind::Template, (!substitutions).then_some(value)));
                }
                (Some('\\'), _) => value.extend(self.escape()),
                (Some('$'), Some('{')) => {
                    substitutions = true;
                    self.at += 2;
                    let start = self.at;
                    self.substitution()?;
                    if let Some(parts) = self.parts.as_mut().filter(|_| keep) {
                        parts.texts.push(std::mem::take(&mut value));
                        parts.substitutions.push(self.chars[start..self.at - 1].iter().collect());
                    }
                }
                (Some(c), _) => {
                    if c == '\n' {
                        self.line += 1;
                    }
                    value.push(c);
                    self.at += 1;
                }
            }
        }
    }

    /// Reads the escape sequence at the backslash, returning the character it stands for (none for a line
    /// continuation). Only what a path or name could hold matters, so an unknown escape stands for its character.
    fn escape(&mut self) -> Option<char> {
        self.at += 1;
        let c = self.peek(0)?;
        self.at += 1;
        match c {
            'n' => Some('\n'),
            't' => Some('\t'),
            'r' => Some('\r'),
            'b' => Some('\u{8}'),
            'f' => Some('\u{c}'),
            'v' => Some('\u{b}'),
            '0' => Some('\0'),
            'x' => self.hex(2),
            'u' if self.peek(0) == Some('{') => {
                self.at += 1;
                let digits: String = std::iter::from_fn(|| {
                    let digit = self.peek(0).filter(char::is_ascii_hexdigit)?;
                    self.at += 1;
                    Some(digit)
                })
                .collect();
                if self.peek(0) == Some('}') {
                    self.at += 1;
                }
                u32::from_str_radix(&digits, 16).ok().and_then(char::from_u32)
            }
            'u' => self.hex(4),
            '\r' => {
                if self.peek(0) == Some('\n') {
                    self.at += 1;
                }
                self.line += 1;
                None
            }
            '\n' | '\u{2028}' | '\u{2029}' => {
                self.line += 1;
                None
            }
            other => Some(other),
        }
    }

    fn hex(&mut self, digits: usize) -> Option<char> {
        let text: String = self.chars.get(self.at..self.at + digits)?.iter().collect();
        let code = u32::from_str_radix(&text, 16).ok()?;
        self.at += digits;
        char::from_u32(code)
    }

    /// Reads the regular expression literal at the `/`, with its flags; false, reading nothing, when no `/` closes it
    /// on its line, so the `/` is a division after all.
    pub(super) fn regex(&mut self) -> bool {
        let Some(close) = self.regex_close(self.at + 1) else {
            return false;
        };
        let mut at = close + 1;
        while self.chars.get(at).is_some_and(|c| c.is_ascii_alphabetic()) {
            at += 1;
        }
        self.at = at;
        true
    }

    /// Where the `/` that closes a regular expression's body starting at `from` is, outside `[…]` classes and escapes,
    /// on the same line. Each position's answer, in or out of a class, is kept once found (it depends only on the
    /// text after it), so a failed read from one `/` never stops a later `/` on the line from starting one, and each
    /// position is walked at most twice in all.
    fn regex_close(&mut self, from: usize) -> Option<usize> {
        if self.closes.is_empty() {
            self.closes = vec![UNKNOWN; 2 * (self.chars.len() + 1)];
        }
        let mut walked = Vec::new();
        let (mut at, mut class) = (from, false);
        let found = loop {
            let slot = 2 * at.min(self.chars.len()) + usize::from(class);
            if self.closes[slot] != UNKNOWN {
                break self.closes[slot];
            }
            walked.push(slot);
            match self.chars.get(at) {
                None | Some('\n') => break UNCLOSED,
                Some('\\') if matches!(self.chars.get(at + 1), None | Some('\n')) => break UNCLOSED,
                Some('\\') => at += 1,
                Some('[') => class = true,
                Some(']') => class = false,
                Some('/') if !class => break u32::try_from(at).unwrap_or(UNCLOSED),
                _ => {}
            }
            at += 1;
        };
        for slot in walked {
            self.closes[slot] = found;
        }
        (found != UNCLOSED).then_some(found as usize)
    }
}

/// A position whose regular expression body's close isn't known yet.
const UNKNOWN: u32 = u32::MAX;
/// A position whose regular expression body doesn't close on its line.
const UNCLOSED: u32 = u32::MAX - 1;
