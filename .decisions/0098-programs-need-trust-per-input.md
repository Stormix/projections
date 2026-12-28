---
id: '0098'
title: A built-in runs a program only with `--trust`, and only when an input asks for it
status: accepted
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - trust
  - --trust
  - trusted
  - untrusted
  - trust boundary
  - trust gate
  - requires_trust
  - Trust::WhenExecutingTools
  - when-executing-tools
  - program
  - programs
  - tool
  - tools
  - ecosystem tool
  - external tool
  - run a tool
  - runs a program
  - starts a program
  - subprocess
  - child process
  - compiler
  - repository code
  - doctor
  - projections doctor
  - explore
  - missing tool
  - tool requirements
  - helm
  - helm template
  - Helm chart
  - crane
  - container image
  - image manifest
  - credential helper
  - credentials
  - plugins
  - remote
  - --remote
  - offline
  - --offline
  - Offline::Unavailable
  - Offline::Supported
  - azure-what-if
  - whatIfJsonPath
  - manifestsPath
  - saved result
  - network
  - per input
  - inputs
  - opt-in input
  - isolation exception
  - exemption
paths:
  - "packages/extractors/**"
  - ".built-ins/extractors/**"
  - docs/guides/contribute-a-built-in-extractor.md
  - docs/guides/security.md
links:
  - ".decisions/0016-like-a-test-runner.md"
  - ".decisions/0040-no-surprise-network-use.md"
  - ".decisions/0092-built-ins-may-require-ecosystem-runtimes.md"
  - packages/extractors/sdk/src/descriptor.rs
  - packages/extractors/kubernetes-resources/src/lib.rs
  - packages/extractors/catalog/src/tools.rs
  - docs/guides/contribute-a-built-in-extractor.md
  - docs/guides/security.md
---

# A built-in runs a program only with `--trust`, and only when an input asks for it

## Decision

Reading the repository's files needs no trust. Any program a built-in starts
needs `--trust`, whether or not it runs the repository's code: an ecosystem
tool, a compiler, the repository's own code, or what such a program starts in
turn, like a registry's credential helper. A built-in declares a program, and
requires trust, only for the inputs that ask for what the program does. With
other inputs it runs nothing and needs no trust, and `doctor` and `explore`
don't look for the program. What a program reaches over the network is gated
separately from trust ([0040](0040-no-surprise-network-use.md)).

## Why

- **A program's reach is hard to bound.** Even a tool that never runs the
  repository's code reads the machine's configuration and credentials, and can
  start other programs, such as a registry's credential helper or a plugin.
  Whether it stays harmless depends on the machine, not on the built-in.
- **One rule is predictable.** "Reading files is free; starting a program needs
  `--trust`" is a boundary a person can predict without knowing what each tool
  does inside. Exceptions for some tools would make the boundary something only
  an expert could work out.
- **Nobody meets what they didn't ask for.** Declaring programs per input means
  people who only read files never see a tool requirement or a trust prompt for
  something they didn't ask for.

## Implications

- `kubernetes-resources` is the example. It reads manifests without trust; its
  `helm` input renders a chart with `helm template`, which needs `--trust`. Its
  `programs(inputs)` and `requires_trust(inputs)` declare Helm only when `helm`
  is set, and fetching chart dependencies that `charts/` lacks needs `--remote`
  too.
- A future built-in input that fetches container image manifests with `crane`
  follows the same rule: an opt-in input, `--trust` to run `crane`, and
  `--remote` for what it fetches.
- A built-in states this with its descriptor's `Trust::WhenExecutingTools` and
  its per-input `programs` and `requires_trust` functions, plus a `network`
  function for what its programs reach. `doctor` and `explore` check only the
  programs `programs(inputs)` returns.
- A program with no offline mode of its own declares `Offline::Unavailable` with
  what to read instead, so `--offline` refuses only the inputs that start it and
  points to the saved-file input: `azure-what-if` says "read a saved what-if
  result with whatIfJsonPath", and a container image manifest fetch would point
  to `manifestsPath`. A tool that has an offline mode, such as `cargo`, declares
  `Offline::Supported`.
- The runtime a built-in is written for
  ([0092](0092-built-ins-may-require-ecosystem-runtimes.md)) runs the built-in
  itself, not a program the built-in starts: a built-in that only reads files
  needs no trust, whatever its runtime.
- [0016](0016-like-a-test-runner.md) (repository code runs only with trust) and
  [0040](0040-no-surprise-network-use.md) (network use is never a surprise, and
  trust isn't network permission) stand as they are; this record states the
  general rule they imply for programs.

## Rejected alternatives

- Exempting tools that don't run repository code, such as running `crane`
  without trust, or an exception for tools run in isolation: they still read
  credentials and start other programs, and each exemption would need defending
  again for every tool after it.
- Declaring every program a built-in could ever run, whatever its inputs:
  `doctor` would report tools as missing to people who never use them.
