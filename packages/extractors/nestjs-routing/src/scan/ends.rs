//! Where a member ends: a method's return type at its body, and a property at its `;` or where TypeScript's automatic
//! semicolon insertion ends it.

use crate::lexer::{Kind, Token};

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
