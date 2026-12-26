//! Which block a file's tokens are in, as the reader visits them one by one: the package's, a function's (from its
//! `func` keyword, so its receiver, parameters and results are its body's), a control statement's implicit block (from
//! its `if`, `for`, `switch` or `select` keyword, holding its initializer's names) and its body's within it, a `case` or
//! `default` clause's, or a block within one.

use super::{Scope, closing};
use crate::lex::{Kind, Token};
use std::collections::{BTreeMap, BTreeSet};

/// The keywords whose statements are implicit blocks around their bodies, and those whose bodies hold clauses. An `if`
/// statement's holds its `else` branches too.
const STATEMENTS: [&str; 3] = ["for", "switch", "select"];
const IF: &str = "if";
const ELSE: &str = "else";
const SWITCHES: [&str; 2] = ["switch", "select"];

/// The keywords that start a clause of a `switch` or `select`.
const CLAUSES: [&str; 2] = ["case", "default"];

/// The blocks a file opens and the one the tokens visited are in.
#[derive(Default)]
pub(super) struct Scopes {
    /// Each block's enclosing block, by its index: `None` for the package.
    pub(super) parents: Vec<Option<usize>>,
    open: Vec<usize>,
    /// The blocks opened at a `func` keyword, by the index of the brace that opens their bodies, until it.
    bodies: BTreeMap<usize, usize>,
    /// The blocks of function types' parameters and results (`func(db *Cache)`), which declare nothing outside them, and
    /// the index each ends before.
    signatures: BTreeMap<usize, usize>,
    /// The braces that open the bodies of `for`, `switch` and `select` statements whose implicit blocks are open, and
    /// whether each is a `switch` or `select`; and those bodies' blocks, which end their statements.
    statement_braces: BTreeMap<usize, bool>,
    statement_bodies: BTreeSet<usize>,
    /// The blocks of `switch` and `select` bodies, and of their clauses.
    switches: BTreeSet<usize>,
    clauses: BTreeSet<usize>,
    /// The implicit blocks of `if` statements, open until their last branch ends; the braces that open their branches'
    /// bodies, and those bodies' blocks.
    ifs: BTreeSet<usize>,
    branch_braces: BTreeSet<usize>,
    branches: BTreeSet<usize>,
    pub(super) current: Scope,
}

impl Scopes {
    /// Visits the token at `at`.
    pub(super) fn visit(&mut self, tokens: &[Token], at: usize) {
        while let Some(top) = self.open.last().copied()
            && self.signatures.get(&top).is_some_and(|end| *end <= at)
        {
            self.leave();
        }
        match &tokens[at].kind {
            // A function's body: its block is open since its keyword.
            Kind::Punct('{') if self.bodies.remove(&at).is_some() => {}
            Kind::Punct('{') => {
                let block = self.block();
                if let Some(switch) = self.statement_braces.remove(&at) {
                    self.statement_bodies.insert(block);
                    if switch {
                        self.switches.insert(block);
                    }
                }
                let after_else = at > 0 && tokens[at - 1].is_ident(ELSE);
                if self.branch_braces.remove(&at) || after_else {
                    self.branches.insert(block);
                }
                self.enter(block);
            }
            Kind::Punct('}') => {
                if self.open.last().is_some_and(|block| self.clauses.contains(block)) {
                    self.leave();
                }
                let ended = self.leave();
                // A `for`, `switch` or `select` body ends its statement's implicit block.
                if ended.is_some_and(|block| self.statement_bodies.contains(&block)) {
                    self.leave();
                }
                // A branch ends its `if` statement, and an `if` that is an `else` branch the one around it, unless an
                // `else` follows. Any other block (a composite literal in the header, say) ends nothing more.
                let branch = ended.is_some_and(|block| self.branches.contains(&block));
                let continues = tokens.get(at + 1).is_some_and(|token| token.is_ident(ELSE));
                while branch && !continues && self.open.last().is_some_and(|block| self.ifs.contains(block)) {
                    self.leave();
                }
            }
            Kind::Ident(keyword) if keyword == IF => {
                if let Some(brace) = statement_body(tokens, at) {
                    let block = self.block();
                    self.ifs.insert(block);
                    self.branch_braces.insert(brace);
                    self.enter(block);
                }
            }
            // A function type, among them a function's result type (`func(db *gorm.DB) func() {`), has no body of its
            // own.
            Kind::Ident(keyword) if keyword == "func" => match body(tokens, at) {
                Some(brace) if !self.bodies.contains_key(&brace) => self.opens(brace),
                _ => self.signature(tokens, at),
            },
            Kind::Ident(keyword) if STATEMENTS.contains(&keyword.as_str()) => {
                if let Some(brace) = statement_body(tokens, at) {
                    let block = self.block();
                    self.statement_braces.insert(brace, SWITCHES.contains(&keyword.as_str()));
                    self.enter(block);
                }
            }
            Kind::Ident(keyword) if CLAUSES.contains(&keyword.as_str()) => self.clause(),
            _ => {}
        }
    }

    /// Opens a function's block now, for the body whose brace is at `brace`: a brace in the header before it
    /// (`interface{}` among its parameters) opens a block within it.
    fn opens(&mut self, brace: usize) {
        let block = self.block();
        self.bodies.insert(brace, block);
        self.enter(block);
    }

    /// Opens a block for the parameters and results of the function type whose `func` keyword is at `at`, until they
    /// end.
    fn signature(&mut self, tokens: &[Token], at: usize) {
        if let Some(end) = signature_end(tokens, at) {
            let block = self.block();
            self.signatures.insert(block, end);
            self.enter(block);
        }
    }

    /// Starts a clause of the `switch` or `select` whose body is open, ending the one before it.
    fn clause(&mut self) {
        if self.open.last().is_some_and(|block| self.clauses.contains(block)) {
            self.leave();
        }
        if self.open.last().is_some_and(|block| self.switches.contains(block)) {
            let block = self.block();
            self.clauses.insert(block);
            self.enter(block);
        }
    }

    fn enter(&mut self, block: usize) {
        self.open.push(block);
        self.current = Some(block);
    }

    /// Leaves the block open, returning it.
    fn leave(&mut self) -> Option<usize> {
        let block = self.open.pop()?;
        self.current = self.parents[block];
        Some(block)
    }

    /// A new block, within the one open.
    fn block(&mut self) -> usize {
        self.parents.push(self.open.last().copied());
        self.parents.len() - 1
    }
}

/// The index of the brace that opens the body of the control statement whose keyword is at `at`: the first outside
/// parentheses, brackets and function literals, as Go requires a composite literal in a header to be parenthesized.
fn statement_body(tokens: &[Token], at: usize) -> Option<usize> {
    let mut index = at + 1;
    loop {
        let token = tokens.get(index)?;
        index = match &token.kind {
            Kind::Punct('{') => return Some(index),
            Kind::Punct('}') => return None,
            Kind::Punct('(') => closing(tokens, index),
            Kind::Punct('[') => past_literal(tokens, closing(tokens, index)),
            Kind::Ident(keyword) if keyword == "func" => closing(tokens, body(tokens, index)?),
            _ => index + 1,
        };
    }
}

/// The index after a slice, array or map literal's element type and body (`*pkg.T{…}`) from `at`, past its brackets;
/// `at` when no literal's body follows.
fn past_literal(tokens: &[Token], at: usize) -> usize {
    let mut index = at;
    if tokens.get(index).is_some_and(|token| token.is('*')) {
        index += 1;
    }
    while tokens.get(index).is_some_and(|token| token.ident().is_some()) {
        index += 1;
        if tokens.get(index).is_some_and(|token| token.is('.')) {
            index += 1;
        }
    }
    if index > at && tokens.get(index).is_some_and(|token| token.is('{')) {
        closing(tokens, index)
    } else {
        at
    }
}

/// The index of the brace that opens the body of the function whose `func` keyword is at `at`, `None` for a function
/// type: past a receiver, a name (and type parameters), the parameters and the results.
fn body(tokens: &[Token], at: usize) -> Option<usize> {
    let mut index = at + 1;
    if tokens.get(index)?.is('(') {
        index = closing(tokens, index);
    }
    if tokens.get(index)?.ident().is_some() && tokens.get(index + 1).is_some_and(|token| token.is('(') || token.is('[')) {
        index += 1;
        if tokens[index].is('[') {
            index = closing(tokens, index);
        }
        if !tokens.get(index)?.is('(') {
            return None;
        }
        index = closing(tokens, index);
    }
    if tokens.get(index)?.is('(') {
        index = closing(tokens, index);
    }
    loop {
        let token = tokens.get(index)?;
        let literal_type = token.is_ident("struct") || token.is_ident("interface");
        index = match &token.kind {
            Kind::Punct('{') => return Some(index),
            Kind::Ident(keyword) if keyword == "func" => signature_end(tokens, index)?,
            Kind::Ident(_) if literal_type && tokens.get(index + 1).is_some_and(|next| next.is('{')) => closing(tokens, index + 1),
            // A directional channel's arrow (`<-chan T`, `chan<- T`) is part of its type.
            Kind::Ident(_) | Kind::Punct('*' | '.' | ']' | '<' | '-') => index + 1,
            Kind::Punct('[') => closing(tokens, index),
            _ => return None,
        };
    }
}

/// The index after the parameters and results of the function type whose `func` keyword is at `at`.
fn signature_end(tokens: &[Token], at: usize) -> Option<usize> {
    if !tokens.get(at + 1)?.is('(') {
        return None;
    }
    let after = closing(tokens, at + 1);
    Some(if tokens.get(after).is_some_and(|token| token.is('(')) {
        closing(tokens, after)
    } else {
        after
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lex::tokens;

    #[test]
    fn function_bodies_and_function_types() {
        let source = tokens(
            "func f(cb func(int) error) (db *gorm.DB, err error) {}\nfunc (s *Store) Get[T any]() map[string]T {}\nvar g func() error\nfunc h() interface{} {}\nfunc k(db *gorm.DB) func(c *Context) (int, error) {}\nfunc w(e *Cache) <-chan error {}\n",
        );
        let bodies: Vec<Option<usize>> = source
            .iter()
            .enumerate()
            .filter(|(_, token)| token.is_ident("func"))
            .map(|(at, _)| body(&source, at).map(|brace| source[brace].line))
            .collect();
        assert_eq!(bodies, [Some(1), None, Some(2), None, Some(4), Some(5), Some(5), Some(6)]);
    }

    #[test]
    fn statements_and_clauses_are_blocks() {
        let source = tokens(
            "func f() {\n\tfor _, db := range []*T{p, q} {\n\t}\n\tswitch x := y; x {\n\tcase 1:\n\t\ta := 1\n\tcase 2:\n\t\tb := 2\n\t}\n\tc := 3\n}\n",
        );
        let mut scopes = Scopes::default();
        let mut found = Vec::new();
        for at in 0..source.len() {
            scopes.visit(&source, at);
            if ["db", "x", "a", "b", "c"].iter().any(|name| source[at].is_ident(name)) {
                found.push((source[at].ident().unwrap().to_owned(), scopes.current));
            }
        }
        let scope = |name: &str| found.iter().find(|(found, _)| found == name).unwrap().1;
        // The function's block, the range statement's, the switch's, its body's and each clause's.
        let parent = |block: Scope| scopes.parents[block.unwrap()];
        assert_eq!(scope("c"), Some(0));
        assert_eq!(parent(scope("db")), Some(0));
        assert_eq!(parent(scope("x")), Some(0));
        assert_eq!(parent(parent(scope("a"))), scope("x"));
        assert_eq!(parent(scope("a")), parent(scope("b")));
        assert_ne!(scope("a"), scope("b"));
    }

    #[test]
    fn an_if_s_initializer_is_its_branches() {
        let source = tokens(
            "func f() {\n\tif d := (T{}); d > (U{}) {\n\t\tp := 1\n\t} else if e := 2; e > 0 {\n\t\tq := 1\n\t} else {\n\t\tr := 1\n\t}\n\tc := 3\n}\n",
        );
        let mut scopes = Scopes::default();
        let mut found = Vec::new();
        for at in 0..source.len() {
            scopes.visit(&source, at);
            if ["d", "e", "p", "q", "r", "c"].iter().any(|name| source[at].is_ident(name)) {
                found.push((source[at].ident().unwrap().to_owned(), scopes.current));
            }
        }
        let scope = |name: &str| found.iter().find(|(found, _)| found == name).unwrap().1;
        let parent = |name: &str| scopes.parents[scope(name).unwrap()];
        assert_eq!(scope("c"), Some(0));
        assert_eq!(parent("d"), Some(0));
        assert_eq!(parent("p"), scope("d"));
        assert_eq!(parent("e"), scope("d"));
        assert_eq!(parent("q"), scope("e"));
        assert_eq!(parent("r"), scope("e"));
    }
}
