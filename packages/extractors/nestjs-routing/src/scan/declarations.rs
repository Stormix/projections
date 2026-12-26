//! What a module declares at its top level that a path may be built from: its `const` declarations, its enums and its
//! exports (an exported `let`, `var`, function, class or namespace too, whose value is never read). Values are kept as
//! written, for [`crate::values`] to read; nothing is evaluated.

use super::ends::{annotation_end, declarator_end, value_ends};
use super::enums::enumeration;
use super::exports::exports;
use super::patterns::bound_names;
use super::{Constant, Enum, Export};
use crate::lexer::{Kind, Token};
use crate::syntax::{closing, written};

/// What [`declarations`] finds.
#[derive(Default)]
pub(super) struct Declarations {
    pub constants: Vec<Constant>,
    pub enums: Vec<Enum>,
    pub exports: Vec<Export>,
}

/// The `const` declarations, enums and exports at the top level of `tokens`: inside no bracket, so a function's or a
/// class's own are never read.
pub(super) fn declarations(tokens: &[Token]) -> Declarations {
    let mut found = Declarations::default();
    let mut at = 0;
    while at < tokens.len() {
        let token = &tokens[at];
        let member = at > 0 && (tokens[at - 1].is(".") || tokens[at - 1].is("?."));
        // `const` in an assertion (`'a' as const`) or a type parameter (`<const T>`) declares nothing.
        let modifier = at > 0 && (tokens[at - 1].is_word("as") || tokens[at - 1].is("<") || tokens[at - 1].is(","));
        let next = if member || (modifier && token.is_word("const")) {
            None
        } else if token.is_word("const") && !tokens.get(at + 1).is_some_and(|next| next.is_word("enum")) {
            Some(constants(tokens, at + 1, exported(tokens, at), &mut found.constants))
        } else if (token.is_word("let") || token.is_word("var")) && exported(tokens, at) {
            // Its value may change, so it's never read, but it's still what the module exports by that name.
            let first = found.constants.len();
            let next = constants(tokens, at + 1, true, &mut found.constants);
            found.constants[first..].iter_mut().for_each(|declared| declared.value = None);
            Some(next)
        } else if ["function", "class", "namespace", "module"].iter().any(|word| token.is_word(word)) && exported(tokens, at) {
            // A generator's `*` comes before its name.
            let name = if tokens.get(at + 1).is_some_and(|star| star.is("*")) {
                at + 2
            } else {
                at + 1
            };
            if let Some(name) = tokens.get(name).filter(|name| name.kind == Kind::Ident) {
                found.constants.push(Constant {
                    name: name.text.clone(),
                    value: None,
                    exported: true,
                    line: name.line,
                });
            }
            None
        } else if token.is_word("enum") {
            enumeration(tokens, at, exported(tokens, at), &mut found.enums)
        } else if token.is_word("export") {
            exports(tokens, at, &mut found.exports)
        } else {
            None
        };
        at = match (next, closing(tokens, at)) {
            (Some(next), _) => next.max(at + 1),
            (None, Some(close)) => close + 1,
            (None, None) => at + 1,
        };
    }
    found
}

/// Whether the declaration whose keyword is at `at` (`const`, `enum`, `let`, `function`, `namespace`, `module`...) is exported:
/// `export` before it, past `declare`, a `const enum`'s `const`, an `async` function's `async` and an `abstract`
/// class's `abstract`.
fn exported(tokens: &[Token], at: usize) -> bool {
    const MODIFIERS: [&str; 4] = ["declare", "const", "async", "abstract"];
    let mut before = at;
    while before > 0 && MODIFIERS.iter().any(|modifier| tokens[before - 1].is_word(modifier)) {
        before -= 1;
    }
    before > 0 && tokens[before - 1].is_word("export")
}

/// The end of the value at `at` that [`crate::values`] may read (a string, a template literal, or a name or member such
/// as `ApiPath.Rest`), past an `as` type assertion (`'api' as const`), with the end of what it keeps; `None` for any
/// other expression.
fn operand(tokens: &[Token], at: usize) -> Option<(usize, usize)> {
    let first = tokens.get(at)?;
    let mut end = at + 1;
    match first.kind {
        Kind::Str | Kind::Template => {}
        Kind::Ident => {
            while let [dot, name, ..] = &tokens[end.min(tokens.len())..] {
                if !dot.is(".") || name.kind != Kind::Ident {
                    break;
                }
                end += 2;
            }
        }
        _ => return None,
    }
    let kept = end;
    if tokens.get(end).is_some_and(|word| word.is_word("as")) && tokens.get(end + 1).is_some_and(|kind| kind.kind == Kind::Ident) {
        end += 2;
    }
    Some((kept, end))
}

/// The declarators of the `const` declaration whose first name is at `at`, each with its value as written when it is
/// one [`operand`] reads (`exported` when the declaration is); returns where reading stopped. A destructuring pattern's
/// names are declared without a value read.
fn constants(tokens: &[Token], mut at: usize, exported: bool, found: &mut Vec<Constant>) -> usize {
    loop {
        let Some(first) = tokens.get(at) else {
            return at;
        };
        let (names, after) = if first.kind == Kind::Ident {
            (vec![first], at + 1)
        } else if let Some(close) = closing(tokens, at).filter(|_| first.is("{") || first.is("[")) {
            (bound_names(&tokens[at + 1..close]), close + 1)
        } else {
            return at;
        };
        at = after;
        if tokens.get(at).is_some_and(|colon| colon.is(":")) {
            at = annotation_end(tokens, at + 1);
        }
        let mut value = None;
        if tokens.get(at).is_some_and(|equals| equals.is("=")) {
            at += 1;
            match operand(tokens, at).filter(|(_, end)| value_ends(tokens, *end)) {
                Some((kept, end)) if first.kind == Kind::Ident => {
                    value = Some(written(&tokens[at..kept]));
                    at = end;
                }
                _ => at = declarator_end(tokens, at),
            }
        }
        found.extend(names.into_iter().map(|name| Constant {
            name: name.text.clone(),
            value: value.clone(),
            exported,
            line: name.line,
        }));
        if !tokens.get(at).is_some_and(|comma| comma.is(",")) {
            return at;
        }
        at += 1;
    }
}
