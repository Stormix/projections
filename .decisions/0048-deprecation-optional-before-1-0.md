---
id: '0048'
title: "Bundled extractors, each with its own version; before 1.0 deprecation is optional, and every shipped deprecation has a removal issue"
status: accepted
date: 2026-12-21
kind: decision
supersedes: ['0030']
superseded_by: []
keywords:
  - bundled
  - bundle
  - built into the CLI
  - shipped with the CLI
  - language-neutral
  - formats
  - Kubernetes
  - OpenAPI
  - GitHub Actions
  - Terraform
  - configuration formats
  - lockfile readers
  - lockfiles
  - dependency readers
  - dependencies
  - versions
  - versioning
  - semver
  - own version
  - pin
  - pinning
  - "kubernetes@2"
  - previous version
  - major version
  - breaking change
  - breaking changes
  - deprecation
  - deprecated
  - "#[deprecated]"
  - removal
  - tracking issue
  - tool runner
  - ToolCommand
  - flat layout
  - provenance
  - 0.x
  - before 1.0
paths:
  - "packages/**"
  - docs/design/proposals/extractor-sdks.md
links:
  - "https://github.com/githubnext/projections/pull/1309"
  - "https://github.com/githubnext/projections/pull/1516"
  - "https://github.com/githubnext/projections/issues/1562"
  - "https://github.com/githubnext/projections/issues/1563"
  - "docs/design/proposals/extractor-sdks.md#bundled-extractors-for-language-neutral-formats"
---

# Bundled extractors, each with its own version; before 1.0 deprecation is optional, and every shipped deprecation has a removal issue

## Decision

The CLI bundles, in Rust, the extractors for language-neutral formats
(Kubernetes, OpenAPI, GitHub Actions, Terraform and other configuration formats)
and the dependency and lockfile readers. Each has its own version. The CLI
carries the current and the previous breaking version of each, and a definition
can pin the previous one, such as `kubernetes@2`. Before 1.0 there's no
breaking-change discipline.

Before 1.0, deprecation is optional: a change to a public API may break at once,
or the old form may stay for a while marked deprecated (`#[deprecated]` in Rust,
and each language's equivalent). Every deprecation that ships must have an open
tracking issue for its removal.

## Why

These formats belong to no programming language a team would customize them in,
and have no ecosystem package manager to install them with. Carrying two
versions lets a team hold one extractor back without holding back the whole CLI.

Breaking at once stays the default before 1.0, and no release owes anyone a
window. But when the old form is cheap to keep and the new one is a mechanical
rewrite, keeping it for a while marked deprecated lets a team move when it
upgrades rather than all at once. A deprecation with no issue to remove it is
how an old form outlives its "one release": the tracking issue is what makes it
temporary.

## Implications

- Each bundled extractor's version is recorded in its extractions' provenance.
- A definition that doesn't pin gets the current version. Minor and patch
  updates move with the CLI, and a comparison across them shows a diff
  attributed to the version change.
- Before 1.0 every change counts as breaking: no scheduled windows or migration
  commands are owed. That covers behavior, output and code APIs. A JSON Schema
  still never drops what an older release wrote until its next major version
  ([0012](0012-additive-schemas.md)). A deprecation is a choice made change by
  change, never a promise of how long the old form stays.
- A shipped deprecation says what replaces it (its note and documentation show
  the replacement), and the release notes list it under behaviour changes,
  because a build that treats warnings as errors, such as a Rust crate with
  `-D warnings`, fails until it moves.
- The pull request that deprecates something opens its removal's tracking issue,
  or cites an open one. Removing it closes the issue.
- The deprecations shipped as of 0.11.0, each with its tracking issue:
  - the Rust SDK's positional tool runners (`Context::run`, `tools::execute`,
    `execute_reporting` and `run`), in favour of `cx.tool(…)` (#1516):
    [#1562](https://github.com/githubnext/projections/issues/1562);
  - the flat definition layout (`<id>.json` beside its rules), in favour of a
    folder per projection (#809):
    [#1563](https://github.com/githubnext/projections/issues/1563).
- Interim exception, until the .NET extractors publish to NuGet: the CLI also
  bundles `efcore-schema`, `dotnet-di` and `dotnet-public-api`, in C#
  ([0102](0102-built-ins-bundled-until-their-package-publishes.md)).

## Rejected alternatives

- Pinning only the whole CLI: it couples unrelated extractors, so a fix to one
  holds back a team that pinned the CLI for another.
- Installing exact versions of a bundled extractor separately, as Terraform
  installs providers: more machinery than two carried versions need. It can come
  later if two versions aren't enough.
- No deprecations before 1.0 (0030 as it stood): every change breaks at once,
  even where keeping the old form for a release costs nothing.
- Deprecation windows of a fixed length: more than a pre-1.0 product should
  promise. The `--ci` alias's one minor version is its own record's choice
  ([0041](0041-ci-flag-becomes-remote.md)).
