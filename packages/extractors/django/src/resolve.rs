//! A migration module's expressions as they mean outside it: every name
//! through the module's imports, and each call to one of its simple helpers
//! inlined, within a budget.

use crate::constants::{HELPER_BUDGET, HELPER_DEPTH};
use crate::python::{Call, Expr, Function, Module};
use std::cell::Cell;
use std::collections::BTreeMap;

/// Every name in `expr` as the dotted path the module's imports give it, so
/// an expression means the same once it leaves its module. A call with no
/// arguments to one of the module's own functions that only returns a call
/// (`_uuid_id()`) becomes that call, at the call's line.
pub fn resolve(expr: &Expr, module: &Module) -> Expr {
    Resolver::new(module).resolve(expr)
}

/// Resolves a module's expressions, inlining its helpers within one budget:
/// at most [`HELPER_DEPTH`] helpers inside one another and
/// [`HELPER_BUDGET`] nodes visited, since a migration is untrusted input
/// (helpers that each call the previous twice double at every step). Past
/// either limit the call being inlined stays a call, as do the later ones,
/// so each reads as a custom field.
pub(crate) struct Resolver<'a> {
    module: &'a Module,
    helpers: BTreeMap<&'a str, &'a Function>,
    steps: Cell<usize>,
    exhausted: Cell<bool>,
}

impl<'a> Resolver<'a> {
    pub(crate) fn new(module: &'a Module) -> Self {
        Resolver {
            module,
            helpers: module.helpers(),
            steps: Cell::new(0),
            exhausted: Cell::new(false),
        }
    }

    pub(crate) fn resolve(&self, expr: &Expr) -> Expr {
        self.within(expr, &[])
    }

    /// `resolve`, inside the helpers named in `inlining`, which a call
    /// inlines no further.
    fn within(&self, expr: &Expr, inlining: &[&str]) -> Expr {
        self.steps.set(self.steps.get() + 1);
        let all = |items: &[Expr]| items.iter().map(|item| self.within(item, inlining)).collect();
        match expr {
            Expr::Name(_) | Expr::Attribute(..) => match self.module.dotted(expr) {
                Some(path) => Expr::Name(path),
                None => match expr {
                    Expr::Attribute(base, name) => Expr::Attribute(Box::new(self.within(base, inlining)), name.clone()),
                    _ => expr.clone(),
                },
            },
            Expr::Call(call) => match self.helper(call, inlining) {
                Some((name, returned)) => {
                    let inner: Vec<&str> = inlining.iter().copied().chain([name]).collect();
                    match self.within(returned, &inner) {
                        _ if self.exhausted.get() => self.call(call, inlining),
                        Expr::Call(inlined) => Expr::Call(Call {
                            line: call.line,
                            ..inlined
                        }),
                        value => value,
                    }
                }
                None => self.call(call, inlining),
            },
            Expr::List(items) => Expr::List(all(items)),
            Expr::Tuple(items) => Expr::Tuple(all(items)),
            Expr::Starred(item) => Expr::Starred(Box::new(self.within(item, inlining))),
            Expr::Set(items) => Expr::Set(all(items)),
            Expr::Dict(pairs) => Expr::Dict(
                pairs
                    .iter()
                    .map(|(key, value)| (self.within(key, inlining), self.within(value, inlining)))
                    .collect(),
            ),
            _ => expr.clone(),
        }
    }

    /// A call, not inlined: its function and arguments resolved.
    fn call(&self, call: &Call, inlining: &[&str]) -> Expr {
        Expr::Call(Call {
            function: Box::new(self.within(&call.function, inlining)),
            args: call.args.iter().map(|arg| self.within(arg, inlining)).collect(),
            kwargs: call
                .kwargs
                .iter()
                .map(|(key, value)| (key.clone(), self.within(value, inlining)))
                .collect(),
            line: call.line,
        })
    }

    /// The helper a call with no arguments names, and the call it returns,
    /// unless the call is inside that helper already or inlining it would
    /// pass the budget.
    fn helper(&self, call: &'a Call, inlining: &[&str]) -> Option<(&'a str, &'a Expr)> {
        let Expr::Name(name) = call.function.as_ref() else {
            return None;
        };
        if !call.args.is_empty() || !call.kwargs.is_empty() || inlining.contains(&name.as_str()) || self.exhausted.get() {
            return None;
        }
        let function = self.helpers.get(name.as_str()).filter(|function| function.line < call.line)?;
        if inlining.len() >= HELPER_DEPTH || self.steps.get() > HELPER_BUDGET {
            self.exhausted.set(true);
            return None;
        }
        Some((&function.name, function.returns.as_ref()?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::migrations::path;
    use crate::python::parse;

    fn named_call(name: &str, line: usize) -> Expr {
        Expr::Call(Call {
            function: Box::new(Expr::Name(name.into())),
            args: vec![],
            kwargs: vec![],
            line,
        })
    }

    /// The nodes in an expression.
    fn size(expr: &Expr) -> usize {
        match expr {
            Expr::Call(call) => {
                1 + size(&call.function)
                    + call.args.iter().map(size).sum::<usize>()
                    + call.kwargs.iter().map(|(_, value)| size(value)).sum::<usize>()
            }
            _ => 1,
        }
    }

    #[test]
    fn helpers_inline_through_one_another_but_never_into_themselves() {
        let source = "from django.db import models\n\ndef _id():\n    return models.UUIDField(primary_key=True)\n\ndef _key():\n    return _id()\n\ndef _loop():\n    return _loop()\n";
        let module = parse(source, "m.py", "app.migrations").unwrap();
        let call = |name: &str| named_call(name, 20);
        // A call before the helper is defined can't use it.
        assert_eq!(resolve(&named_call("_id", 1), &module), named_call("_id", 1));
        let Expr::Call(key) = resolve(&call("_key"), &module) else {
            panic!()
        };
        assert_eq!(path(&key.function), Some("django.db.models.UUIDField"));
        assert_eq!(key.line, 20);
        let Expr::Call(looped) = resolve(&call("_loop"), &module) else {
            panic!()
        };
        assert_eq!(path(&looped.function), Some("_loop"));
    }

    #[test]
    fn helpers_that_double_at_every_step_stay_calls_within_the_budget() {
        let mut source = String::from("from django.db import models\n\ndef h0():\n    return models.TextField()\n");
        for step in 1..=40 {
            source += &format!(
                "\ndef h{step}():\n    return f(h{previous}(), h{previous}())\n",
                previous = step - 1
            );
        }
        let module = parse(&source, "m.py", "app.migrations").unwrap();
        let line = source.lines().count() + 1;
        // Fully inlined, it would have 2^40 nodes; past the budget it stays the call it was.
        let resolved = resolve(&named_call("h40", line), &module);
        assert_eq!(resolved, named_call("h40", line));
        // A small helper still inlines within the same file.
        let Expr::Call(small) = resolve(&named_call("h3", line), &module) else {
            panic!()
        };
        assert_eq!(path(&small.function), Some("f"));
        assert!(size(&Expr::Call(small)) < HELPER_BUDGET);
    }

    #[test]
    fn a_chain_of_helpers_deeper_than_the_limit_stays_a_call() {
        const CHAIN: usize = 5_000;
        let mut source = String::from("from django.db import models\n\ndef h0():\n    return models.TextField()\n");
        for step in 1..=CHAIN {
            source += &format!("\ndef h{step}():\n    return h{}()\n", step - 1);
        }
        let module = parse(&source, "m.py", "app.migrations").unwrap();
        let line = source.lines().count() + 1;
        let top = format!("h{CHAIN}");
        assert_eq!(resolve(&named_call(&top, line), &module), named_call(&top, line));
        // A chain of HELPER_DEPTH helpers, the most inlined, reaches its field.
        let Expr::Call(short) = resolve(&named_call(&format!("h{}", HELPER_DEPTH - 1), line), &module) else {
            panic!()
        };
        assert_eq!(path(&short.function), Some("django.db.models.TextField"));
    }
}
