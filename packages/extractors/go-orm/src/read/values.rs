//! The names a file binds and the types it declares them with: variables, parameters and method receivers by the
//! function (or the package) they are in, names assigned from an expression, struct fields and embedded types, and
//! what functions and methods return. And whether GORM's naming strategy keeps table names singular.

use super::receivers::{Assigned, Step, assignment, previous};
use super::types::{KEYWORDS, Type, field_type, literal_type, result, starts_type, type_at};
use super::{File, GORM_SCHEMA, NAMING_STRATEGY, REGISTRY, SINGULAR_TABLE, closing, is_call};
use crate::lex::{Kind, Token};
use std::collections::BTreeMap;

/// Where a name is bound: the package (`None`), or one of the file's blocks, by its index in [`File::blocks`]: a
/// function's (with its receiver, parameters and results) or a block within one.
pub type Scope = Option<usize>;

/// What a name is bound to.
#[derive(Clone, Debug, PartialEq)]
pub enum Bound {
    /// A declared type: `x *xorm.Engine`, `s *Store`, `x := &Store{…}`.
    Typed(Type),
    /// The value of an expression: `db, err := gorm.Open(…)`, `sess := x.NewSession()`.
    Assigned(Vec<Step>),
    /// A declaration whose type or value the reader can't follow (`c := new(Cache)`, `xs []int`): the name still hides
    /// the same name outside its block.
    Opaque,
}

/// A name bound in a scope.
#[derive(Clone, Debug, PartialEq)]
pub struct Binding {
    pub scope: Scope,
    pub name: String,
    pub bound: Bound,
    /// The index, in the file's tokens, of the name declared: a name declared in a block is seen from there on.
    pub position: usize,
}

/// Reads what the name at `at`, in `scope` (in a `var (…)` group when `grouped`), binds into `file`: names declared
/// with a type or by assignment, or GORM's naming strategy with `SingularTable: true`.
pub(super) fn names(tokens: &[Token], at: usize, scope: Scope, grouped: bool, file: &mut File) {
    let imports = &file.imports;
    if tokens[at]
        .ident()
        .and_then(|name| imports.get(name))
        .is_some_and(|path| path == GORM_SCHEMA)
        && singular_naming(tokens, at)
    {
        file.singular_tables = true;
    }
    if let Some((names, declared)) = declared_type(tokens, at, imports) {
        let bound = declared.map_or(Bound::Opaque, Bound::Typed);
        let bindings = names.into_iter().map(|name| Binding {
            scope,
            name,
            bound: bound.clone(),
            position: at,
        });
        file.bindings.extend(bindings);
    }
    let Some((names, values)) = assignment(tokens, at, grouped) else {
        return;
    };
    let several = names.len() > 1;
    let bounds = values.into_iter().map(|value| match value {
        Some(Assigned::Expression(steps)) => Bound::Assigned(steps),
        Some(Assigned::Literal(steps)) => literal_type(&steps, &file.imports).map_or(Bound::Opaque, Bound::Typed),
        None => Bound::Opaque,
    });
    let mut bindings = Vec::new();
    for (name, bound) in names.into_iter().zip(bounds.chain(std::iter::repeat(Bound::Opaque))) {
        // A name of several already declared in the same block (`ready, db := refresh(db)`) is reused, not declared
        // again: it keeps its type.
        let reused = several && file.bindings.iter().any(|binding| binding.scope == scope && binding.name == name);
        if !reused {
            bindings.push(Binding {
                scope,
                name,
                bound,
                position: at,
            });
        }
    }
    file.bindings.extend(bindings);
}

/// Reads the function declared from the token after `func` at `at`, whose own scope is `scope`, into `file`: its
/// receiver's name, what it returns (a function's by its name, a method's by its receiver's type and name), and whether
/// it's a `RegisterModel` function.
pub(super) fn declared_function(tokens: &[Token], at: usize, scope: Scope, file: &mut File) {
    let method = tokens.get(at).is_some_and(|token| token.is('('));
    let name_at = if method { closing(tokens, at) } else { at };
    let Some(name) = tokens.get(name_at).and_then(Token::ident).filter(|_| is_call(tokens, name_at)) else {
        return;
    };
    let receiver = if method { receiver(&tokens[at + 1..name_at - 1]) } else { None };
    if let Some((Some(name), receiver_type)) = &receiver {
        let bound = Bound::Typed(Type::Named {
            path: None,
            name: receiver_type.clone(),
        });
        file.bindings.push(Binding {
            scope,
            name: name.clone(),
            bound,
            position: at,
        });
    }
    file.declares_registry |= !method && name == REGISTRY;
    let Some(result) = result(tokens, closing(tokens, name_at + 1), &file.imports) else {
        return;
    };
    match receiver {
        Some((_, receiver_type)) => file.methods.insert((receiver_type, name.to_owned()), result),
        None => file.functions.insert(name.to_owned(), result),
    };
}

/// A method receiver's tokens (`s *Store`, `*Store`, `s Store[T]`): its name, if it has one, and its type's name.
fn receiver(tokens: &[Token]) -> Option<(Option<String>, String)> {
    let mut idents = tokens.iter().take_while(|token| !token.is('[')).filter_map(Token::ident);
    let first = idents.next()?.to_owned();
    match idents.next() {
        Some(type_name) => Some((Some(first), type_name.to_owned())),
        None => Some((None, first)),
    }
}

/// Reads the types of `file`'s struct fields into its `fields`, an embedded field by its type's name, and the ORM types
/// a struct embeds into its `embeds`: those of the package's structs, not of the `local` ones (by their index) a
/// function declares, which may share a package type's name.
pub(super) fn struct_fields(file: &mut File, local: &BTreeMap<usize, (usize, usize)>) {
    for (_, declared) in file.structs.iter().enumerate().filter(|(index, _)| !local.contains_key(index)) {
        for field in &declared.fields {
            let Some((type_name, written)) = field_type(&field.r#type, &file.imports) else {
                continue;
            };
            if field.names.is_empty() {
                if let Type::Orm(orm) = written {
                    file.embeds.insert(declared.name.clone(), orm);
                }
                file.fields.insert((declared.name.clone(), type_name), written);
                continue;
            }
            for name in &field.names {
                file.fields.insert((declared.name.clone(), name.clone()), written.clone());
            }
        }
    }
}

/// Makes each name bound in `file` with a struct type a function declares (the `local` ones, by their index, with the
/// block each is in and where it's declared) opaque in that block from there on: the package's fields are another
/// type's, which it may share a name with.
pub(super) fn hide_local_types(file: &mut File, local: &BTreeMap<usize, (usize, usize)>) {
    let local: Vec<(&str, usize, usize)> = local
        .iter()
        .map(|(index, (block, position))| (file.structs[*index].name.as_str(), *block, *position))
        .collect();
    for binding in &mut file.bindings {
        let Bound::Typed(Type::Named { path: None, name }) = &binding.bound else {
            continue;
        };
        let hidden = local
            .iter()
            .any(|(local, block, position)| local == name && binding.position > *position && within(&file.blocks, binding.scope, *block));
        if hidden {
            binding.bound = Bound::Opaque;
        }
    }
}

/// Whether `scope` is the block `block` or one within it.
fn within(blocks: &[Option<usize>], scope: Scope, block: usize) -> bool {
    let mut current = scope;
    while let Some(index) = current {
        if index == block {
            return true;
        }
        current = blocks.get(index).copied().flatten();
    }
    false
}

/// Whether GORM's schema package, named at `at`, starts a `NamingStrategy` literal that sets `SingularTable: true`.
fn singular_naming(tokens: &[Token], at: usize) -> bool {
    let literal = tokens.get(at + 1).is_some_and(|token| token.is('.'))
        && tokens.get(at + 2).is_some_and(|token| token.is_ident(NAMING_STRATEGY))
        && tokens.get(at + 3).is_some_and(|token| token.is('{'));
    if !literal {
        return false;
    }
    // The literal's own fields: a nested literal or call's (`prefix(Options{SingularTable: true})`) are another's.
    let end = closing(tokens, at + 3);
    let mut index = at + 4;
    while index < end {
        if tokens[index].is_ident(SINGULAR_TABLE) && is_true_field(tokens, index) {
            return true;
        }
        index = match tokens[index].kind {
            Kind::Punct('(' | '[' | '{') => closing(tokens, index),
            _ => index + 1,
        };
    }
    false
}

/// Whether the field at `at` is set to `true` in a composite literal.
fn is_true_field(tokens: &[Token], at: usize) -> bool {
    tokens.get(at + 1).is_some_and(|token| token.is(':')) && tokens.get(at + 2).is_some_and(|token| token.is_ident("true"))
}

/// The tokens that may come before the first name of a list declared with one type (`a, b *xorm.Engine`).
fn starts_list(token: &Token) -> bool {
    token.kind == Kind::Newline || token.is('(') || token.is(',') || token.is('{') || token.is(';') || token.is_ident("var")
}

/// The names the name at `at` starts or ends declaring with a type, and the type when the reader can follow it:
/// `x *xorm.Engine`, `a, b *Store`, `xs []int`.
fn declared_type(tokens: &[Token], at: usize, imports: &BTreeMap<String, String>) -> Option<(Vec<String>, Option<Type>)> {
    let name = tokens.get(at)?.ident()?;
    if KEYWORDS.contains(&name) || previous(tokens, at).is_some_and(|before| tokens[before].is('.')) || !starts_type(tokens, at + 1) {
        return None;
    }
    let declared = type_at(tokens, at + 1, imports);
    let mut names = vec![name.to_owned()];
    let mut index = at;
    // A line may break after a comma (`a,\n b *gorm.DB`).
    while let Some(comma) = previous(tokens, index).filter(|comma| tokens[*comma].is(',')) {
        if comma < 2 || !starts_list(&tokens[comma - 2]) {
            break;
        }
        let Some(earlier) = tokens[comma - 1].ident() else { break };
        names.push(earlier.to_owned());
        index = comma - 1;
    }
    Some((names, declared))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lex::tokens;
    use crate::read::Orm;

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
    fn names_are_declared_with_types() {
        let imports = BTreeMap::from([("xorm".to_owned(), "xorm.io/xorm".to_owned())]);
        let source = tokens("func f(n int, a, b *xorm.Engine, w *Worker, s xorm.Statement, xs []int) {\n\treturn n\n}\n");
        let declared = |name: &str, imports: &BTreeMap<String, String>| declared_type(&source, at(&source, name), imports);
        assert_eq!(
            declared("b", &imports),
            Some((vec!["b".to_owned(), "a".to_owned()], Some(Type::Orm(Orm::Xorm))))
        );
        assert_eq!(declared("n", &imports), Some((vec!["n".to_owned()], Some(named("int")))));
        assert_eq!(declared("w", &imports), Some((vec!["w".to_owned()], Some(named("Worker")))));
        // Another type of the ORM's package, or a slice, declares a name the reader can't follow; a keyword, nothing.
        assert_eq!(declared("s", &imports), Some((vec!["s".to_owned()], None)));
        assert_eq!(declared("xs", &imports), Some((vec!["xs".to_owned()], None)));
        assert_eq!(declared("return", &imports), None);
        let other = BTreeMap::from([("xorm".to_owned(), "example.com/not/xorm".to_owned())]);
        let engine = Type::Named {
            path: Some("example.com/not/xorm".to_owned()),
            name: "Engine".to_owned(),
        };
        assert_eq!(declared("b", &other).map(|(_, declared)| declared), Some(Some(engine)));
    }
}
