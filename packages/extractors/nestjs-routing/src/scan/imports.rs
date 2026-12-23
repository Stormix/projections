//! A file's `import` declarations, and its calls to the methods that configure a NestJS application.

use super::{Call, Import, Problem, call_arguments};
use crate::lexer::{Kind, Token};
use crate::syntax::{closing, skip_angles, written};

/// The methods whose calls [`calls`] records: `NestFactory.create`, `app.setGlobalPrefix`, `app.enableVersioning` and
/// `RouterModule.register`.
pub const CALLS: [&str; 4] = ["create", "setGlobalPrefix", "enableVersioning", "register"];

/// The names each `import … from '…'` declaration binds, and a problem for each declaration that isn't one TypeScript
/// accepts; side-effect imports, dynamic imports, `import.meta` and `import x = require()` bind none.
pub fn imports(tokens: &[Token]) -> (Vec<Import>, Vec<Problem>) {
    let (mut found, mut problems) = (Vec::new(), Vec::new());
    for (at, token) in tokens.iter().enumerate() {
        let member = at > 0 && (tokens[at - 1].is(".") || tokens[at - 1].is("?."));
        if !token.is_word("import") || member {
            continue;
        }
        match declaration(tokens, at) {
            Ok(bindings) => found.extend(bindings),
            Err(reason) => problems.push(Problem {
                line: token.line,
                message: format!("an import declaration isn't read, as {reason}"),
            }),
        }
    }
    (found, problems)
}

/// The names the `import` declaration at `at` binds.
fn declaration(tokens: &[Token], at: usize) -> Result<Vec<Import>, String> {
    let token = |index: usize| tokens.get(index);
    let mut index = at + 1;
    let first = token(index).ok_or("it ends after `import`")?;
    let not_declaration = first.kind == Kind::Str || first.is("(") || first.is(".");
    let equals = first.kind == Kind::Ident && token(index + 1).is_some_and(|next| next.is("="));
    if not_declaration || equals {
        return Ok(Vec::new());
    }
    let from = |index: usize| {
        token(index).is_some_and(|word| word.is_word("from")) && token(index + 1).is_some_and(|source| source.kind == Kind::Str)
    };
    if first.is_word("type") && !token(index + 1).is_some_and(|next| next.is(",")) && !from(index + 1) {
        index += 1;
    }
    let mut bound: Vec<(&Token, String)> = Vec::new();
    if token(index).is_some_and(|name| name.kind == Kind::Ident) && !from(index) {
        bound.push((&tokens[index], "default".to_owned()));
        index += 1;
        if token(index).is_some_and(|comma| comma.is(",")) {
            index += 1;
        } else if !from(index) {
            return Err("a default import isn't followed by `,` or `from`".to_owned());
        }
    }
    match (token(index), token(index + 1), token(index + 2)) {
        (Some(star), Some(alias), Some(local)) if star.is("*") && alias.is_word("as") && local.kind == Kind::Ident => {
            bound.push((local, "*".to_owned()));
            index += 3;
        }
        (Some(open), ..) if open.is("{") => {
            let close = closing(tokens, index).ok_or("its `{` is never closed")?;
            bound.extend(named(&tokens[index + 1..close])?);
            index = close + 1;
        }
        _ if !bound.is_empty() && from(index) => {}
        _ => return Err("its bindings aren't a name, `* as name` or `{ … }`".to_owned()),
    }
    if !from(index) {
        return Err("its bindings aren't followed by `from '…'`".to_owned());
    }
    let source = tokens[index + 1].value.clone().unwrap_or_default();
    Ok(bound
        .into_iter()
        .map(|(local, imported)| Import {
            local: local.text.clone(),
            imported,
            source: source.clone(),
        })
        .collect())
}

/// The `{ … }` of an import: each binding's local name and the name it imports.
fn named(tokens: &[Token]) -> Result<Vec<(&Token, String)>, String> {
    crate::syntax::split(tokens, false)
        .into_iter()
        .map(|part| {
            let part = match part {
                [kind, rest @ ..] if kind.is_word("type") && !rest.is_empty() => rest,
                part => part,
            };
            let name = |token: &Token| matches!(token.kind, Kind::Ident | Kind::Str);
            let imported = |token: &Token| token.value.clone().unwrap_or_else(|| token.text.clone());
            match part {
                [local] if local.kind == Kind::Ident => Ok((local, imported(local))),
                [imported_name, alias, local] if name(imported_name) && alias.is_word("as") && local.kind == Kind::Ident => {
                    Ok((local, imported(imported_name)))
                }
                part => Err(format!("`{}` isn't a binding", written(part))),
            }
        })
        .collect()
}

/// Each call of a method [`CALLS`] names, through a member (`app.setGlobalPrefix(…)`), with its receiver's names.
pub fn calls(tokens: &[Token]) -> Vec<Call> {
    let mut found = Vec::new();
    for (at, token) in tokens.iter().enumerate() {
        if token.kind != Kind::Ident || !CALLS.contains(&token.text.as_str()) || at < 2 {
            continue;
        }
        if !(tokens[at - 1].is(".") || tokens[at - 1].is("?.")) {
            continue;
        }
        let Some((arguments, end)) = call_arguments(tokens, skip_angles(tokens, at + 1)) else {
            continue;
        };
        let mut start = at;
        let mut names = vec![token.text.as_str()];
        while start >= 2 && (tokens[start - 1].is(".") || tokens[start - 1].is("?.")) && tokens[start - 2].kind == Kind::Ident {
            start -= 2;
            names.push(&tokens[start].text);
        }
        names.reverse();
        found.push(Call {
            callee: names.join("."),
            arguments,
            text: written(&tokens[start..end]),
            line: token.line,
            at,
        });
    }
    found
}
