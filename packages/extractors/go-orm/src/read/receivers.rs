//! The expressions calls are made on, and the expressions names are assigned from: what
//! [`prove`](crate::proof::prove) follows to decide whether a call is made on the ORM.

use super::closing;
use crate::lex::{Kind, Token};

/// One step of an expression: a name (a variable, package, field, function or method), and whether it is called
/// (`NewSession()`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub name: String,
    pub called: bool,
}

/// The index of the token before `at` that isn't a line break, as a selector or call may span lines.
pub(super) fn previous(tokens: &[Token], at: usize) -> Option<usize> {
    (0..at).rev().find(|index| tokens[*index].kind != Kind::Newline)
}

/// The index of the first token from `at` that isn't a line break.
fn next(tokens: &[Token], at: usize) -> usize {
    (at..tokens.len())
        .find(|index| tokens[*index].kind != Kind::Newline)
        .unwrap_or(tokens.len())
}

/// The index of the token opening the group that the token at `at` (`)`, `]` or `}`) closes.
fn opening(tokens: &[Token], at: usize) -> Option<usize> {
    let mut depth = 0usize;
    for index in (0..=at).rev() {
        match tokens[index].kind {
            Kind::Punct(')' | ']' | '}') => depth += 1,
            Kind::Punct('(' | '[' | '{') => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(index);
                }
            }
            _ => {}
        }
    }
    None
}

/// The expression the call named at `at` is made on, read back from its name: none for a plain function call
/// (`RegisterModel(…)`), `None` when a step isn't a name or a call of one (an index or a type assertion).
pub(super) fn receiver(tokens: &[Token], at: usize) -> Option<Vec<Step>> {
    let mut steps = Vec::new();
    let mut index = at;
    while let Some(dot) = previous(tokens, index).filter(|dot| tokens[*dot].is('.')) {
        let before = previous(tokens, dot)?;
        let called = tokens[before].is(')');
        let name = if called {
            previous(tokens, opening(tokens, before)?)?
        } else {
            before
        };
        steps.push(Step {
            name: tokens[name].ident()?.to_owned(),
            called,
        });
        index = name;
    }
    steps.reverse();
    Some(steps)
}

/// The expression from `at`, a name followed by selectors and calls (`gorm.Open(…)`, `x.NewSession()`), step by step,
/// and the index after it; `None` when it starts otherwise.
fn chain(tokens: &[Token], at: usize) -> Option<(Vec<Step>, usize)> {
    let mut steps = Vec::new();
    let mut index = at;
    loop {
        let name = tokens.get(index)?.ident()?.to_owned();
        let called = tokens.get(index + 1).is_some_and(|token| token.is('('));
        let after = if called { closing(tokens, index + 1) } else { index + 1 };
        steps.push(Step { name, called });
        if !tokens.get(after).is_some_and(|token| token.is('.')) {
            return Some((steps, after));
        }
        index = next(tokens, after + 1);
    }
}

/// What a name is assigned: an expression's steps, or a composite literal's type (`&Store{…}`, `models.Store{}`).
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Assigned {
    Expression(Vec<Step>),
    Literal(Vec<Step>),
}

/// A declaration of the names from `at` by assignment, `x := …`, `x, err := …`, `a, b := x, y`, `var x = …`, or `x = …`
/// beginning a line of a `var (…)` group (when `grouped`): the names, and what each is assigned, by position (an
/// expression's steps or a composite literal's type, `&Store{…}`; `None` when it's neither). One expression for several
/// names (`x, err := f()`) is the first's. Not an assignment to a name declared before (`x = …`), a field
/// (`s.db = …`), nor a later name of a list.
pub(super) fn assignment(tokens: &[Token], at: usize, grouped: bool) -> Option<(Vec<String>, Vec<Option<Assigned>>)> {
    let before = previous(tokens, at);
    if before.is_some_and(|before| tokens[before].is('.') || tokens[before].is(',')) {
        return None;
    }
    let mut names = vec![tokens.get(at)?.ident()?.to_owned()];
    let mut index = at + 1;
    while tokens.get(index).is_some_and(|token| token.is(',')) {
        let name = next(tokens, index + 1);
        names.push(tokens.get(name)?.ident()?.to_owned());
        index = name + 1;
    }
    let short = tokens.get(index).is_some_and(|token| token.is(':'));
    let starts_spec = |before: usize| {
        tokens[before].is_ident("var")
            || (grouped && (tokens[before].is('(') || tokens[at - 1].kind == Kind::Newline || tokens[before].is(';')))
    };
    let declared = short || before.is_some_and(starts_spec);
    let index = if short { index + 1 } else { index };
    let assigns = tokens.get(index).is_some_and(|token| token.is('=')) && !tokens.get(index + 1).is_some_and(|token| token.is('='));
    if !declared || !assigns {
        return None;
    }
    let mut values = Vec::new();
    let mut start = index + 1;
    loop {
        let at = next(tokens, start);
        let (value, end) = assigned(tokens, at);
        values.push(value);
        // Each expression ends at a comma before the next, or at its statement's end, which ends the list.
        let comma = match end {
            Some(end) => Some(end).filter(|end| tokens.get(*end).is_some_and(|token| token.is(','))),
            None => next_comma(tokens, at),
        };
        match comma {
            Some(comma) if values.len() < names.len() => start = comma + 1,
            _ => break,
        }
    }
    Some((names, values))
}

/// What the expression from `at` assigns, and the index after it, when the reader can follow the whole expression.
fn assigned(tokens: &[Token], at: usize) -> (Option<Assigned>, Option<usize>) {
    let start = if tokens.get(at).is_some_and(|token| token.is('&')) {
        at + 1
    } else {
        at
    };
    let Some((steps, after)) = chain(tokens, start) else {
        return (None, None);
    };
    let literal = tokens.get(after).is_some_and(|token| token.is('{')) && steps.len() <= 2 && steps.iter().all(|step| !step.called);
    let (value, end) = if literal {
        (Assigned::Literal(steps), closing(tokens, after))
    } else {
        (Assigned::Expression(steps), after)
    };
    if ends_expression(tokens, end) {
        (Some(value), Some(end))
    } else {
        (None, None)
    }
}

/// Whether an expression may end before the token at `at`: at a comma, or the end of its statement or of the group it's
/// in.
fn ends_expression(tokens: &[Token], at: usize) -> bool {
    tokens
        .get(at)
        .is_none_or(|token| token.kind == Kind::Newline || [',', ';', ')', '}'].iter().any(|end| token.is(*end)))
}

/// The index of the comma that ends the expression from `at`, outside its brackets; `None` when its statement ends
/// first.
fn next_comma(tokens: &[Token], at: usize) -> Option<usize> {
    let mut index = at;
    while let Some(token) = tokens.get(index) {
        index = match token.kind {
            Kind::Punct(',') => return Some(index),
            Kind::Newline | Kind::Punct(';' | ')' | '}') => return None,
            Kind::Punct('(' | '[' | '{') => closing(tokens, index),
            _ => index + 1,
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lex::tokens;

    fn steps(names: &[(&str, bool)]) -> Vec<Step> {
        names
            .iter()
            .map(|(name, called)| Step {
                name: (*name).to_owned(),
                called: *called,
            })
            .collect()
    }

    #[test]
    fn receivers_are_read_back_through_selectors_and_calls() {
        let source =
            tokens("s.db.WithContext(ctx).\n\tAutoMigrate(&User{})\nlocalproxycfg.Sync(x)\nRegisterModel(m)\nengines[0].Sync(x)\n");
        let found: Vec<Option<Vec<Step>>> = source
            .iter()
            .enumerate()
            .filter(|(index, token)| {
                ["AutoMigrate", "Sync", "RegisterModel"].contains(&token.ident().unwrap_or("")) && tokens_call(&source, *index)
            })
            .map(|(index, _)| receiver(&source, index))
            .collect();
        assert_eq!(
            found,
            [
                Some(steps(&[("s", false), ("db", false), ("WithContext", true)])),
                Some(steps(&[("localproxycfg", false)])),
                Some(vec![]),
                None,
            ]
        );
    }

    #[test]
    fn declarations_by_assignment() {
        let source = tokens(
            "sess, err := a.NewSession()\ns.x = y\nz = w\nok := n == 1\nstore := &models.Store{DB: db}\nvar v = f()\nc := new(Cache)\nfor _, item := range items {}\np, q, r := u, &Store{}, t.Get()\nm, o := k + 1, w\n",
        );
        let at = |name: &str| source.iter().position(|token| token.is_ident(name)).unwrap();
        let expression = |names: &[(&str, bool)]| vec![Some(Assigned::Expression(steps(names)))];
        assert_eq!(
            assignment(&source, at("sess"), false),
            Some((
                vec!["sess".to_owned(), "err".to_owned()],
                expression(&[("a", false), ("NewSession", true)])
            ))
        );
        assert_eq!(assignment(&source, at("err"), false), None);
        assert_eq!(assignment(&source, at("x"), false), None);
        assert_eq!(assignment(&source, at("z"), false), None);
        assert_eq!(
            assignment(&source, at("ok"), false).map(|(names, _)| names),
            Some(vec!["ok".to_owned()])
        );
        assert_eq!(
            assignment(&source, at("store"), false),
            Some((
                vec!["store".to_owned()],
                vec![Some(Assigned::Literal(steps(&[("models", false), ("Store", false)])))]
            ))
        );
        assert_eq!(
            assignment(&source, at("v"), false),
            Some((vec!["v".to_owned()], expression(&[("f", true)])))
        );
        assert_eq!(
            assignment(&source, at("c"), false),
            Some((vec!["c".to_owned()], expression(&[("new", true)])))
        );
        assert_eq!(
            assignment(&source, at("_"), false).map(|(names, _)| names),
            Some(vec!["_".to_owned(), "item".to_owned()])
        );
        // Each of several expressions is its name's; one the reader can't follow to its end is none, and the next is read.
        let (names, values) = assignment(&source, at("p"), false).unwrap();
        assert_eq!(names, ["p", "q", "r"]);
        assert_eq!(
            values,
            [
                Some(Assigned::Expression(steps(&[("u", false)]))),
                Some(Assigned::Literal(steps(&[("Store", false)]))),
                Some(Assigned::Expression(steps(&[("t", false), ("Get", true)]))),
            ]
        );
        assert_eq!(
            assignment(&source, at("m"), false).unwrap().1,
            [None, Some(Assigned::Expression(steps(&[("w", false)])))]
        );
    }

    #[test]
    fn a_var_group_s_specs_declare() {
        let source = tokens("var (\n\tdb, err = gorm.Open(d)\n)\nx = y\n");
        let at = |name: &str| source.iter().position(|token| token.is_ident(name)).unwrap();
        let open = vec![Some(Assigned::Expression(steps(&[("gorm", false), ("Open", true)])))];
        assert_eq!(
            assignment(&source, at("db"), true),
            Some((vec!["db".to_owned(), "err".to_owned()], open))
        );
        assert_eq!(assignment(&source, at("db"), false), None);
        assert_eq!(assignment(&source, at("x"), false), None);
    }

    fn tokens_call(tokens: &[Token], index: usize) -> bool {
        tokens.get(index + 1).is_some_and(|token| token.is('('))
    }
}
