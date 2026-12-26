//! What a source file declares that routes come from: its imports, its decorated classes and their methods, the
//! calls that configure an application (`NestFactory.create`, `setGlobalPrefix`, `enableVersioning`,
//! `RouterModule.register`), the functions it declares, which tell an implementation of a method from a use of it, and
//! the `const` declarations, enums and exports at its top level that a path may be built from. The facts are as written; deciding what they mean to NestJS is
//! [`crate::controllers`]' and [`crate::application`]'s.

mod assigned;
mod declarations;
mod ends;
mod enums;
mod exports;
mod functions;
mod headers;
mod imports;
mod members;
mod patterns;

use crate::lexer::{Token, tokenize};
use crate::syntax::{Expr, arguments, closing, written};
use anyhow::Result;
use std::collections::BTreeSet;
use std::ops::Range;

pub use functions::functions;
pub use imports::{CALLS, calls, imports};

/// A decorator: `@Get(':id')`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Decorator {
    /// Its name as written: `Get`, or `common.Get` through a namespace import.
    pub name: String,
    /// Its arguments when it is called (`@Get()` has none), `None` when it isn't (`@Get`).
    pub arguments: Option<Vec<Expr>>,
    /// It as written, `@Get(':id')`.
    pub text: String,
    pub line: usize,
}

/// A method's parameter: its decorators and the rest of it as written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Parameter {
    pub decorators: Vec<Decorator>,
    /// The parameter after its decorators, as written: `id: string`.
    pub text: String,
}

impl Parameter {
    /// It as written, its decorators included: `@Param('id') id: string`.
    pub fn written(&self) -> String {
        let mut parts: Vec<&str> = self.decorators.iter().map(|decorator| decorator.text.as_str()).collect();
        parts.push(&self.text);
        parts.join(" ")
    }
}

/// A method of a class.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Method {
    /// Its name as written (a computed name in its brackets).
    pub name: String,
    /// The line of its name.
    pub line: usize,
    pub decorators: Vec<Decorator>,
    pub parameters: Vec<Parameter>,
    /// Its declared return type, as written.
    pub returns: Option<String>,
    pub is_static: bool,
}

/// A class, its decorators and its methods.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Class {
    /// Its name; empty for an anonymous class expression.
    pub name: String,
    /// The line of its `class` keyword.
    pub line: usize,
    pub decorators: Vec<Decorator>,
    pub methods: Vec<Method>,
    /// The class it extends, as written (`BaseController<Order>`), when it extends one.
    pub extends: Option<String>,
    /// Whether it is declared at its module's top level, where a name its decorators use is the module's own; inside a
    /// function, a parameter or local may shadow it.
    pub module_scope: bool,
}

impl Class {
    /// The name of the class it extends, when its `extends` clause is a name, with type arguments or not.
    pub fn base(&self) -> Option<&str> {
        let extends = self.extends.as_deref()?;
        let end = extends.find('<').unwrap_or(extends.len());
        let name = extends[..end].trim();
        let identifier = !name.is_empty() && name.chars().all(|c| c == '_' || c == '$' || c.is_alphanumeric());
        identifier.then_some(name)
    }
}

/// One name an `import` declaration binds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Import {
    /// The name it binds in the file.
    pub local: String,
    /// The name the module exports: `*` for a namespace import, `default` for a default one.
    pub imported: String,
    /// The module it is imported from.
    pub source: String,
}

/// A call to one of the methods [`CALLS`] names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Call {
    /// What it calls, its receiver's names joined with `.`: `app.setGlobalPrefix`, `RouterModule.register`.
    pub callee: String,
    pub arguments: Vec<Expr>,
    /// It as written.
    pub text: String,
    pub line: usize,
    /// The index of its method's name among the file's tokens.
    pub at: usize,
}

/// A function a file declares by name: `function setGlobalPrefix(prefix) {…}`, a method, or a function expression or
/// arrow function assigned to a name or property (`const configure = (app) => …`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Function {
    pub name: String,
    /// The indexes of its body's tokens among the file's.
    pub body: Range<usize>,
}

impl Call {
    /// The method it calls: the callee's last name.
    pub fn method(&self) -> &str {
        self.callee.rsplit('.').next().unwrap_or(&self.callee)
    }

    /// What it is called on: the callee without its last name (`app`, `core.RouterModule`).
    pub fn receiver(&self) -> &str {
        self.callee.rsplit_once('.').map_or("", |(receiver, _)| receiver)
    }
}

/// A `const` declared at a module's top level, `export const PREFIX = 'api'`, or an exported `let`, `var`, function,
/// class or namespace, whose value is never read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Constant {
    pub name: String,
    /// Its value as written, when it is a string, a template literal or a name or member (`ApiPath.Rest`), an `as`
    /// assertion after it left out; `None` for any other value, or none.
    pub value: Option<String>,
    /// Whether `export` declares it, so another module may import it by its name.
    pub exported: bool,
    pub line: usize,
}

/// An enum declared at a module's top level, `enum ApiPath { Rest = 'rest' }`, `const` or not.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Enum {
    pub name: String,
    /// Each member and its initializer as written; `None` for a member without one.
    pub members: Vec<(String, Option<String>)>,
    /// Whether `export` declares it, so another module may import it by its name.
    pub exported: bool,
    pub line: usize,
}

/// One name an `export` list or re-export exports: `export { a as b }`, `export { a } from './a'`,
/// `export * from './a'`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Export {
    /// The name it exports: `*` for every export of `source` (`export * from`).
    pub exported: String,
    /// The name it stands for: the module's own (or one it imports), or, with `source`, that module's export; `*` for
    /// the whole module (`export * as a from`).
    pub local: String,
    /// The module it re-exports from.
    pub source: Option<String>,
}

/// Something in a file the scanner couldn't read, at its line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub line: usize,
    pub message: String,
}

/// What a file declares, and what in it couldn't be read.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Scanned {
    pub imports: Vec<Import>,
    pub classes: Vec<Class>,
    pub calls: Vec<Call>,
    /// The functions it declares by name, which tell an implementation of a method from a use of it.
    pub functions: Vec<Function>,
    /// The `const` declarations (and exported `let`, `var`, functions, classes and namespaces), enums and exports at
    /// its top level, which a path may be built from.
    pub constants: Vec<Constant>,
    pub enums: Vec<Enum>,
    pub exports: Vec<Export>,
    pub problems: Vec<Problem>,
}

/// What `source` declares; an error when it can't be tokenized (a string or comment that never ends).
pub fn scan(source: &str) -> Result<Scanned> {
    let tokens = tokenize(source)?;
    let (imports, problems) = imports(&tokens);
    let declared = declarations::declarations(&tokens);
    Ok(Scanned {
        imports,
        classes: classes(&tokens),
        calls: calls(&tokens),
        functions: functions(&tokens),
        constants: declared.constants,
        enums: declared.enums,
        exports: declared.exports,
        problems,
    })
}

/// The decorator at `at` (an `@`) and the index after it, or `None` when no name follows the `@`.
pub fn decorator(tokens: &[Token], at: usize) -> Option<(Decorator, usize)> {
    let mut end = at + 1;
    let mut name = tokens
        .get(end)
        .filter(|token| token.kind == crate::lexer::Kind::Ident)?
        .text
        .clone();
    end += 1;
    while let [dot, part, ..] = &tokens[end.min(tokens.len())..] {
        if !dot.is(".") || part.kind != crate::lexer::Kind::Ident {
            break;
        }
        name.push('.');
        name.push_str(&part.text);
        end += 2;
    }
    // Only a called decorator has arguments to read; the tokenizer matched its parentheses, so this never searches.
    let called = tokens.get(end).is_some_and(|token| token.is("("));
    let close = if called { closing(tokens, end) } else { None };
    let arguments = close.map(|close| {
        let arguments = crate::syntax::arguments(&tokens[end + 1..close]);
        end = close + 1;
        arguments
    });
    let decorator = Decorator {
        name,
        arguments,
        text: written(&tokens[at..end]),
        line: tokens[at].line,
    };
    Some((decorator, end))
}

/// Modifiers that may come between a class's decorators and its `class` keyword.
const CLASS_MODIFIERS: [&str; 4] = ["export", "default", "abstract", "declare"];

/// The indexes of the `class` keywords at the top level of `tokens`, inside no bracket.
fn top_level_classes(tokens: &[Token]) -> BTreeSet<usize> {
    let mut found = BTreeSet::new();
    let mut at = 0;
    while at < tokens.len() {
        if tokens[at].is_word("class") {
            found.insert(at);
        }
        at = closing(tokens, at).map_or(at + 1, |close| close + 1);
    }
    found
}

/// Every class in `tokens`, with the decorators before it; a class inside another class's body isn't read.
fn classes(tokens: &[Token]) -> Vec<Class> {
    let top = top_level_classes(tokens);
    let mut classes = Vec::new();
    let mut pending = Vec::new();
    let mut at = 0;
    while at < tokens.len() {
        let token = &tokens[at];
        if token.is("@")
            && let Some((decorator, next)) = decorator(tokens, at)
        {
            pending.push(decorator);
            at = next;
            continue;
        }
        let member = at > 0 && (tokens[at - 1].is(".") || tokens[at - 1].is("?."));
        if token.is_word("class") && !member {
            let (mut class, next) = members::class(tokens, at, std::mem::take(&mut pending));
            class.module_scope = top.contains(&at);
            classes.push(class);
            at = next;
            continue;
        }
        if !CLASS_MODIFIERS.iter().any(|modifier| token.is_word(modifier)) {
            pending.clear();
        }
        at += 1;
    }
    classes
}

/// The arguments of a call whose parentheses open at `open`, and the index after them.
fn call_arguments(tokens: &[Token], open: usize) -> Option<(Vec<Expr>, usize)> {
    if !tokens.get(open)?.is("(") {
        return None;
    }
    let close = closing(tokens, open)?;
    Some((arguments(&tokens[open + 1..close]), close + 1))
}

#[cfg(test)]
mod tests;
