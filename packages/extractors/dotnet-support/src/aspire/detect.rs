//! Whether C# source declares an AppHost (it calls `DistributedApplication.CreateBuilder`), read as the
//! `GitHubNext.Projections.Extractors.Aspire` library reads it, for explore, which proposes the built-in before any
//! program runs. Interim, as the bridge is (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
//!
//! It splits source into the library's tokens, as its lexer does: comments, strings (regular, verbatim, raw and
//! interpolated), character literals, identifiers, numbers and operators, and the lines of a conditional branch
//! (`#if`, `#elif`, `#else`) that the file's own `#define`, `#undef`, `true` and `false` rule out. What a token holds,
//! where it is and what an undecided branch depends on aren't needed to find the call, so they aren't kept.

mod directives;
mod words;

use directives::Preprocessor;
use words::{comment, string, string_prefix, word};

const OPERATORS: [&str; 17] = [
    "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "::", "+=", "-=", "*=", "/=", "++", "--",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Ident,
    Other,
}

struct Token {
    kind: Kind,
    text: String,
}

impl Token {
    fn is(&self, punct: &str) -> bool {
        self.kind == Kind::Other && self.text == punct
    }

    fn keyword(&self, word: &str) -> bool {
        self.kind == Kind::Ident && self.text == word
    }
}

/// Whether a source file declares an AppHost: it calls `DistributedApplication.CreateBuilder`.
pub fn declares_app_host(source: &str) -> bool {
    if !source.contains("CreateBuilder") {
        return false;
    }
    lex(source)
        .windows(3)
        .any(|window| window[0].keyword("DistributedApplication") && window[1].is(".") && window[2].keyword("CreateBuilder"))
}

/// A file's tokens, without the conditional branches its own directives rule out.
fn lex(source: &str) -> Vec<Token> {
    let mut preprocessor = Preprocessor::default();
    let chars: Vec<char> = source.chars().collect();
    let mut tokens = Vec::new();
    let mut index = 0;
    // Whether only whitespace precedes `index` on its line, where `#` starts a directive.
    let mut line_start = true;
    while index < chars.len() {
        let character = chars[index];
        if character == '\n' {
            index += 1;
            line_start = true;
            continue;
        }
        if character.is_whitespace() {
            index += 1;
            continue;
        }
        if character == '#' && line_start {
            let end = line_end(&chars, index);
            let directive: String = chars[index..end].iter().collect();
            preprocessor.directive(&directive);
            index = end;
            // A branch that isn't read: its lines up to the next directive are skipped unread, as the compiler does.
            while !preprocessor.live() && index < chars.len() {
                let next = index + 1;
                let start = (next..chars.len())
                    .find(|at| !matches!(chars[*at], ' ' | '\t' | '\r'))
                    .unwrap_or(chars.len());
                if chars.get(start) == Some(&'#') {
                    break;
                }
                index = line_end(&chars, next.min(chars.len()));
            }
            continue;
        }
        line_start = false;
        if let Some(end) = comment(&chars, index) {
            index = end;
            continue;
        }
        let (kind, start, end) = match string_prefix(&chars, index) {
            Some((quote, interpolated, verbatim)) => (Kind::Other, index, string(&chars, quote, interpolated, verbatim)),
            None => word(&chars, index),
        };
        index = end;
        tokens.push(Token {
            kind,
            text: chars[start..end].iter().collect(),
        });
    }
    tokens
}

/// The index of the newline ending the line `index` is on, or the end.
fn line_end(chars: &[char], index: usize) -> usize {
    chars[index..]
        .iter()
        .position(|c| *c == '\n')
        .map_or(chars.len(), |offset| index + offset)
}
