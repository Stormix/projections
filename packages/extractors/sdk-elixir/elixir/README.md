---
description: "The reader of Elixir source the Elixir built-ins share: Ecto schema modules, migrations and Phoenix routers, read without running them"
---

# Elixir source for Projections extractors

`githubnext_projections_elixir`, its modules under `Projections.Elixir`, reads
the Elixir that Ecto schema modules, migrations and Phoenix routers are written
in without running it, Mix or the compiler: the reader the Elixir built-ins
share, public so a team's own extractor reads Elixir the same way.
[`ecto-schema`](../../ecto-schema/README.md)'s library,
[`githubnext_projections_ecto`](../ecto/README.md), and
[`phoenix-routes`](../../phoenix-routes/README.md)',
[`githubnext_projections_phoenix`](../phoenix/README.md), read with it.

```elixir
{:ok, statements} = Projections.Elixir.parse(source, "lib/shop/accounts/user.ex")
```

It needs Elixir 1.16 or newer on Erlang/OTP 25 or newer, and nothing else. It
isn't on Hex yet: until it is, the CLI bundles it to run the built-ins
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
and an extractor adds it from this repository, as
[the Ecto library's README](../ecto/README.md) shows.

## The reader

`parse/2` turns source into expressions (`Projections.Elixir.Expr`) with
Elixir's operator precedence: calls with and without parentheses, local and
remote (`Mix.env()`), with their positional and keyword arguments and their
`do`/`end` blocks (`else`, `rescue`, `catch` and `after` sections included),
which bind to the outermost call as in Elixir; `do:` keywords become
one-statement blocks. Literals are read as data: atoms (quoted ones too),
strings (escapes decoded, interpolation kept as text), heredocs, charlists,
sigils (`~w(a b)a` and heredoc sigils), numbers, lists, keyword lists, tuples,
maps and structs, aliases (`MyApp.Accounts.User`, `__MODULE__`) and module
attributes (`@primary_key {...}`). `fn` blocks, clauses (`pattern -> body`),
captures and the rest of Elixir's operators are read so that they don't stop the
reader.

It doesn't expand macros or evaluate anything, and it reads the same whichever
Elixir runs it: it is its own reader, a port of the one the Rust built-ins used,
not Elixir's `Code.string_to_quoted/2`, whose result changes between versions.
Each expression keeps its line and source text, so a reader can quote what it
didn't interpret rather than guess (`Expr.compact/1` writes it on one line).
Only source that isn't valid Elixir (an unterminated string or heredoc, a block
never closed) is an error, a `Projections.Elixir.SyntaxError` naming the file
and line.

An expression's `kind` is a tagged tuple (`{:call, call}`, `{:atom, name}`,
`{:list, items}` …; the `Projections.Elixir.Expr` docs list them), and
`Expr.call/1`, `Expr.local_call/1`, `Expr.atom/1`, `Expr.string/1`,
`Expr.alias_name/1`, `Expr.bool/1`, `Expr.list/1` and `Expr.atoms/1` read the
common ones. A call's arguments and a list's items are `{:positional, expr}` or
`{:pair, key, expr}`; `Projections.Elixir.keyword/2` finds a keyword.

Names are read with Rust's character classes, as the Rust reader read them:
`Projections.Elixir.Characters` says whether a character is a letter
(`alphabetic?/1`, combining marks such as Devanagari's vowel signs included), a
letter or digit, uppercase, lowercase or whitespace, `downcase/1` lowercases
one, and `escaped?/1` says whether Rust's `Debug` writes it as its code point
(`\u{200b}`). Its table (`Projections.Elixir.Unicode`) is generated from the
pinned Rust toolchain's `char` by
[`elixir-support/tests/characters.rs`](../../elixir-support/tests/characters.rs),
so the reader and a library built on it decide the same way whichever Unicode
version the machine's Elixir has.

A path an extractor's inputs declare is normalized with
`Projections.Elixir.Paths.normalize/1` before it's read or checked as the
subject: `./lib/` and `web/../lib` are `lib`, the project itself is `"."`, and
one that leaves the project (`../shared`, `/lib`) is
`{:error, :outside_project}`, which a library reports as an invalid input.

## Tests

`mix test` runs the reader's tests (`npm run test:elixir` runs every Elixir
project's).
