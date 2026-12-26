---
id: '0033'
title: Projections never parses shell command strings
status: superseded
date: 2026-12-19
kind: invariant
supersedes: []
superseded_by: ['0055']
keywords:
  - shell
  - shell string
  - command line
  - command string
  - sh -c
  - cmd /c
  - argv
  - argument list
  - parsing
  - shlex
  - tokenizing
  - quoting
  - tool runner
  - failure summary
  - program name
paths:
  - "packages/extractors/sdk/**"
  - "packages/extractors/sdk-go/**"
  - "packages/extractors/sdk-dotnet/**"
  - "packages/sdk/src/extractor/**"
  - "packages/cli/python/**"
  - "packages/cli/src/**"
links:
  - "docs/contracts/extractors.md#failures-and-warnings"
  - ".decisions/0034-failure-summaries-are-the-sdks-words.md"
---

# Projections never parses shell command strings

## Decision

Projections never parses shell command strings. It launches tools with an
argument list, never through a shell, and reads anything about a command (its
program, its arguments) only from an argument list it holds. A command that
exists only as a string is opaque. An extractor SDK names a failed program only
from its own tool runner: another library's error doesn't reliably say whether a
shell ran the command.

## Why

A shell's grammar is too large to read safely: quoting, escapes, expansions,
assignments before the program, operators, and characters that only some shells
treat as separators. While the SDKs named a failed program from a command line,
every review found another way past the reader, and each was a credential
reaching a failure summary others read. Wherever Projections launches a process,
it already holds the argument list, so there's nothing to parse.

## Implications

- The TypeScript and Python SDKs, which have no tool runner, say `A command` for
  a failed child process (Node's `execSync` and Python's `shell=True` store a
  command line where an argument list would be). The Go, Rust and .NET SDKs name
  the program their runner was given.
- Definitions hold argv (`command`, `prepare` steps, a renderer's `build`), run
  directly. A definition may itself run `sh -c`; Projections passes that script
  on and doesn't read it.
- Code that predates this record and reads users' `sh -c` and `cmd /c` prepare
  scripts, or proposes them, is to be removed or made opaque: the CLI's readers
  of prepare steps (`explore/typescript/prepare/shell.rs`,
  `explore/django/environment/cmd.rs` and `steps.rs`), the prepare steps
  `explore/django/environment.rs` proposes, and `init --command`'s suggestion
  that splits a command line at its spaces.
- Tests may run a command line on purpose, to check what an SDK says of one.

## Rejected alternatives

- A shell-lexing utility shared by the SDKs and the CLI: it is the parsing this
  record rules out, a second grammar to keep in step with every shell.
- Best-effort heuristics, such as naming a command line's first word only when
  it looks plain: each round of review found a command they misread.
