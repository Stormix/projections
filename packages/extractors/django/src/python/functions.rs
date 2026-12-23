//! A module's top-level functions, and what the simplest of them return.

use super::lex::{self, Kind, Line};
use super::parser::Parser;
use super::{Expr, Function, Module};
use std::collections::{BTreeMap, BTreeSet};

impl Module {
    /// The helpers a call may inline, by name: each function the module
    /// defines once, that returns a call, and whose name nothing else binds
    /// or changes. A call uses one only after its line.
    pub fn helpers(&self) -> BTreeMap<&str, &Function> {
        let mut defined: BTreeMap<&str, Vec<&Function>> = BTreeMap::new();
        for function in &self.functions {
            defined.entry(&function.name).or_default().push(function);
        }
        let rebound: BTreeSet<&str> = self
            .imports
            .keys()
            .map(String::as_str)
            .chain(self.assignments.iter().map(|(key, ..)| key.as_str()))
            .chain(self.changes.iter().map(|(key, _)| key.as_str()))
            .chain(self.classes.iter().map(|class| class.name.as_str()))
            .collect();
        defined
            .into_iter()
            .filter_map(|(name, functions)| match functions.as_slice() {
                [function] if function.returns.is_some() && !rebound.contains(name) => Some((name, *function)),
                _ => None,
            })
            .collect()
    }
}

/// The function a `def` line declares, with what it returns when its body
/// (`None` for a decorated function) is that simple.
pub(super) fn function(header: &Line, body: Option<&[Line]>, source: &str, path: &str) -> Option<Function> {
    let name = header.tokens.get(1).filter(|t| t.kind == Kind::Name)?;
    Some(Function {
        name: name.text.clone(),
        line: header.tokens[0].line,
        returns: body.and_then(|body| returned(header, body, source, path)),
    })
}

/// The call a function returns, when it takes no parameters and its whole
/// body (a docstring aside) is one `return` of a call the parser reads.
fn returned(header: &Line, body: &[Line], source: &str, path: &str) -> Option<Expr> {
    let tokens = &header.tokens;
    let op = |index: usize, text: &str| tokens.get(index).is_some_and(|t| t.kind == Kind::Op && t.text == text);
    if !(op(2, "(") && op(3, ")")) {
        return None;
    }
    // The colon that ends the header, after any return annotation.
    let mut depth = 0usize;
    let mut colon = None;
    for (index, token) in tokens.iter().enumerate().skip(4) {
        if token.kind != Kind::Op {
            continue;
        }
        match token.text.as_str() {
            "(" | "[" | "{" => depth += 1,
            ")" | "]" | "}" => depth = depth.saturating_sub(1),
            ":" if depth == 0 => {
                colon = Some(index);
                break;
            }
            _ => {}
        }
    }
    let inline = &tokens[colon? + 1..];
    let statements: Vec<&[lex::Token]> = if inline.is_empty() {
        body.iter().map(|line| line.tokens.as_slice()).collect()
    } else {
        vec![inline]
    };
    let is_docstring = |statement: &[lex::Token]| {
        matches!(
            statement,
            [lex::Token {
                kind: Kind::Str { .. },
                ..
            }]
        )
    };
    let statement = match statements.as_slice() {
        [statement] => *statement,
        [docstring, statement] if is_docstring(docstring) => *statement,
        _ => return None,
    };
    let (keyword, value) = statement.split_first()?;
    if keyword.kind != Kind::Name || keyword.text != "return" || value.is_empty() {
        return None;
    }
    let mut parser = Parser {
        tokens: value,
        position: 0,
        source,
        path,
    };
    // Only a call inlines as a field or operation; anything else (a name, an
    // expression kept as its text) leaves the helper's call to stand as it is.
    match parser.expression().ok()? {
        call @ Expr::Call(_) if parser.position == value.len() => Some(call),
        _ => None,
    }
}
