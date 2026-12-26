//! Types as the source writes them: a declaration's, a struct field's, a composite literal's and a function's first
//! result's.

use super::receivers::Step;
use super::{ORM_TYPES, Orm, closing};
use crate::lex::{Kind, Token};
use std::collections::BTreeMap;

/// A type as the source writes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Type {
    /// One of an ORM's types whose values register models or configure its naming.
    Orm(Orm),
    /// Any other named type: its package's import path (none for the file's own package) and its name.
    Named { path: Option<String>, name: String },
}

/// Go's keywords: never a declared name, and never a type's name.
pub(super) const KEYWORDS: [&str; 25] = [
    "break",
    "case",
    "chan",
    "const",
    "continue",
    "default",
    "defer",
    "else",
    "fallthrough",
    "for",
    "func",
    "go",
    "goto",
    "if",
    "import",
    "interface",
    "map",
    "package",
    "range",
    "return",
    "select",
    "struct",
    "switch",
    "type",
    "var",
];

/// The first result type of a function whose parameters end before `at`: `T`, `(T, error)`, or named results such as
/// `(db *gorm.DB, err error)` and `(a, b T)`.
pub(super) fn result(tokens: &[Token], at: usize, imports: &BTreeMap<String, String>) -> Option<Type> {
    if !tokens.get(at)?.is('(') {
        return type_at(tokens, at, imports);
    }
    let end = closing(tokens, at).saturating_sub(1);
    let mut elements: Vec<Vec<usize>> = vec![vec![]];
    let mut index = at + 1;
    while index < end {
        let token = &tokens[index];
        if token.is(',') {
            elements.push(vec![]);
        } else if token.kind != Kind::Newline {
            elements.last_mut()?.push(index);
        }
        index = match token.kind {
            Kind::Punct('(' | '[' | '{') => closing(tokens, index),
            _ => index + 1,
        };
    }
    // Results are all named or none are: named, the first type is the first element's past its name.
    let named = |element: &Vec<usize>| element.len() > 1 && tokens[element[0]].ident().is_some() && !tokens[element[1]].is('.');
    let first = if elements.iter().any(named) {
        *elements.iter().find(|element| element.len() > 1)?.get(1)?
    } else {
        *elements.first()?.first()?
    };
    type_at(tokens, first, imports)
}

/// The keywords that start a type.
const TYPE_KEYWORDS: [&str; 5] = ["chan", "func", "interface", "map", "struct"];

/// Whether a type starts at `at`, after a name it declares: a name (`T`, `pkg.T`), a pointer, a slice (`[]T`), or a
/// channel, function, interface, map or struct type.
pub(super) fn starts_type(tokens: &[Token], at: usize) -> bool {
    let Some(token) = tokens.get(at) else {
        return false;
    };
    let follows = |character| tokens.get(at + 1).is_some_and(|next| next.is(character));
    match token.ident() {
        Some(name) => !KEYWORDS.contains(&name) || TYPE_KEYWORDS.contains(&name),
        None => (token.is('*') && tokens.get(at + 1).is_some_and(|next| next.ident().is_some())) || (token.is('[') && follows(']')),
    }
}

/// The type at `at`, `T`, `*T`, `pkg.T` or `*xorm.Engine`, by the import paths `imports` gives aliases; `None` for a
/// slice, map, channel, function or anonymous struct, or an expression.
pub(super) fn type_at(tokens: &[Token], at: usize, imports: &BTreeMap<String, String>) -> Option<Type> {
    let at = if tokens.get(at)?.is('*') { at + 1 } else { at };
    let first = tokens.get(at)?.ident()?;
    if KEYWORDS.contains(&first) {
        return None;
    }
    if !tokens.get(at + 1).is_some_and(|token| token.is('.')) {
        return Some(Type::Named {
            path: None,
            name: first.to_owned(),
        });
    }
    let name = tokens.get(at + 2)?.ident()?;
    qualified_type(imports.get(first)?, name)
}

/// The type `name` of the package imported as `path`: an ORM's own type, or `None` for another of its types.
fn qualified_type(path: &str, name: &str) -> Option<Type> {
    let Some(orm) = Orm::of_import(path) else {
        return Some(Type::Named {
            path: Some(path.to_owned()),
            name: name.to_owned(),
        });
    };
    ORM_TYPES
        .iter()
        .any(|(type_name, of)| *type_name == name && *of == orm)
        .then_some(Type::Orm(orm))
}

/// A composite literal's type from its steps: `T` or `pkg.T`.
pub(super) fn literal_type(steps: &[Step], imports: &BTreeMap<String, String>) -> Option<Type> {
    match steps {
        [name] => Some(Type::Named {
            path: None,
            name: name.name.clone(),
        }),
        [package, name] => qualified_type(imports.get(&package.name)?, &name.name),
        _ => None,
    }
}

/// A struct field's type as written (`*gorm.DB`, `Store`, `*models.Store`): its type's name and the type.
pub(super) fn field_type(written: &str, imports: &BTreeMap<String, String>) -> Option<(String, Type)> {
    let written = written.trim_start_matches('*');
    if !written
        .chars()
        .all(|character| character.is_alphanumeric() || character == '_' || character == '.')
    {
        return None;
    }
    match written.split_once('.') {
        Some((alias, name)) => Some((name.to_owned(), qualified_type(imports.get(alias)?, name)?)),
        None => Some((
            written.to_owned(),
            Type::Named {
                path: None,
                name: written.to_owned(),
            },
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lex::tokens;

    fn at(tokens: &[Token], name: &str) -> usize {
        tokens.iter().position(|token| token.is_ident(name)).unwrap()
    }

    fn named(name: &str) -> Type {
        Type::Named {
            path: None,
            name: name.to_owned(),
        }
    }

    #[test]
    fn named_and_unnamed_results() {
        let imports = BTreeMap::from([("gorm".to_owned(), "gorm.io/gorm".to_owned())]);
        let first = |source: &str| {
            let source = tokens(source);
            result(&source, closing(&source, at(&source, "open") + 1), &imports)
        };
        assert_eq!(first("func open() *gorm.DB {}"), Some(Type::Orm(Orm::Gorm)));
        assert_eq!(first("func open() (*gorm.DB, error) {}"), Some(Type::Orm(Orm::Gorm)));
        assert_eq!(first("func open() (db *gorm.DB, err error) {}"), Some(Type::Orm(Orm::Gorm)));
        assert_eq!(first("func open() (a, b *gorm.DB) {}"), Some(Type::Orm(Orm::Gorm)));
        assert_eq!(first("func open() (int, *gorm.DB) {}"), Some(named("int")));
        assert_eq!(first("func open() {}"), None);
    }
}
