//! What `setup.py` passes `setup()` as `packages`, read from its tokens without running it.

use super::setup_py::{Literal, literal};
use super::tokens::{Spanned, Token};

/// How `setup.py` passes `setup()` its `packages`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Packages {
    /// A call of setuptools' finder, named as written (`find_packages`, `setuptools.find_namespace_packages`).
    Found(String),
    /// A literal list or tuple of this many packages, at least one.
    Listed(usize),
    /// Anything else, computed when it runs (a name, `find_packages() + [...]`).
    Computed,
}

/// The functions setuptools finds a project's packages with.
const PACKAGE_FINDERS: [&str; 2] = ["find_packages", "find_namespace_packages"];

/// What the `packages` keyword's `value` passes; `None` for an empty list, which passes none.
pub(super) fn packages(value: &[Spanned]) -> Option<Packages> {
    if let Some(function) = finder(value) {
        return Some(Packages::Found(function));
    }
    match literal(value) {
        Some(Literal::Sequence(items)) if items.is_empty() => None,
        Some(Literal::Sequence(items)) => Some(Packages::Listed(items.len())),
        _ => Some(Packages::Computed),
    }
}

/// The finder `value` calls, as written, when it is that call alone: `find_packages(...)` or
/// `<module>.find_packages(...)`, with any arguments.
fn finder(value: &[Spanned]) -> Option<String> {
    let name = |at: usize| match value.get(at).map(|spanned| &spanned.token) {
        Some(Token::Name(name)) => Some(name.clone()),
        _ => None,
    };
    let qualified = value.get(1).is_some_and(|spanned| spanned.token == Token::op("."));
    let (function, open) = if qualified {
        (format!("{}.{}", name(0)?, name(2)?), 3)
    } else {
        (name(0)?, 1)
    };
    let short = function.rsplit('.').next().unwrap_or(&function);
    if !PACKAGE_FINDERS.contains(&short) || value.get(open)?.token != Token::op("(") {
        return None;
    }
    let mut depth = 0usize;
    for (at, spanned) in value.iter().enumerate().skip(open) {
        match &spanned.token {
            Token::Op(op) if matches!(op.as_str(), "(" | "[" | "{") => depth += 1,
            Token::Op(op) if matches!(op.as_str(), ")" | "]" | "}") => {
                depth -= 1;
                if depth == 0 {
                    // The call must be the whole value, not part of an expression.
                    return (at + 1 == value.len()).then_some(function);
                }
            }
            _ => {}
        }
    }
    None
}
