//! Reads Elixir source (a Phoenix router) without running Elixir, Mix or the compiler, for `phoenix-routes` until it
//! moves to Elixir too; and runs the Elixir built-ins' programs ([`program`]), interim, until the Elixir extractors
//! publish to hex.pm.
//!
//! [`parse`] turns source into expressions: calls with their arguments and
//! `do`/`end` blocks, keyword lists, literals, aliases, module attributes and
//! operators. It doesn't expand macros or evaluate anything; each expression
//! keeps its line and source text, so a reader can quote what it didn't
//! interpret rather than guess.

mod ast;
mod lex;
mod parse;
pub mod paths;
pub mod program;

pub use ast::{Arg, Block, Call, Expr, Kind, keyword};
pub use parse::parse;

/// Where Elixir source doesn't parse, and why: what [`parse`] fails with, read as `path:line: message`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyntaxError {
    /// The path [`parse`] was given.
    pub path: String,
    pub line: usize,
    pub message: String,
}

impl SyntaxError {
    pub(crate) fn at(path: &str, line: usize, message: impl Into<String>) -> anyhow::Error {
        SyntaxError {
            path: path.to_owned(),
            line,
            message: message.into(),
        }
        .into()
    }
}

impl std::fmt::Display for SyntaxError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}:{}: {}", self.path, self.line, self.message)
    }
}

impl std::error::Error for SyntaxError {}
