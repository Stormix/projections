//! The names a destructuring pattern binds (`const { a, b: c, d = PATH, ...rest } = config`).

use crate::lexer::{Kind, Token};
use crate::syntax::closing;

/// The names a destructuring pattern's `tokens` (inside its braces or brackets) binds, nested patterns' included: each
/// name a `,`, `=` or a pattern's end follows, so not a property a `:` renames (`{ key: name }`), a default value
/// (`{ x = PATH }`) or a computed key (`{ [key]: name }`).
pub(super) fn bound_names(tokens: &[Token]) -> Vec<&Token> {
    let mut names = Vec::new();
    let mut at = 0;
    while let Some(token) = tokens.get(at) {
        let computed_key =
            token.is("[") && closing(tokens, at).is_some_and(|close| tokens.get(close + 1).is_some_and(|colon| colon.is(":")));
        if token.is("=") {
            at = default_end(tokens, at + 1);
            continue;
        } else if computed_key {
            at = closing(tokens, at).map_or(at + 1, |close| close + 2);
            continue;
        } else if token.kind == Kind::Ident && binds(tokens.get(at + 1)) {
            names.push(token);
        }
        at += 1;
    }
    names
}

/// Whether a name `next` follows is bound: a `,`, `=` or a pattern's end, or nothing.
fn binds(next: Option<&Token>) -> bool {
    next.is_none_or(|next| [",", "=", "}", "]"].iter().any(|end| next.is(end)))
}

/// Where a default value that starts at `from` ends: at the `,` or the pattern's end outside its brackets.
fn default_end(tokens: &[Token], from: usize) -> usize {
    let mut at = from;
    while let Some(token) = tokens.get(at) {
        if [",", "}", "]"].iter().any(|end| token.is(end)) {
            return at;
        }
        at = closing(tokens, at).map_or(at + 1, |close| close + 1);
    }
    at
}

#[cfg(test)]
mod tests {
    use super::bound_names;
    use crate::lexer::tokenize;

    #[test]
    fn a_pattern_binds_its_targets_not_its_keys_or_defaults() {
        let tokens = tokenize("{ a, b: c, d = PATH, [key]: e, f: { g = h(i, j) }, ...rest }").unwrap();
        let names: Vec<&str> = bound_names(&tokens[1..tokens.len() - 1])
            .iter()
            .map(|name| name.text.as_str())
            .collect();
        assert_eq!(names, ["a", "c", "d", "e", "g", "rest"]);
        let tokens = tokenize("[first, , second = OTHER, [third]]").unwrap();
        let names: Vec<&str> = bound_names(&tokens[1..tokens.len() - 1])
            .iter()
            .map(|name| name.text.as_str())
            .collect();
        assert_eq!(names, ["first", "second", "third"]);
    }
}
