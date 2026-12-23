//! The functions a file declares by name, and their bodies: a call to a method inside a function of the same name is
//! an implementation forwarding it (NestJS's own `setGlobalPrefix(prefix) { this.config.setGlobalPrefix(prefix) }`),
//! not a use of it.

use super::Function;
use super::ends::{continues, ends_expression};
use super::headers::{return_type_end, type_list_start};
use crate::constants::HEADS;
use crate::lexer::{Kind, Token};
use crate::syntax::closing;
use std::ops::Range;

/// The functions `tokens` declare by name.
pub fn functions(tokens: &[Token]) -> Vec<Function> {
    let mut functions = Vec::new();
    for (at, token) in tokens.iter().enumerate() {
        let arrow = tokens.get(at + 1).is_some_and(|next| next.is("=>"));
        if token.kind == Kind::Ident && arrow {
            // `prefix => …`: one parameter without parentheses. An unnamed function's body is never searched for its end.
            if let Some((name, body)) = declared(tokens, at, true).and_then(|name| Some((name, body(tokens, at + 1)?))) {
                functions.push(Function { name, body });
            }
            continue;
        }
        if !token.is("(") {
            continue;
        }
        let Some(close) = closing(tokens, at) else {
            continue;
        };
        // A generic function's name comes before its type parameters: `configure<T>(`.
        let head = type_list_start(tokens, at);
        let returns = return_type_end(tokens, close + 1);
        let arrow = tokens.get(returns).is_some_and(|token| token.is("=>"));
        let block = tokens.get(returns).is_some_and(|token| token.is("{"));
        if !(arrow || block) {
            continue;
        }
        if let Some((name, body)) = declared(tokens, head, arrow).and_then(|name| Some((name, body(tokens, returns)?))) {
            functions.push(Function { name, body });
        }
    }
    functions
}

/// The tokens of a function's body that starts at `from` (after its parameters and return type): a block, or an arrow
/// function's expression, which ends at the first `,`, `;` or closing bracket outside its own brackets, or at a line
/// break where automatic semicolon insertion ends the statement.
fn body(tokens: &[Token], from: usize) -> Option<Range<usize>> {
    let block = |open: usize| closing(tokens, open).map(|close| open..close + 1);
    let token = tokens.get(from)?;
    if token.is("{") {
        return block(from);
    }
    if !token.is("=>") {
        return None;
    }
    let start = from + 1;
    if tokens.get(start).is_some_and(|token| token.is("{")) {
        return block(start);
    }
    let mut at = start;
    while let Some(token) = tokens.get(at) {
        let previous = &tokens[at - 1];
        if at > start && token.line > previous.line && ends_expression(previous) && !continues(token) {
            break;
        }
        if let Some(close) = closing(tokens, at) {
            at = close + 1;
            continue;
        }
        if token.kind == Kind::Punct && matches!(token.text.as_str(), "," | ";" | ")" | "]" | "}") {
            break;
        }
        at += 1;
    }
    Some(start..at)
}

/// The name of the function whose parameters start at `start`: `name` in `function name(` and a method's `name(`
/// (for a block body, not an arrow), and the binding in `name = (…) =>`, `name: Type = (…) =>`, `name: (…) =>` and
/// `name = function apply(…)` (rather than the expression's own name), `async` allowed before the parameters or
/// `function`.
fn declared(tokens: &[Token], start: usize, arrow: bool) -> Option<String> {
    let mut at = start.checked_sub(1)?;
    let before = &tokens[at];
    let named = !arrow && before.kind == Kind::Ident && !HEADS.contains(&before.text.as_str()) && !before.is_word("async");
    let own = named.then(|| before.text.clone());
    let expression = |at: usize| at.checked_sub(1).is_some_and(|keyword| tokens[keyword].is_word("function"));
    if own.is_some() && !expression(at) {
        return own;
    }
    // Past `function` and `async` to what comes before them, the declaration's own name when nothing does.
    if own.is_some() || (!arrow && before.is_word("function")) {
        let function = at - usize::from(own.is_some());
        let Some(previous) = function.checked_sub(1) else {
            return own;
        };
        at = previous;
    }
    if tokens[at].is_word("async") {
        let Some(previous) = at.checked_sub(1) else {
            return own;
        };
        at = previous;
    }
    if tokens[at].is("=") {
        let binding = super::assigned::assigned(tokens, at + 1);
        return binding.map(|name| name.rsplit('.').next().unwrap_or(&name).to_owned()).or(own);
    }
    let name = at.checked_sub(1).map(|index| &tokens[index]);
    let property = tokens[at].is(":") && name.is_some_and(|name| name.kind == Kind::Ident);
    property.then(|| name.map(|name| name.text.clone())).flatten().or(own)
}
