//! The conditional compilation directives of a file (`#if`, `#elif`, `#else`, `#define`, `#undef`), with three values:
//! which lines a branch the file's own symbols rule out skips.

mod expressions;

use expressions::{Parser, directive_tokens};
use std::collections::BTreeSet;

/// A directive's condition, as the file's own `#define` and `#undef` and the literals `true` and `false` decide it:
/// what an undecided one depends on doesn't decide which lines are read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Condition {
    True,
    False,
    Unknown,
}

impl Condition {
    fn not(self) -> Self {
        match self {
            Self::True => Self::False,
            Self::False => Self::True,
            Self::Unknown => Self::Unknown,
        }
    }

    fn and(conditions: impl IntoIterator<Item = Self>) -> Self {
        let mut unknown = false;
        for condition in conditions {
            match condition {
                Self::False => return Self::False,
                Self::Unknown => unknown = true,
                Self::True => {}
            }
        }
        if unknown { Self::Unknown } else { Self::True }
    }

    fn or(conditions: impl IntoIterator<Item = Self>) -> Self {
        Self::and(conditions.into_iter().map(Self::not)).not()
    }

    fn equals(left: Self, right: Self, equal: bool) -> Self {
        if left == Self::Unknown || right == Self::Unknown {
            Self::Unknown
        } else if (left == right) == equal {
            Self::True
        } else {
            Self::False
        }
    }
}

/// One `#if … #endif`: whether what encloses it is read at all, and its branches so far, each with its own condition.
struct Group {
    enclosing: bool,
    branches: Vec<Condition>,
}

impl Group {
    /// The current branch's condition: its own, and that no earlier branch's was taken.
    fn current(&self) -> Condition {
        let Some((own, earlier)) = self.branches.split_last() else {
            return Condition::True;
        };
        if !self.enclosing {
            return Condition::False;
        }
        Condition::and(earlier.iter().map(|earlier| earlier.not()).chain([*own]))
    }
}

/// The directives of a file, read line by line: which lines are skipped.
#[derive(Default)]
pub(super) struct Preprocessor {
    defined: BTreeSet<String>,
    undefined: BTreeSet<String>,
    groups: Vec<Group>,
}

impl Preprocessor {
    /// Whether the lines after the last directive are read.
    pub(super) fn live(&self) -> bool {
        self.groups.last().is_none_or(|group| group.current() != Condition::False)
    }

    /// Whether the lines after the last directive are in a branch the symbols don't decide.
    fn undecided(&self) -> bool {
        self.groups.iter().any(|group| group.current() == Condition::Unknown)
    }

    /// Reads a directive line (`#if X`); other directives (`#region`, `#pragma`, `#:project`) change nothing.
    pub(super) fn directive(&mut self, line: &str) {
        let line = line.trim_start().trim_start_matches('#').trim_start();
        let word_end = line.find(|character: char| !character.is_ascii_alphabetic()).unwrap_or(line.len());
        let (word, rest) = line.split_at(word_end);
        let live = self.live();
        match word {
            "if" => {
                let own = self.evaluate(rest);
                self.groups.push(Group {
                    enclosing: live,
                    branches: vec![own],
                });
            }
            "elif" | "else" => {
                let own = if word == "elif" { self.evaluate(rest) } else { Condition::True };
                if let Some(group) = self.groups.last_mut() {
                    group.branches.push(own);
                }
            }
            "endif" => {
                self.groups.pop();
            }
            "define" | "undef" if live => {
                let Some(symbol) = rest.split_whitespace().next().map(str::to_owned) else {
                    return;
                };
                if self.undecided() {
                    // Set in a branch that may not be read: either.
                    self.defined.remove(&symbol);
                    self.undefined.remove(&symbol);
                } else if word == "define" {
                    self.undefined.remove(&symbol);
                    self.defined.insert(symbol);
                } else {
                    self.defined.remove(&symbol);
                    self.undefined.insert(symbol);
                }
            }
            _ => {}
        }
    }

    fn symbol(&self, name: &str) -> Condition {
        match name {
            "true" => Condition::True,
            "false" => Condition::False,
            _ if self.defined.contains(name) => Condition::True,
            _ if self.undefined.contains(name) => Condition::False,
            _ => Condition::Unknown,
        }
    }

    /// A directive's expression (`(UsePostgreSQL && !UseApiOnly)`); unknown when it can't be read.
    fn evaluate(&self, expression: &str) -> Condition {
        let tokens = directive_tokens(expression);
        let mut parser = Parser {
            tokens: &tokens,
            at: 0,
            preprocessor: self,
        };
        match parser.or() {
            Some(condition) if parser.at == tokens.len() => condition,
            _ => Condition::Unknown,
        }
    }
}
