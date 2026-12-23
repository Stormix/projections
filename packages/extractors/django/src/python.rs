//! The part of Python a migration module is written in, read without Python:
//! imports, top-level assignments, classes and the assignments in their
//! bodies, what a parameterless top-level function returns when its body is
//! one `return`, whose values are literals, names, attribute paths and calls, and
//! the forms a list of operations is built with (`a + b`, a starred item, a
//! list comprehension). Anything else (another operator, a lambda, an
//! f-string) is kept as its source text, never evaluated.

mod atoms;
mod comprehensions;
mod functions;
mod imports;
mod lex;
mod parser;
mod render;
mod strings;
mod touched;

#[cfg(test)]
mod tests;

pub use render::render;

use anyhow::{Result, bail};
use functions::function;
use imports::{from_imports, imports};
use lex::{Kind, Line, tokenize};
use parser::Parser;
use std::collections::BTreeMap;
use touched::touched;

/// A Python expression, as far as a migration needs one read.
#[derive(Clone, Debug, PartialEq)]
pub enum Expr {
    Str(String),
    Number(String),
    Bool(bool),
    None,
    Name(String),
    Attribute(Box<Expr>, String),
    Call(Call),
    List(Vec<Expr>),
    Tuple(Vec<Expr>),
    Set(Vec<Expr>),
    Dict(Vec<(Expr, Expr)>),
    /// `a + b + …`: its operands, and its source text.
    Sum(Vec<Expr>, String),
    /// `*items` in a list or tuple, which unpacks into it.
    Starred(Box<Expr>),
    /// `[element for name in iterable if condition …]`.
    Comprehension(Box<Comprehension>),
    /// Anything else, as its source text.
    Opaque(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Comprehension {
    pub element: Expr,
    pub clauses: Vec<Clause>,
    /// The source text.
    pub text: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Clause {
    /// `for target in iterable`.
    For(Target, Expr),
    If(Condition),
}

/// What a comprehension's `for` binds each item to.
#[derive(Clone, Debug, PartialEq)]
pub enum Target {
    /// `for name in …`: the item.
    Name(String),
    /// `for a, b in …` or `for (a,) in …`: the item's parts, one name each.
    Unpack(Vec<String>),
}

impl Target {
    pub fn names(&self) -> &[String] {
        match self {
            Target::Name(name) => std::slice::from_ref(name),
            Target::Unpack(names) => names,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Condition {
    /// `left == right`, `!=`, `in` or `not in`.
    Compare(Expr, Comparison, Expr),
    /// Any other condition, as its source text.
    Opaque(String),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Comparison {
    Equal,
    NotEqual,
    In,
    NotIn,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    pub function: Box<Expr>,
    pub args: Vec<Expr>,
    pub kwargs: Vec<(String, Expr)>,
    pub line: usize,
}

impl Call {
    /// The keyword argument `name`, or else the positional argument at `position`.
    pub fn arg(&self, position: usize, name: &str) -> Option<&Expr> {
        self.kwarg(name).or_else(|| self.args.get(position))
    }

    pub fn kwarg(&self, name: &str) -> Option<&Expr> {
        self.kwargs.iter().find(|(key, _)| key == name).map(|(_, value)| value)
    }
}

impl Expr {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Expr::Str(text) => Some(text),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Expr::Bool(value) => Some(*value),
            _ => None,
        }
    }

    pub fn as_int(&self) -> Option<i64> {
        match self {
            Expr::Number(text) => text.replace('_', "").parse().ok(),
            _ => None,
        }
    }

    /// The items of a list, tuple or set; `None` for one a starred item unpacks into.
    pub fn items(&self) -> Option<&[Expr]> {
        match self {
            Expr::List(items) | Expr::Tuple(items) | Expr::Set(items) if !items.iter().any(|item| matches!(item, Expr::Starred(_))) => {
                Some(items)
            }
            _ => None,
        }
    }

    pub fn is_none(&self) -> bool {
        matches!(self, Expr::None)
    }
}

/// A module: what its imports bind, its top-level assignments and its classes' assignments.
#[derive(Debug, Default)]
pub struct Module {
    /// Each name an import binds, and the dotted path it binds it to.
    pub imports: BTreeMap<String, String>,
    /// The module's own `name = value` statements at its top level, in
    /// order, with their lines; those it couldn't read are left out.
    pub assignments: Vec<(String, Expr, usize)>,
    /// The names other statements may rebind or change (`OPS += …`,
    /// `OPS.append(…)`, an assignment in an `if` block), with their lines.
    pub changes: Vec<(String, usize)>,
    pub classes: Vec<Class>,
    /// The module's top-level `def` statements, decorated or not, in order.
    pub functions: Vec<Function>,
}

/// A top-level function.
#[derive(Debug)]
pub struct Function {
    pub name: String,
    pub line: usize,
    /// The call it returns, when it takes no parameters, has no decorator
    /// and its whole body (a docstring aside) is one `return` of a readable
    /// call, as Django's generated helpers (`def _uuid_id(): return
    /// models.UUIDField(…)`) are; otherwise `None`.
    pub returns: Option<Expr>,
}

#[derive(Debug)]
pub struct Class {
    pub name: String,
    pub line: usize,
    /// The class body's `name = value` assignments, in order, with their lines.
    pub assignments: Vec<(String, Expr, usize)>,
}

impl Class {
    pub fn get(&self, name: &str) -> Option<&Expr> {
        self.assignments
            .iter()
            .rev()
            .find(|(key, ..)| key == name)
            .map(|(_, value, _)| value)
    }
}

impl Module {
    /// The value the top-level assignment to `name` last gave it before `line`.
    pub fn value(&self, name: &str, line: usize) -> Option<(&Expr, usize)> {
        self.assignments
            .iter()
            .rev()
            .find(|(key, _, at)| key == name && *at < line)
            .map(|(_, value, at)| (value, *at))
    }

    /// The line of a statement that may change `name` after line `after` and before line `before`.
    pub fn changed(&self, name: &str, after: usize, before: usize) -> Option<usize> {
        self.changes
            .iter()
            .find(|(key, at)| key == name && *at > after && *at < before)
            .map(|(_, at)| *at)
    }

    /// The dotted path a name or attribute path refers to: its first name
    /// through the module's imports.
    pub fn dotted(&self, expr: &Expr) -> Option<String> {
        match expr {
            Expr::Name(name) => Some(self.imports.get(name).cloned().unwrap_or_else(|| name.clone())),
            Expr::Attribute(base, attribute) => Some(format!("{}.{attribute}", self.dotted(base)?)),
            _ => None,
        }
    }
}

/// Reads `source` (at `path`, in the package `package`, against which
/// relative imports resolve): its imports, its top-level assignments and its
/// top-level classes with the assignments in their bodies, and its top-level
/// functions with what the simplest of them return. Other statements are
/// passed over unread.
pub fn parse(source: &str, path: &str, package: &str) -> Result<Module> {
    let lines = tokenize(source, path)?;
    let mut module = Module::default();
    let mut index = 0;
    let mut decorated = false;
    while index < lines.len() {
        let line = &lines[index];
        index += 1;
        if line.indent != 0 {
            continue;
        }
        let first = &line.tokens[0];
        let decorator = first.kind == Kind::Op && first.text == "@";
        let after_decorator = std::mem::replace(&mut decorated, decorator);
        match (&first.kind, first.text.as_str()) {
            (Kind::Name, "import") => imports(&line.tokens[1..], &mut module.imports),
            (Kind::Name, "from") => from_imports(&line.tokens[1..], package, &mut module.imports),
            (Kind::Name, "class") => {
                let body_start = index;
                while index < lines.len() && lines[index].indent > 0 {
                    index += 1;
                }
                module.classes.push(class(line, &lines[body_start..index], source, path)?);
            }
            (Kind::Name, "def") => {
                let body_start = index;
                while index < lines.len() && lines[index].indent > 0 {
                    index += 1;
                }
                let body = (!after_decorator).then(|| &lines[body_start..index]);
                module.functions.extend(function(line, body, source, path));
            }
            (Kind::Name, "async") | (Kind::Op, "@") => {}
            // A block may rebind or change any name its statements do.
            (Kind::Name, "if" | "elif" | "else" | "for" | "while" | "try" | "except" | "finally" | "with" | "match") => {
                module.changes.extend(touched(line));
                while index < lines.len() && lines[index].indent > 0 {
                    module.changes.extend(touched(&lines[index]));
                    index += 1;
                }
            }
            // A module-level value a class may name; one that can't be read only changes what it names.
            (Kind::Name, _) => match assignment(line, source, path) {
                Ok(Some(assignment)) => module.assignments.push(assignment),
                _ => module.changes.extend(touched(line)),
            },
            _ => {}
        }
    }
    Ok(module)
}

/// A `name = value` statement's name, value and line; `None` for another statement.
fn assignment(line: &Line, source: &str, path: &str) -> Result<Option<(String, Expr, usize)>> {
    let tokens = &line.tokens;
    let (Some(target), Some(equals)) = (tokens.first(), tokens.get(1)) else {
        return Ok(None);
    };
    if target.kind != Kind::Name || equals.kind != Kind::Op || equals.text != "=" {
        return Ok(None);
    }
    let mut parser = Parser {
        tokens: &tokens[2..],
        position: 0,
        source,
        path,
    };
    let value = parser.expression()?;
    if parser.position < parser.tokens.len() {
        // `a = b, c`: a tuple without brackets.
        let mut items = vec![value];
        while parser.peek_op(",") {
            parser.position += 1;
            if parser.peek().is_none() {
                break;
            }
            items.push(parser.expression()?);
        }
        if parser.position < parser.tokens.len() {
            bail!("{path}:{}: can't read the assignment to {}", target.line, target.text);
        }
        return Ok(Some((target.text.clone(), Expr::Tuple(items), target.line)));
    }
    Ok(Some((target.text.clone(), value, target.line)))
}

fn class(header: &Line, body: &[Line], source: &str, path: &str) -> Result<Class> {
    let tokens = &header.tokens;
    let name = tokens.get(1).map(|t| t.text.clone()).unwrap_or_default();
    let mut assignments = Vec::new();
    // The class body's own statements, at its first line's indentation; a method's body is deeper.
    let indent = body.first().map_or(0, |line| line.indent);
    for line in body.iter().filter(|line| line.indent == indent) {
        if let Some(assignment) = assignment(line, source, path)? {
            assignments.push(assignment);
        }
    }
    Ok(Class {
        name,
        line: tokens[0].line,
        assignments,
    })
}
