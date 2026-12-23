//! A function's header: the type parameters before its parameter list, and its return type.

use crate::constants::MAX_TYPE_ARGUMENT_TOKENS;
use crate::lexer::{Kind, Token};
use crate::syntax::{closing, skip_angles};

/// The index of the `<` that opens the type parameters or arguments ending just before `open`, or `open` when none do.
pub(super) fn type_list_start(tokens: &[Token], open: usize) -> usize {
    if !open.checked_sub(1).is_some_and(|before| tokens[before].is(">")) {
        return open;
    }
    let mut depth = 0usize;
    for index in (open.saturating_sub(MAX_TYPE_ARGUMENT_TOKENS)..open).rev() {
        let token = &tokens[index];
        if token.is(">") {
            depth += 1;
        } else if token.is("<") {
            depth -= 1;
            if depth == 0 {
                return if skip_angles(tokens, index) == open { index } else { open };
            }
        } else if token.is(";") {
            break;
        }
    }
    open
}

/// The index past a return type annotation (`: Promise<void>`) starting at `from`, or `from` when there is none.
pub(super) fn return_type_end(tokens: &[Token], from: usize) -> usize {
    if !tokens.get(from).is_some_and(|token| token.is(":")) {
        return from;
    }
    let mut at = from + 1;
    while let Some(token) = tokens.get(at) {
        if token.kind == Kind::Ident || token.is(".") || token.is("|") || token.is("&") {
            at += 1;
        } else if token.is("[") || (token.is("{") && ["|", "&", ":"].iter().any(|text| tokens[at - 1].is(text))) {
            // A tuple, or an object type where a type starts: `: { ready: boolean }`.
            at = closing(tokens, at).map_or(tokens.len(), |close| close + 1);
        } else if token.is("<") && skip_angles(tokens, at) > at {
            at = skip_angles(tokens, at);
        } else {
            break;
        }
    }
    at
}
