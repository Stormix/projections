//! A requirements list `setup.py` binds to a module-level name (`requires = [...]`, then
//! `setup(install_requires=requires)`), read from its tokens without running it.

use super::setup_py::{Literal, literal};
use super::tokens::{Spanned, Token};

/// The literal `name` holds when `setup()` (its keyword `arguments`) is passed it: when the module binds it once, at the
/// start of a line at its top level, to a literal alone (`REQUIRES = [...]`), and mentions it nowhere else but as a
/// keyword argument of that call (`install_requires=REQUIRES`). `None` for anything else, which might change what it
/// holds: another binding or one under `if`, `+=`, `.append`, a loop or an import naming it, an alias, a call it's
/// passed to.
pub(super) fn bound_once(tokens: &[Spanned], arguments: &[&[Spanned]], name: &str) -> Option<Literal> {
    let named = |spanned: &Spanned| spanned.token == Token::Name(name.into());
    let assigns = |spanned: &Spanned| spanned.token == Token::op("=");
    let passed = arguments
        .iter()
        .filter(|argument| matches!(argument, [_, equals, value] if assigns(equals) && named(value)))
        .count();
    let mentions = tokens.iter().filter(|spanned| named(spanned)).count();
    let mut bindings = statements(tokens)
        .into_iter()
        .filter(|statement| matches!(statement, [target, equals, ..] if named(target) && assigns(equals)));
    let statement = bindings.next()?;
    let alone = bindings.next().is_none() && mentions == passed + 1;
    let top = statement[0].starts && statement[0].indent == 0;
    if alone && top { literal(&statement[2..]) } else { None }
}

/// The module's statements: its logical lines, a new one at each line a bracket or a backslash doesn't continue, split
/// at `;`.
fn statements(tokens: &[Spanned]) -> Vec<&[Spanned]> {
    let mut statements = vec![];
    let (mut depth, mut start) = (0usize, 0);
    for (at, spanned) in tokens.iter().enumerate() {
        if spanned.starts && depth == 0 {
            statements.push(&tokens[start..at]);
            start = at;
        }
        match &spanned.token {
            Token::Op(op) if matches!(op.as_str(), "(" | "[" | "{") => depth += 1,
            Token::Op(op) if matches!(op.as_str(), ")" | "]" | "}") => depth = depth.saturating_sub(1),
            Token::Op(op) if op == ";" && depth == 0 => {
                statements.push(&tokens[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    statements.push(&tokens[start..]);
    statements.retain(|statement| !statement.is_empty());
    statements
}
