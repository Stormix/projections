//! Where a type the source declares is in scope, as the compilers resolve a simple name: one of the file (outside
//! every type's body) everywhere in it, and one nested in a type throughout that type's body, but nowhere else.

use std::ops::Range;

/// The declarations that make a type, in Java or Kotlin.
const DECLARES: [&str; 5] = ["class", "interface", "enum", "record", "object"];

/// The ranges of `tokens` in which a type the source declares named `name` is in scope: the whole source for one
/// outside every body, and the body of the type that declares one nested in it.
pub(super) fn shadowing(tokens: &[&str], name: &str) -> Vec<Range<usize>> {
    tokens
        .windows(2)
        .enumerate()
        .filter(|(_, pair)| DECLARES.contains(&pair[0]) && pair[1] == name)
        .map(|(at, _)| enclosing(tokens, at))
        .collect()
}

/// The body the token at `at` is in: from its enclosing `{` through the `}` that closes it, or the whole source when
/// no `{` encloses it.
fn enclosing(tokens: &[&str], at: usize) -> Range<usize> {
    let mut depth = 0usize;
    let open = tokens[..at].iter().rposition(|token| match *token {
        "}" => {
            depth += 1;
            false
        }
        "{" if depth == 0 => true,
        "{" => {
            depth -= 1;
            false
        }
        _ => false,
    });
    let Some(open) = open else {
        return 0..tokens.len();
    };
    let mut depth = 0usize;
    let close = tokens[open..].iter().position(|token| match *token {
        "{" => {
            depth += 1;
            false
        }
        "}" => {
            depth -= 1;
            depth == 0
        }
        _ => false,
    });
    open..close.map_or(tokens.len(), |close| open + close + 1)
}
