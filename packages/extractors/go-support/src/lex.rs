//! Go source as tokens: identifiers, string literals (a raw string's text as written, an interpreted one's without
//! its quotes), punctuation, and the line breaks Go ends statements at. Comments are skipped.

/// One token and the line it starts on.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Token {
    pub kind: Kind,
    pub line: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Kind {
    Ident(String),
    /// A string literal's value: a raw string's text, or an interpreted string's text between its quotes.
    Str(String),
    /// A number or rune literal, as written.
    Number(String),
    Punct(char),
    /// The end of a line outside a comment or raw string.
    Newline,
}

impl Token {
    pub fn ident(&self) -> Option<&str> {
        match &self.kind {
            Kind::Ident(name) => Some(name),
            _ => None,
        }
    }

    pub fn is(&self, character: char) -> bool {
        self.kind == Kind::Punct(character)
    }

    pub fn is_ident(&self, name: &str) -> bool {
        self.ident() == Some(name)
    }
}

/// An interpreted Go string literal's value from the text between its quotes, its escapes decoded as `strconv.Unquote`
/// decodes them: `\"`, `\\`, `\n` and the other single-letter escapes, `\xNN`, octal `\NNN`, `\uNNNN` and
/// `\UNNNNNNNN`. An escape it can't read is kept as written.
pub(crate) fn unquote(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut value = String::with_capacity(text.len());
    let mut at = 0;
    while at < chars.len() {
        if chars[at] != '\\' || at + 1 == chars.len() {
            value.push(chars[at]);
            at += 1;
            continue;
        }
        let (decoded, length) = escape(&chars[at + 1..]);
        match decoded {
            Some(character) => value.push(character),
            None => value.extend(&chars[at..at + 1 + length]),
        }
        at += 1 + length;
    }
    value
}

/// The character an escape (after its backslash) stands for, and how many characters it takes.
fn escape(rest: &[char]) -> (Option<char>, usize) {
    let hex = |digits: usize| -> (Option<char>, usize) {
        let text: String = rest.iter().skip(1).take(digits).collect();
        let decoded = (text.len() == digits)
            .then(|| u32::from_str_radix(&text, 16).ok().and_then(char::from_u32))
            .flatten();
        (decoded, 1 + text.len())
    };
    match rest[0] {
        'n' => (Some('\n'), 1),
        't' => (Some('\t'), 1),
        'r' => (Some('\r'), 1),
        'a' => (Some('\u{7}'), 1),
        'b' => (Some('\u{8}'), 1),
        'f' => (Some('\u{c}'), 1),
        'v' => (Some('\u{b}'), 1),
        '\\' | '"' | '\'' => (Some(rest[0]), 1),
        'x' => hex(2),
        'u' => hex(4),
        'U' => hex(8),
        '0'..='7' => {
            let text: String = rest.iter().take(3).take_while(|digit| ('0'..='7').contains(digit)).collect();
            (u32::from_str_radix(&text, 8).ok().and_then(char::from_u32), text.len())
        }
        _ => (None, 1),
    }
}

/// The tokens of Go `source`.
pub(crate) fn tokens(source: &str) -> Vec<Token> {
    let chars: Vec<char> = source.chars().collect();
    let mut tokens = Vec::new();
    let mut line = 1;
    let mut at = 0;
    while at < chars.len() {
        let character = chars[at];
        let start = line;
        match character {
            '\n' => {
                tokens.push(Token { kind: Kind::Newline, line });
                line += 1;
                at += 1;
            }
            _ if character.is_whitespace() => at += 1,
            '/' if chars.get(at + 1) == Some(&'/') => {
                while at < chars.len() && chars[at] != '\n' {
                    at += 1;
                }
            }
            '/' if chars.get(at + 1) == Some(&'*') => {
                at += 2;
                while at < chars.len() && !(chars[at] == '*' && chars.get(at + 1) == Some(&'/')) {
                    if chars[at] == '\n' {
                        line += 1;
                    }
                    at += 1;
                }
                at += 2;
            }
            '`' => {
                let end = (at + 1..chars.len()).find(|index| chars[*index] == '`').unwrap_or(chars.len());
                let text: String = chars[at + 1..end].iter().collect();
                line += text.matches('\n').count();
                tokens.push(Token {
                    kind: Kind::Str(text),
                    line: start,
                });
                at = end + 1;
            }
            '"' | '\'' => {
                let mut end = at + 1;
                while end < chars.len() && chars[end] != character && chars[end] != '\n' {
                    end += if chars[end] == '\\' { 2 } else { 1 };
                }
                let end = end.min(chars.len());
                let text: String = chars[at + 1..end].iter().collect();
                let kind = if character == '"' {
                    Kind::Str(unquote(&text))
                } else {
                    Kind::Number(text)
                };
                tokens.push(Token { kind, line: start });
                at = end + 1;
            }
            _ if character.is_alphabetic() || character == '_' => {
                let end = (at..chars.len())
                    .find(|index| !(chars[*index].is_alphanumeric() || chars[*index] == '_'))
                    .unwrap_or(chars.len());
                tokens.push(Token {
                    kind: Kind::Ident(chars[at..end].iter().collect()),
                    line,
                });
                at = end;
            }
            _ if character.is_ascii_digit() => {
                let end = (at..chars.len())
                    .find(|index| !(chars[*index].is_alphanumeric() || chars[*index] == '.' || chars[*index] == '_'))
                    .unwrap_or(chars.len());
                tokens.push(Token {
                    kind: Kind::Number(chars[at..end].iter().collect()),
                    line,
                });
                at = end;
            }
            _ => {
                tokens.push(Token {
                    kind: Kind::Punct(character),
                    line,
                });
                at += 1;
            }
        }
    }
    tokens
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_comments_and_lines() {
        let found = tokens("type A struct { // a comment\n\tID int64 `xorm:\"pk autoincr\"` /* more */\n}\n");
        let kinds: Vec<&Kind> = found.iter().map(|token| &token.kind).collect();
        assert_eq!(kinds[0], &Kind::Ident("type".into()));
        assert!(kinds.contains(&&Kind::Str("xorm:\"pk autoincr\"".into())));
        let tag = found.iter().find(|token| matches!(token.kind, Kind::Str(_))).unwrap();
        assert_eq!(tag.line, 2);
        assert_eq!(found.iter().filter(|token| token.kind == Kind::Newline).count(), 3);
    }

    #[test]
    fn interpreted_strings_are_unquoted() {
        assert_eq!(unquote(r#"gorm:\"primaryKey\""#), "gorm:\"primaryKey\"");
        assert_eq!(unquote(r"user\u005fid\x41\101\n"), "user_idAA\n");
        assert_eq!(unquote(r"keep \q as is"), r"keep \q as is");
    }
}
