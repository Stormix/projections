//! The name an expression is assigned to, which names a function expression or arrow function bound to it.

use crate::lexer::{Kind, Token};

/// The name the expression starting at `start` is assigned to, an `await` before it allowed: `configure` in
/// `const configure: Configure = …` and `configure = …`, `this.configure` in `this.configure = …`.
pub(super) fn assigned(tokens: &[Token], start: usize) -> Option<String> {
    let mut at = start.checked_sub(1)?;
    if tokens[at].is_word("await") {
        at = at.checked_sub(1)?;
    }
    if !tokens[at].is("=") {
        return None;
    }
    // A declaration's type annotation, `: INestApplication<Server>`, comes between its name and the `=`.
    let mut end = at;
    let mut angle = 0usize;
    for index in (0..at).rev() {
        let token = &tokens[index];
        if token.is(">") {
            angle += 1;
        } else if token.is("<") {
            angle = angle.saturating_sub(1);
        } else if token.is(":") && angle == 0 {
            end = index;
            break;
        } else if angle == 0 && (token.kind != Kind::Ident && !token.is(".") && !token.is("|") && !token.is("&")) {
            break;
        }
    }
    let mut first = end.checked_sub(1)?;
    if tokens[first].kind != Kind::Ident {
        return None;
    }
    while first >= 2 && tokens[first - 1].is(".") && tokens[first - 2].kind == Kind::Ident {
        first -= 2;
    }
    let member = first > 0 && (tokens[first - 1].is(".") || tokens[first - 1].is("?."));
    let declared = first > 0 && ["const", "let", "var"].iter().any(|word| tokens[first - 1].is_word(word));
    if member || (end < at && !declared) {
        return None;
    }
    let names: Vec<&str> = tokens[first..end]
        .iter()
        .filter(|token| token.kind == Kind::Ident)
        .map(|token| token.text.as_str())
        .collect();
    Some(names.join("."))
}
