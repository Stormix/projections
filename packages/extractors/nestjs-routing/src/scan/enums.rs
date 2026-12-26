//! A module's enums, each member with its initializer as written.

use super::Enum;
use crate::lexer::{Kind, Token};
use crate::syntax::{closing, split, written};

/// The enum declared at `at` (its `enum` keyword), each member with its initializer as written (`exported` when the
/// declaration is); returns the index past its body.
pub(super) fn enumeration(tokens: &[Token], at: usize, exported: bool, found: &mut Vec<Enum>) -> Option<usize> {
    let name = tokens.get(at + 1).filter(|name| name.kind == Kind::Ident)?;
    let open = at + 2;
    let close = tokens.get(open).filter(|open| open.is("{")).and_then(|_| closing(tokens, open))?;
    let mut members = Vec::new();
    for part in split(&tokens[open + 1..close], false) {
        let member = match part.first() {
            Some(member) if member.kind == Kind::Ident => member.text.clone(),
            Some(member) if member.kind == Kind::Str => member.value.clone().unwrap_or_default(),
            _ => continue,
        };
        let value = match part {
            [_, equals, value @ ..] if equals.is("=") && !value.is_empty() => Some(written(value)),
            _ => None,
        };
        members.push((member, value));
    }
    found.push(Enum {
        name: name.text.clone(),
        members,
        exported,
        line: name.line,
    });
    Some(close + 1)
}
