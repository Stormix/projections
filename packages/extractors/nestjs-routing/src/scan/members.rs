//! A class's header and body: its name, and each method with its decorators, parameters and return type. Properties
//! are skipped, ending where TypeScript ends them (a `;`, or a line break where the statement can't go on).

use super::ends::{body_start, property_end};
use super::{Class, Decorator, Method, Parameter, decorator};
use crate::lexer::{Kind, Token};
use crate::syntax::{closing, skip_angles, split, written};

/// Words that modify a member rather than name it, when a name follows them.
const MODIFIERS: [&str; 13] = [
    "public",
    "private",
    "protected",
    "static",
    "readonly",
    "async",
    "abstract",
    "override",
    "declare",
    "accessor",
    "get",
    "set",
    "export",
];

/// The class whose `class` keyword is at `at`, with `decorators`, and the index after its body.
pub(super) fn class(tokens: &[Token], at: usize, decorators: Vec<Decorator>) -> (Class, usize) {
    let mut index = at + 1;
    let named = tokens
        .get(index)
        .filter(|token| token.kind == Kind::Ident && !matches!(token.text.as_str(), "extends" | "implements"));
    let name = named.map(|token| token.text.clone()).unwrap_or_default();
    if named.is_some() {
        index += 1;
    }
    let mut class = Class {
        name,
        line: tokens[at].line,
        decorators,
        methods: Vec::new(),
        extends: None,
        module_scope: false,
    };
    let Some(open) = body(tokens, index) else {
        return (class, index);
    };
    class.extends = heritage(&tokens[skip_angles(tokens, index).min(open)..open]);
    let Some(close) = closing(tokens, open) else {
        return (class, tokens.len());
    };
    class.methods = methods(&tokens[open + 1..close]);
    (class, close + 1)
}

/// The `extends` clause among a class's heritage clauses, as written.
fn heritage(tokens: &[Token]) -> Option<String> {
    let start = tokens.iter().position(|token| token.is_word("extends"))? + 1;
    let mut angle = 0usize;
    let mut index = start;
    while let Some(token) = tokens.get(index) {
        match token.text.as_str() {
            "(" | "[" | "{" if token.kind == Kind::Punct => index = closing(tokens, index).unwrap_or(tokens.len()),
            "<" if token.kind == Kind::Punct => angle += 1,
            ">" if token.kind == Kind::Punct => angle = angle.saturating_sub(1),
            "implements" if angle == 0 && token.kind == Kind::Ident => break,
            _ => {}
        }
        index += 1;
    }
    Some(written(&tokens[start..index.min(tokens.len())]))
}

/// Words that begin another declaration, so a class header that reaches one has no body.
const DECLARATIONS: [&str; 8] = ["class", "function", "import", "export", "const", "let", "var", "interface"];

/// The index of the `{` that opens the class body, past its type parameters (`const`, `in` and `out` ones included)
/// and heritage clauses; none when the header ends (a `;`, a `}`, a decorator or another declaration) first. Brackets are skipped whole, so each token is visited
/// at most once.
fn body(tokens: &[Token], from: usize) -> Option<usize> {
    let mut angle = 0usize;
    let mut index = from;
    while let Some(token) = tokens.get(index) {
        // `const` (like `in` and `out`, which begin nothing) may modify a type parameter: `class C<const T>`.
        let previous = index.checked_sub(1).and_then(|before| tokens.get(before));
        let parameter = angle > 0 && token.is_word("const") && previous.is_some_and(|previous| previous.is("<") || previous.is(","));
        if token.kind == Kind::Ident && DECLARATIONS.contains(&token.text.as_str()) && !parameter {
            return None;
        }
        match token.text.as_str() {
            _ if token.kind != Kind::Punct => {}
            "{" if angle == 0 => return Some(index),
            "(" | "[" | "{" => index = closing(tokens, index)?,
            "<" => angle += 1,
            ">" => angle = angle.saturating_sub(1),
            ";" | "}" | ")" | "]" | "@" => return None,
            _ => {}
        }
        index += 1;
    }
    None
}

/// Whether `token` can begin a member's name.
fn starts_name(token: Option<&Token>) -> bool {
    token.is_some_and(|token| matches!(token.kind, Kind::Ident | Kind::Str | Kind::Number) || token.is("[") || token.is("*"))
}

/// The methods of a class body.
fn methods(tokens: &[Token]) -> Vec<Method> {
    let mut methods = Vec::new();
    let mut pending: Vec<Decorator> = Vec::new();
    let (mut at, mut is_static) = (0, false);
    while at < tokens.len() {
        let token = &tokens[at];
        if token.is("@")
            && let Some((decorator, next)) = decorator(tokens, at)
        {
            pending.push(decorator);
            at = next;
            continue;
        }
        if token.is_word("static") && tokens.get(at + 1).is_some_and(|next| next.is("{")) {
            at = closing(tokens, at + 1).map_or(tokens.len(), |close| close + 1);
            pending.clear();
            continue;
        }
        if token.kind == Kind::Ident && MODIFIERS.contains(&token.text.as_str()) && starts_name(tokens.get(at + 1)) {
            is_static |= token.text == "static";
            at += 1;
            continue;
        }
        if token.is("*") || token.is(";") {
            at += 1;
            continue;
        }
        let Some((name, after)) = name(tokens, at) else {
            pending.clear();
            is_static = false;
            at += 1;
            continue;
        };
        let line = token.line;
        let mut index = after;
        if tokens.get(index).is_some_and(|next| next.is("?") || next.is("!")) {
            index += 1;
        }
        index = skip_angles(tokens, index);
        let decorators = std::mem::take(&mut pending);
        if tokens.get(index).is_some_and(|next| next.is("(")) {
            let (method, next) = method(tokens, index, name, line, decorators, is_static);
            methods.push(method);
            at = next;
        } else {
            at = property_end(tokens, index);
        }
        is_static = false;
    }
    methods
}

/// The member name at `at`, as written, and the index after it.
fn name(tokens: &[Token], at: usize) -> Option<(String, usize)> {
    let token = &tokens[at];
    match token.kind {
        Kind::Ident | Kind::Number => Some((token.text.clone(), at + 1)),
        Kind::Str => Some((token.value.clone().unwrap_or_default(), at + 1)),
        Kind::Punct if token.is("[") => {
            let close = closing(tokens, at)?;
            Some((written(&tokens[at..=close]), close + 1))
        }
        _ => None,
    }
}

/// The method whose parameters open at `open`, and the index after its body (or its `;`).
fn method(tokens: &[Token], open: usize, name: String, line: usize, decorators: Vec<Decorator>, is_static: bool) -> (Method, usize) {
    let close = closing(tokens, open).unwrap_or(tokens.len());
    let parameters = split(&tokens[(open + 1).min(close)..close], true)
        .into_iter()
        .map(parameter)
        .collect();
    let mut index = close + 1;
    let mut returns = None;
    if tokens.get(index).is_some_and(|token| token.is(":")) {
        let start = body_start(tokens, index + 1);
        returns = Some(written(&tokens[index + 1..start]));
        index = start;
    }
    let next = match tokens.get(index) {
        Some(token) if token.is("{") => closing(tokens, index).map_or(tokens.len(), |close| close + 1),
        Some(token) if token.is(";") => index + 1,
        _ => index,
    };
    let method = Method {
        name,
        line,
        decorators,
        parameters,
        returns,
        is_static,
    };
    (method, next)
}

/// A parameter: its decorators, then the rest as written.
fn parameter(tokens: &[Token]) -> Parameter {
    let mut decorators = Vec::new();
    let mut at = 0;
    while tokens.get(at).is_some_and(|token| token.is("@")) {
        let Some((decorator, next)) = decorator(tokens, at) else {
            break;
        };
        decorators.push(decorator);
        at = next;
    }
    Parameter {
        decorators,
        text: written(&tokens[at.min(tokens.len())..]),
    }
}
