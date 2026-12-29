---
description: "Interim support for the Elixir built-ins: the bridge that runs their programs"
---

# Elixir support

`projections-extractor-elixir-support` is shared by the Elixir built-ins,
[`ecto-schema`](../ecto-schema/README.md) and
[`phoenix-routes`](../phoenix-routes/README.md); it registers no extractor
itself. It holds `program`, interim
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)):
the bridge from a Rust built-in to its Elixir extractor, deleted when the Elixir
extractors publish to hex.pm and move out of the CLI. The built-ins read Elixir
source in their programs, with
[`githubnext_projections_elixir`](../sdk-elixir/elixir/README.md)'s reader.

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

## Tests

```sh
cargo test -p projections-extractor-elixir-support
```

The bridge's tests run stand-in programs with the machine's Elixir and the SDK,
read the failure one reports, say what an Elixir too old is, pass over one
inside the repository, and say when a distribution lacks a program.
