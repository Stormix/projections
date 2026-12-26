---
id: '0055'
title: Projections never parses the shell commands it runs or reports; shell text in repository files may be read as data
status: accepted
date: 2026-12-22
kind: invariant
supersedes: ['0033']
superseded_by: []
keywords:
  - shell
  - shell string
  - shell text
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
  - RUN
  - Dockerfile
  - Containerfile
  - container-image
  - brush-parser
  - shell parser
  - static reading
  - extracted data
  - redaction
  - credentials
paths:
  - "packages/extractors/sdk/**"
  - "packages/extractors/sdk-go/**"
  - "packages/extractors/sdk-dotnet/**"
  - "packages/sdk/src/extractor/**"
  - "packages/cli/python/**"
  - "packages/cli/src/**"
  - "packages/extractors/**"
links:
  - ".decisions/0033-no-shell-string-parsing.md"
  - ".decisions/0034-failure-summaries-are-the-sdks-words.md"
  - "docs/contracts/extractors.md#failures-and-warnings"
  - "docs/guides/contribute-a-built-in-extractor.md#no-network-by-default"
  - "packages/extractors/catalog/src/tests.rs"
  - "packages/host/core/browser/host.spec.ts"
  - "https://github.com/githubnext/projections/pull/1661"
  - "https://github.com/githubnext/projections/issues/1611"
  - "https://github.com/githubnext/projections/pull/1635"
---

# Projections never parses the shell commands it runs or reports; shell text in repository files may be read as data

## Decision

Projections never parses a shell command string to run a command, propose one,
or name one in a failure. It launches tools with an argument list, never through
a shell, and reads anything about a command it runs (its program, its arguments)
only from an argument list it holds. An extractor may statically read shell text
that a repository file contains, such as a Containerfile's `RUN` lines, as data
to extract, provided it never runs that text and redacts what it puts in the
extraction.

## Why

0033 ruled out parsing shell strings because a shell's grammar is too large to
read safely, and every reader the SDKs used to name a failed program let a
credential reach a failure summary that others read. That reason applies to
commands Projections launches, proposes or reports. It doesn't apply in the same
way to an extractor whose subject is the shell text itself. A Containerfile's
`RUN` lines are what a reviewer wants to see change: which tools are downloaded,
whether a checksum checks them, which packages are pinned
([#1611](https://github.com/githubnext/projections/issues/1611)). No ecosystem
tool reports them, and treating them as opaque would make the extractor
pointless. Read as data, a misread costs a wrong or missing fact in the
extraction, which a fixture can pin, rather than a wrong command run or a secret
in a summary.

## Implications

- Everything 0033 required of commands Projections runs, proposes or reports
  still holds:
  - The TypeScript and Python SDKs say `A command` for a failed child process.
    The Go, Rust and .NET SDKs name the program their runner was given.
  - Definitions hold argv (`command`, `prepare` steps, a renderer's `build`),
    run directly. A definition may itself run `sh -c`; Projections passes that
    script on and doesn't read it.
  - Explore and `init` never read a script's text to propose a command. Scripts
    are proposed by name only, as in #1471.
  - Tests may run a command line on purpose, to check what an SDK says of one.
- An extractor that reads shell text as data:
  - never runs it, expands it against the environment, or passes it to a shell.
    The descriptor stays `Trust::None`, `Access::Files` and `Pure` when that is
    all it does.
  - never fetches, opens or resolves a URL it reads, and no host or renderer
    draws one as a link or a resource reference (`href`, `src`). A URL in an
    extraction is inert text, so a repository can't use it to bring outside
    content onto a reviewer's machine. Three checks from
    [#1661](https://github.com/githubnext/projections/pull/1661) guard this. The
    catalog's canary, `files_only_extractors_leave_repository_urls_inert` in
    [`tests.rs`](../packages/extractors/catalog/src/tests.rs), runs every
    files-only built-in on a subject whose URLs point at a loopback listener,
    and fails on any connection or tool launch. `check-extractor-isolation.mjs`,
    run by `npm run check:network`, rejects network and process dependencies and
    source APIs (`std::net`, `std::process`, the SDK's tool launchers) in
    files-only extractors and their libraries, unless an exception gives its
    reason. A host browser test in
    [`host.spec.ts`](../packages/host/core/browser/host.spec.ts) checks that the
    graph and architecture renderers neither link nor request a repository's
    URLs.
  - uses a maintained parser rather than a hand-written lexer. It bounds what it
    gives that parser (nesting depth or size), so hostile text yields a skipped
    line, never a crash.
  - redacts before writing: URLs go through the SDK's
    `redaction::url_without_credentials`, and credentials never reach an ID, a
    label, `data`, a limitation or a diagnostic.
  - never quotes the shell text, or a parser's message that may quote it, in a
    failure, a limitation or a warning. It says where (file and line) and what
    kind of construct was skipped
    ([0034](0034-failure-summaries-are-the-sdks-words.md)).
  - lists under its **Limitations** what it doesn't read: expansions it can't
    resolve, constructs its recognizers don't know.
- A shell-reading utility stays inside the extractor library that needs it. It
  never becomes a shared SDK or CLI helper for reading commands Projections
  runs.

## Rejected alternatives

- Keeping 0033 absolute: it makes a static Containerfile extractor impossible,
  though reading the file's text as data neither runs a command nor puts one in
  a failure summary.
- Scoping 0033 to the SDKs and CLI by its `paths` alone: the rule's title is
  absolute, and #1471 applied it to reading repository content (`package.json`
  scripts), so the boundary has to be stated, not inferred.
- A shared shell-lexing utility in the SDKs, so extractors read shell text
  alike: it is the second grammar 0033 rejected, and it would invite reuse for
  naming programs in failures.
- Best-effort word splitting instead of a parser: it misreads `&&`, pipes,
  quoting and substitutions, which a static reader of `RUN` lines meets on
  almost every line.
