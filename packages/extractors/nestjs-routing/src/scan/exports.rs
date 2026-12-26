//! A module's `export` lists and re-exports: the names a path's value may be imported by.

use super::Export;
use crate::lexer::{Kind, Token};
use crate::syntax::{closing, split};

/// The names the `export` declaration at `at` exports by list or from another module (`export { a as b }`,
/// `export { a } from './a'`, `export * from './a'`, `export * as a from './a'`); `None` for any other `export`, whose
/// declaration is read as any other is. Type-only exports export no value.
pub(super) fn exports(tokens: &[Token], at: usize, found: &mut Vec<Export>) -> Option<usize> {
    let token = |index: usize| tokens.get(index);
    let from = |index: usize| -> Option<String> {
        let source = token(index + 1).filter(|source| source.kind == Kind::Str)?;
        token(index).filter(|word| word.is_word("from"))?;
        source.value.clone()
    };
    let next = token(at + 1)?;
    if next.is("*") {
        let (exported, index) = match (token(at + 2), token(at + 3)) {
            (Some(alias), Some(name)) if alias.is_word("as") && matches!(name.kind, Kind::Ident | Kind::Str) => {
                (name.value.clone().unwrap_or_else(|| name.text.clone()), at + 4)
            }
            _ => ("*".to_owned(), at + 2),
        };
        found.push(Export {
            exported,
            local: "*".to_owned(),
            source: Some(from(index)?),
        });
        return Some(index + 2);
    }
    if next.is_word("type") && token(at + 2).is_some_and(|open| open.is("{")) {
        return closing(tokens, at + 2).map(|close| close + 1);
    }
    if !next.is("{") {
        return None;
    }
    let close = closing(tokens, at + 1)?;
    let source = from(close + 1);
    let name = |token: &Token| token.value.clone().unwrap_or_else(|| token.text.clone());
    for part in split(&tokens[at + 2..close], false) {
        let (local, exported) = match part {
            [kind, ..] if kind.is_word("type") && part.len() > 1 => continue,
            [local] => (name(local), name(local)),
            [local, alias, exported] if alias.is_word("as") => (name(local), name(exported)),
            _ => continue,
        };
        found.push(Export {
            exported,
            local,
            source: source.clone(),
        });
    }
    Some(if source.is_some() { close + 3 } else { close + 1 })
}
