//! Where a member or a declaration ends: a method's return type at its body, a property at its `;` or where
//! TypeScript's automatic semicolon insertion ends it, and a `const` declarator's type annotation and value likewise.

use crate::lexer::{Kind, Token};
use crate::syntax::closing;

/// Tokens after which a `{` begins an object type rather than a method's body.
const TYPE_CONTINUES: [&str; 8] = [":", "|", "&", ",", "=>", "(", "<", "?"];

/// Where a return type that starts at `from` ends: at the method's body `{`, its `;`, or the end of the class body.
pub(super) fn body_start(tokens: &[Token], from: usize) -> usize {
    let (mut depth, mut angle) = (0usize, 0usize);
    for (index, token) in tokens.iter().enumerate().skip(from) {
        if token.kind != Kind::Punct {
            continue;
        }
        let top = depth == 0 && angle == 0;
        let after_type = index == from || TYPE_CONTINUES.iter().any(|text| tokens[index - 1].is(text));
        match token.text.as_str() {
            "{" | ";" if top && !after_type => return index,
            ";" if top => return index,
            "(" | "[" | "{" => depth += 1,
            ")" | "]" | "}" => depth = depth.saturating_sub(1),
            "<" => angle += 1,
            ">" => angle = angle.saturating_sub(1),
            _ => {}
        }
    }
    tokens.len()
}

/// Tokens that end an expression, so a line break after one ends the statement unless the next line continues it.
pub(super) fn ends_expression(token: &Token) -> bool {
    match token.kind {
        Kind::Ident | Kind::Str | Kind::Template | Kind::Number | Kind::Regex => true,
        Kind::Punct => matches!(token.text.as_str(), ")" | "]" | "}" | "++" | "--" | "!"),
    }
}

/// Tokens that continue the statement on the line before.
pub(super) fn continues(token: &Token) -> bool {
    match token.kind {
        Kind::Punct => !matches!(token.text.as_str(), "@" | "*" | "#" | "{" | "}" | "++" | "--" | "!" | "~"),
        Kind::Ident => matches!(token.text.as_str(), "as" | "satisfies" | "instanceof" | "in"),
        _ => false,
    }
}

/// Where the property starting at `from` ends: after its `;`, before a decorator, or at a line break where the
/// statement can't go on.
pub(super) fn property_end(tokens: &[Token], from: usize) -> usize {
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate().skip(from) {
        if depth == 0 && index > from {
            let previous = &tokens[index - 1];
            if token.is("@") || (token.line > previous.line && ends_expression(previous) && !continues(token)) {
                return index;
            }
        }
        if token.kind != Kind::Punct {
            continue;
        }
        match token.text.as_str() {
            ";" if depth == 0 => return index + 1,
            "(" | "[" | "{" => depth += 1,
            ")" | "]" | "}" => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    tokens.len()
}

/// Whether a declarator's value ends at `end`: a `,` or `;` follows, nothing does, or a line break the next line
/// doesn't continue. In a value, unlike among a class's members, a line starting with `*` multiplies.
pub(super) fn value_ends(tokens: &[Token], end: usize) -> bool {
    let Some(next) = tokens.get(end) else {
        return true;
    };
    let previous = &tokens[end - 1];
    let continued = continues(next) || next.is("*");
    next.is(",") || next.is(";") || (next.line > previous.line && ends_expression(previous) && !continued)
}

/// Where a value that starts at `from` ends: at a `,` or `;` outside its brackets, or a line break where the statement
/// can't go on.
pub(super) fn declarator_end(tokens: &[Token], from: usize) -> usize {
    let mut at = from;
    loop {
        at = closing(tokens, at).map_or(at + 1, |close| close + 1);
        if at >= tokens.len() || value_ends(tokens, at) {
            return at;
        }
    }
}

/// Where a type annotation starting at `from` ends: at the `=`, `,` or `;` outside its brackets and type arguments, or
/// a line break where the statement can't go on (`declare const PREFIX: string`, then the next declaration).
pub(super) fn annotation_end(tokens: &[Token], from: usize) -> usize {
    let mut angle = 0usize;
    let mut at = from;
    while let Some(token) = tokens.get(at) {
        let previous = &tokens[at.max(1) - 1];
        if at > from && angle == 0 && token.line > previous.line && ends_expression(previous) && !continues(token) {
            return at;
        }
        if let Some(close) = closing(tokens, at) {
            at = close + 1;
            continue;
        }
        match token.text.as_str() {
            "<" if token.kind == Kind::Punct => angle += 1,
            ">" if token.kind == Kind::Punct => angle = angle.saturating_sub(1),
            "=" | "," | ";" if token.kind == Kind::Punct && angle == 0 => return at,
            _ => {}
        }
        at += 1;
    }
    at
}
