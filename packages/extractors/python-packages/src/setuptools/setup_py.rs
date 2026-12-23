//! What `setup.py` passes to `setup()`, read from its tokens without running it.

use super::bindings::bound_once;
use super::packages::{Packages, packages};
use super::tokens::{Spanned, Token, tokenize};
use super::without_comment;

/// A keyword argument passed to `setup()`: the line it starts on, and its value when it is a literal (or, for a
/// requirements keyword, a name the module binds exactly once to one).
#[derive(Debug)]
pub(super) struct Argument {
    pub(super) line: usize,
    pub(super) value: Option<Literal>,
}

/// What `setup.py` passes to `setup()`.
#[derive(Debug, Default)]
pub(super) struct SetupPy {
    pub(super) name: Option<Argument>,
    pub(super) python_requires: Option<Argument>,
    pub(super) install_requires: Option<Argument>,
    pub(super) extras_require: Option<Argument>,
    /// The `packages` it passes, with the line of the keyword.
    pub(super) packages: Option<(usize, Packages)>,
    /// The line of a `**` argument, which can pass either.
    pub(super) splat: Option<usize>,
    /// Whether it calls `setup()` where it can be read.
    pub(super) called: bool,
}

/// Reads the first call of `setup` (or `<module>.setup`) in `setup.py`'s tokens, never running it: its `name`,
/// `python_requires`, `install_requires`, `extras_require` and `packages` keyword arguments, and whether it passes
/// others with `**`.
pub(super) fn setup_py(text: &str) -> SetupPy {
    let tokens = tokenize(text);
    let mut py = SetupPy::default();
    let call = (0..tokens.len()).find(|&at| {
        tokens[at].token == Token::Name("setup".into())
            && tokens.get(at + 1).is_some_and(|next| next.token == Token::op("("))
            && (at == 0 || tokens[at - 1].token != Token::Name("def".into()))
    });
    let Some(call) = call else {
        return py;
    };
    py.called = true;
    let arguments = arguments(&tokens[call + 2..]);
    for argument in arguments.iter().copied() {
        match argument {
            [first, ..] if first.token == Token::op("**") => py.splat = py.splat.or(Some(first.line)),
            [name, equals, value @ ..] if equals.token == Token::op("=") => {
                let Token::Name(keyword) = &name.token else {
                    continue;
                };
                if keyword == "packages" {
                    py.packages = packages(value).map(|packages| (name.line, packages));
                    continue;
                }
                let (slot, lists) = match keyword.as_str() {
                    "name" => (&mut py.name, false),
                    "python_requires" => (&mut py.python_requires, false),
                    "install_requires" => (&mut py.install_requires, true),
                    "extras_require" => (&mut py.extras_require, true),
                    _ => continue,
                };
                let value = match value {
                    [
                        Spanned {
                            token: Token::Name(bound), ..
                        },
                    ] if lists => bound_once(&tokens, &arguments, bound),
                    value => literal(value),
                };
                *slot = Some(Argument { line: name.line, value });
            }
            _ => {}
        }
    }
    py
}

/// The arguments of a call whose `(` precedes `tokens`: each one's tokens, up to its closing `)`.
fn arguments(tokens: &[Spanned]) -> Vec<&[Spanned]> {
    let mut arguments = vec![];
    let (mut depth, mut start) = (0usize, 0);
    for (at, spanned) in tokens.iter().enumerate() {
        match &spanned.token {
            Token::Op(op) if matches!(op.as_str(), "(" | "[" | "{") => depth += 1,
            Token::Op(op) if matches!(op.as_str(), ")" | "]" | "}") => {
                if depth == 0 {
                    arguments.push(&tokens[start..at]);
                    return arguments;
                }
                depth -= 1;
            }
            Token::Op(op) if op == "," && depth == 0 => {
                arguments.push(&tokens[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    arguments.push(&tokens[start..]);
    arguments
}

/// A literal value: a string (adjacent strings joined), a list or tuple, or a dict.
#[derive(Debug)]
pub(super) enum Literal {
    String { text: String, line: usize },
    Sequence(Vec<Literal>),
    Dict(Vec<(Literal, Literal)>),
}

/// The literal `tokens` spell, whole; `None` for anything computed (a name, a call, an f-string, `a + b`).
pub(super) fn literal(tokens: &[Spanned]) -> Option<Literal> {
    let mut at = 0;
    let value = value(tokens, &mut at, 0)?;
    (at == tokens.len()).then_some(value)
}

/// Literals nested deeper than this aren't read: a dependency list is a few levels deep, and the bound keeps a
/// `setup.py` of thousands of `[` from overflowing the stack.
const MOST_NESTED: usize = 16;

/// The literal starting at `at`, `depth` literals deep, with `at` moved past it.
fn value(tokens: &[Spanned], at: &mut usize, depth: usize) -> Option<Literal> {
    if depth > MOST_NESTED {
        return None;
    }
    let first = tokens.get(*at)?;
    match &first.token {
        Token::String(_) => {
            let mut text = String::new();
            while let Some(Spanned {
                token: Token::String(part),
                ..
            }) = tokens.get(*at)
            {
                text.push_str(part.as_deref()?);
                *at += 1;
            }
            Some(Literal::String { text, line: first.line })
        }
        Token::Op(open) if matches!(open.as_str(), "[" | "(" | "{") => {
            let close = match open.as_str() {
                "[" => "]",
                "(" => ")",
                _ => "}",
            };
            *at += 1;
            let (mut items, mut entries, mut comma) = (vec![], vec![], false);
            loop {
                if tokens.get(*at)?.token == Token::op(close) {
                    *at += 1;
                    break;
                }
                let item = value(tokens, at, depth + 1)?;
                if open == "{" {
                    if tokens.get(*at)?.token != Token::op(":") {
                        return None;
                    }
                    *at += 1;
                    entries.push((item, value(tokens, at, depth + 1)?));
                } else {
                    items.push(item);
                }
                match &tokens.get(*at)?.token {
                    token if *token == Token::op(",") => {
                        comma = true;
                        *at += 1;
                    }
                    token if *token == Token::op(close) => {}
                    _ => return None,
                }
            }
            match open.as_str() {
                "{" => Some(Literal::Dict(entries)),
                // A parenthesized value without a comma is that value, not a tuple.
                "(" if items.len() == 1 && !comma => items.pop(),
                _ => Some(Literal::Sequence(items)),
            }
        }
        _ => None,
    }
}

/// A requirements list's requirements, each with its line: a list or tuple of strings, or one string of lines, as
/// setuptools reads `install_requires`.
pub(super) fn strings(literal: &Literal) -> Option<Lines> {
    let lines = |text: &str, line: usize| -> Lines {
        text.lines()
            .map(without_comment)
            .filter(|text| !text.is_empty())
            .map(|text| (line, text.to_owned()))
            .collect()
    };
    match literal {
        Literal::String { text, line } => Some(lines(text, *line)),
        Literal::Sequence(items) => {
            let mut all = vec![];
            for item in items {
                let Literal::String { text, line } = item else {
                    return None;
                };
                all.extend(lines(text, *line));
            }
            Some(all)
        }
        Literal::Dict(_) => None,
    }
}

/// A metadata value passed as one string literal (adjacent strings joined).
pub(super) fn text(literal: &Literal) -> Option<&str> {
    match literal {
        Literal::String { text, .. } => Some(text),
        _ => None,
    }
}

/// Requirements, each with the line declaring it.
pub(super) type Lines = Vec<(usize, String)>;

/// An `extras_require` dict: each key (`extra`, or `extra:marker`) with its requirements.
pub(super) fn extras_table(literal: &Literal) -> Option<Vec<(String, Lines)>> {
    let Literal::Dict(entries) = literal else {
        return None;
    };
    entries
        .iter()
        .map(|(key, value)| match key {
            Literal::String { text, .. } => Some((text.clone(), strings(value)?)),
            _ => None,
        })
        .collect()
}
