---
description: "Shared support for the Elixir extractors: a reader for Elixir source, and the interim bridge that runs the Elixir built-ins' programs"
---

# Elixir support

`projections-extractor-elixir-support` is shared by the Elixir built-ins; it
registers no extractor itself. It holds two things:

- The reader of Elixir source [`phoenix-routes`](../phoenix-routes/README.md)
  uses, below, which reads a Phoenix router without running Elixir. It leaves
  when `phoenix-routes` moves to Elixir: its Elixir port,
  [`githubnext_projections_elixir`](../sdk-elixir/elixir/README.md), is already
  what [`ecto-schema`](../ecto-schema/README.md) reads with.
- `program`, interim
  ([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)):
  the bridge from a Rust built-in to its Elixir extractor, deleted when the
  Elixir extractors publish to hex.pm and move out of the CLI.

## Running an Elixir built-in's program

An Elixir built-in is a program of its own,
[`sdk-elixir/cmd/<id>/main.exs`](../sdk-elixir/README.md), that runs its
library's default composition as a team's own extractor runs it. Its Rust crate
describes it and runs the program with `program::run`:

```rust
const PROGRAM: Program = Program {
    id: "ecto-schema",
    libraries: &["elixir", "ecto"],
    schema: "database/v0",
    validate,
};

projections_extractor_elixir_support::program::run(cx, &PROGRAM)
```

`run` runs the program with the machine's Elixir, the request on stdin and the
revision's files listed for it. A small bootstrap first compiles the Elixir
SDK's sources and the libraries' in memory, writing nothing and logging none of
the compiler's warnings, so a newer Elixir's new warning never reaches the run's
log. The program runs in a directory of its own, never the repository's, without
the variables that load code into the VM before it (`ERL_LIBS`, `ERL_AFLAGS`,
`ERL_FLAGS`, `ERL_ZFLAGS`, `ELIXIR_ERL_OPTIONS`, `ERL_COMPILER_OPTIONS`). It
reads the revision's files from the copy with no links in it the runner makes
for an Elixir built-in, or from Git objects. Its warnings are the extractor's, a
failure it reports is the extractor's failure, in its words, and its extraction
is read again here, so its numbers are written as a Rust built-in writes them,
and checked against its schema and `validate`.

### Requirements

- Elixir 1.16 or newer on Erlang/OTP 25 or newer, `elixir` on `PATH`, outside
  the examined repository. One the repository holds or links to is passed over,
  since the repository controls what it runs. Nothing is installed.
- Nothing else. A distribution of Projections ships the SDK's sources, the
  programs and the libraries' sources (`helpers/elixir-extractors`); a source
  checkout runs them from `packages/extractors/sdk-elixir`.

## The reader

`parse` turns source into expressions with Elixir's operator precedence: calls
with and without parentheses, local and remote (`Mix.env()`), with their
positional and keyword arguments and their `do`/`end` blocks (`else`, `rescue`,
`catch` and `after` sections included), which bind to the outermost call as in
Elixir; `do:` keywords become one-statement blocks. Literals are read as data:
atoms (quoted ones too), strings (escapes decoded, interpolation kept as text),
heredocs, charlists, sigils (`~w(a b)a` and heredoc sigils), numbers, lists,
keyword lists, tuples, maps and structs, aliases (`MyApp.Accounts.User`,
`__MODULE__`) and module attributes (`@primary_key {...}`). `fn` blocks, clauses
(`pattern -> body`), captures and the rest of Elixir's operators are read so
that they don't stop the reader.

It doesn't expand macros or evaluate anything. Each expression keeps its line
and source text, so each reader can quote what it didn't interpret rather than
guess. Only source that isn't valid Elixir (an unterminated string or heredoc, a
block never closed) is an error, a `SyntaxError` naming the file and line.

## Tests

```sh
cargo test -p projections-extractor-elixir-support
```

The bridge's tests run stand-in programs with the machine's Elixir and the SDK,
read the failure one reports, say what an Elixir too old is, pass over one
inside the repository, and say when a distribution lacks a program.
