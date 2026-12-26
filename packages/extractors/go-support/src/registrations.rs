//! Whether a Go file may register models, a cheap check for `projections explore`, which proposes `go-orm-schema` only
//! where some file may, without running Go. The calls that register models are xorm's `RegisterModel`, `Sync` and
//! `Sync2`, and GORM's `AutoMigrate`, naming a model as `new(T)`, `&T{}` or `T{}`; a `RegisterModel` call naming none
//! (a slice or a variable) still keeps the application's list. A `Sync`, `Sync2` or `AutoMigrate` counts only in a file
//! that imports xorm or GORM, and a `RegisterModel` in any (it's usually an application's own wrapper of xorm's). A
//! function's declared name and an interface's or type's methods aren't calls. The check may propose where the
//! extraction finds nothing (a call on something other than the ORM, in a file that imports it): the Go SDK's `goorm`
//! package decides which calls are made on the ORM when it extracts.

use crate::lex::{Kind, Token, tokens};

/// The calls that register models.
const REGISTRATIONS: [&str; 4] = ["RegisterModel", "Sync", "Sync2", "AutoMigrate"];

/// The import paths of xorm's and GORM's packages.
const ORM_PACKAGES: [&str; 4] = ["xorm.io/xorm", "github.com/go-xorm/xorm", "gorm.io/gorm", "github.com/jinzhu/gorm"];

/// The registration call that keeps the application's list of xorm models, which registers whether or not it names
/// one.
const REGISTRY: &str = "RegisterModel";

/// Whether Go `source` may register a model with xorm or GORM.
pub fn registers_models(source: &str) -> bool {
    let tokens: Vec<Token> = tokens(source);
    let mut orm = false;
    let mut synced = false;
    let mut at = 0;
    while at < tokens.len() {
        match tokens[at].ident() {
            Some("import") => at = imports(&tokens, at + 1, &mut orm),
            Some("type") => at = types(&tokens, at + 1),
            // An interface type's methods are declared, not called.
            Some("interface") if tokens.get(at + 1).is_some_and(|next| next.is('{')) => at = closing(&tokens, at + 1),
            Some("func") => at = declared_name(&tokens, at + 1),
            Some(name) if is_call(&tokens, at) && REGISTRATIONS.contains(&name) => {
                if name == REGISTRY {
                    return true;
                }
                synced = synced || registers(&tokens, at + 2);
                at += 1;
            }
            _ => at += 1,
        }
    }
    orm && synced
}

/// The index after a function declaration's name, from the token after `func` at `at` (past a method's receiver), so
/// the name declared (a `RegisterModel` wrapper's own) isn't read as a call; `at` itself for a function literal.
fn declared_name(tokens: &[Token], at: usize) -> usize {
    let name = if tokens.get(at).is_some_and(|token| token.is('(')) {
        closing(tokens, at)
    } else {
        at
    };
    match tokens.get(name) {
        Some(token) if token.ident().is_some() && is_call(tokens, name) => name + 1,
        _ => at,
    }
}

/// Whether the identifier at `at` is called: an opening parenthesis follows it.
fn is_call(tokens: &[Token], at: usize) -> bool {
    tokens.get(at + 1).is_some_and(|token| token.is('('))
}

/// The index after the token closing the group that opens at `at` (`(`, `[` or `{`).
fn closing(tokens: &[Token], at: usize) -> usize {
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate().skip(at) {
        match token.kind {
            Kind::Punct('(' | '[' | '{') => depth += 1,
            Kind::Punct(')' | ']' | '}') => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return index + 1;
                }
            }
            _ => {}
        }
    }
    tokens.len()
}

/// The index after an import declaration starting at `at`, single or grouped, setting `orm` when it imports xorm or
/// GORM.
fn imports(tokens: &[Token], at: usize, orm: &mut bool) -> usize {
    let mut spec = |at: usize| -> usize {
        let at = match tokens.get(at).map(|token| &token.kind) {
            Some(Kind::Ident(_) | Kind::Punct('.' | '_')) => at + 1,
            _ => at,
        };
        if let Some(Kind::Str(path)) = tokens.get(at).map(|token| &token.kind) {
            *orm = *orm || ORM_PACKAGES.contains(&path.as_str());
        }
        at + 1
    };
    if tokens.get(at).is_some_and(|token| token.is('(')) {
        let end = closing(tokens, at);
        let mut index = at + 1;
        while index < end.saturating_sub(1) {
            if tokens[index].kind == Kind::Newline || tokens[index].is(';') {
                index += 1;
            } else {
                index = spec(index);
            }
        }
        end
    } else {
        spec(at)
    }
}

/// The index after a type declaration starting at `at`, single or grouped.
fn types(tokens: &[Token], at: usize) -> usize {
    if tokens.get(at).is_some_and(|token| token.is('(')) {
        let end = closing(tokens, at);
        let mut index = at + 1;
        while index < end.saturating_sub(1) {
            if tokens[index].ident().is_some() {
                index = spec_type(tokens, index);
            } else {
                index += 1;
            }
        }
        return end;
    }
    spec_type(tokens, at)
}

/// The index after one type spec at `at`: a struct's body, or any other type to the end of its line, past any braces
/// it opens.
fn spec_type(tokens: &[Token], at: usize) -> usize {
    if tokens.get(at).and_then(Token::ident).is_none() {
        return at + 1;
    }
    if tokens.get(at + 1).is_some_and(|token| token.is_ident("struct")) && tokens.get(at + 2).is_some_and(|token| token.is('{')) {
        return closing(tokens, at + 2);
    }
    let mut index = at + 1;
    while index < tokens.len() && tokens[index].kind != Kind::Newline {
        index = if matches!(tokens[index].kind, Kind::Punct('(' | '[' | '{')) {
            closing(tokens, index)
        } else {
            index + 1
        };
    }
    index
}

/// Whether a registration call's arguments (from `at`, after its `(`) name a model: `new(T)`, `&T{…}` or `T{…}`, each
/// optionally `pkg.T`.
fn registers(tokens: &[Token], at: usize) -> bool {
    let end = closing(tokens, at - 1).saturating_sub(1);
    (at..end).any(|index| {
        let token = &tokens[index];
        let (named, literal) = if token.is_ident("new") && tokens.get(index + 1).is_some_and(|next| next.is('(')) {
            (qualified(tokens, index + 2), false)
        } else if token.is('&') {
            (qualified(tokens, index + 1), true)
        } else if token.ident().is_some() && starts_argument(tokens, index, at) {
            (qualified(tokens, index), true)
        } else {
            (None, false)
        };
        named.is_some_and(|after| !literal || tokens.get(after).is_some_and(|next| next.is('{')))
    })
}

/// Whether the token at `index` starts one of a call's arguments (the first at `first`): right after `(` or `,`.
fn starts_argument(tokens: &[Token], index: usize, first: usize) -> bool {
    let previous = tokens[first..index].iter().rev().find(|token| token.kind != Kind::Newline);
    previous.is_none_or(|token| token.is(','))
}

/// The index after a type name at `at`, `T` or `pkg.T`, when there is one.
fn qualified(tokens: &[Token], at: usize) -> Option<usize> {
    tokens.get(at)?.ident()?;
    if tokens.get(at + 1).is_some_and(|token| token.is('.')) {
        tokens.get(at + 2)?.ident()?;
        return Some(at + 3);
    }
    Some(at + 1)
}

#[cfg(test)]
mod tests {
    use super::registers_models;

    #[test]
    fn declarations_of_register_model_are_not_calls() {
        assert!(!registers_models(
            "package main\n\nvar registry interface {\n\tRegisterModel(beans ...any)\n}\n\nfunc RegisterModel(beans ...any) {}\n\nfunc (r *Registry) RegisterModel(beans ...any) {}\n"
        ));
        assert!(!registers_models(
            "package main\n\ntype Registry interface { RegisterModel(beans ...any) }\n"
        ));
        // A call naming no model still keeps the list; a Sync naming none doesn't register.
        assert!(registers_models("package main\n\nfunc init() { RegisterModel(models...) }\n"));
        assert!(!registers_models("package main\n\nfunc flush(f *os.File) { f.Sync() }\n"));
    }

    #[test]
    fn bare_literals_register_and_nested_ones_do_not() {
        assert!(registers_models(
            "package main\nimport \"gorm.io/gorm\"\nfunc migrate() {\n\tdb.AutoMigrate(User{})\n}\n"
        ));
        assert!(registers_models(
            "package main\nimport (\n\tx \"xorm.io/xorm\"\n)\nfunc migrate() {\n\te.Sync2(new(models.User))\n}\n"
        ));
        assert!(!registers_models(
            "package main\nimport \"gorm.io/gorm\"\nfunc migrate() {\n\tdb.AutoMigrate(users...)\n}\n"
        ));
        assert!(!registers_models(
            "package main\nimport \"gorm.io/gorm\"\nfunc migrate() {\n\tdb.AutoMigrate(f(User{}))\n}\n"
        ));
    }

    #[test]
    fn a_sync_counts_only_where_the_file_imports_an_orm() {
        // A package function of the application's own named Sync, called with composite literals.
        let agent = "package agent\n\nimport (\n\t\"example.com/app/lib\"\n\tlocalproxycfg \"example.com/app/proxycfg/local\"\n)\n\nfunc (a *Agent) Start() {\n\tgo localproxycfg.Sync(&lib.StopChannelContext{StopCh: a.shutdownCh})\n}\n";
        assert!(!registers_models(agent));
        // A RegisterModel wrapper's caller needn't import xorm itself.
        assert!(registers_models(
            "package user\n\nimport \"example.com/forge/models/db\"\n\nfunc init() { db.RegisterModel(new(User)) }\n"
        ));
    }
}
