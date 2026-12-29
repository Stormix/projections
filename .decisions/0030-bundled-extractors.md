---
id: '0030'
title: "Bundled extractors: language-neutral formats and lockfile readers, each with its own version"
status: superseded
date: 2026-12-18
kind: decision
supersedes: []
superseded_by: ['0048']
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
  - provenance
  - 0.x
  - before 1.0
paths:
  - "packages/extractors/**"
  - "packages/cli/**"
  - docs/design/proposals/extractor-sdks.md
links:
  - "https://github.com/githubnext/projections/pull/1309"
  - "docs/design/proposals/extractor-sdks.md#bundled-extractors-for-language-neutral-formats"
---

# Bundled extractors: language-neutral formats and lockfile readers, each with its own version

## Decision

The CLI bundles, in Rust, the extractors for language-neutral formats
(Kubernetes, OpenAPI, GitHub Actions, Terraform and other configuration formats)
and the dependency and lockfile readers. Each has its own version. The CLI
carries the current and the previous breaking version of each, and a definition
can pin the previous one, such as `kubernetes@2`. Before 1.0 there's no
breaking-change discipline.

## Why

These formats belong to no programming language a team would customize them in,
and have no ecosystem package manager to install them with. Carrying two
versions lets a team hold one extractor back without holding back the whole CLI.

## Implications

- Each bundled extractor's version is recorded in its extractions' provenance.
- A definition that doesn't pin gets the current version. Minor and patch
  updates move with the CLI, and a comparison across them shows a diff
  attributed to the version change.
- Before 1.0 every change counts as breaking: no scheduled windows, deprecation
  warnings or migration commands.
- Interim exception, until the .NET extractors publish to NuGet: the CLI also
  bundles `efcore-schema`, `dotnet-di` and `dotnet-public-api`, in C#
  ([0102](0102-built-ins-bundled-until-their-package-publishes.md)).

## Rejected alternatives

- Pinning only the whole CLI: it couples unrelated extractors, so a fix to one
  holds back a team that pinned the CLI for another.
- Installing exact versions of a bundled extractor separately, as Terraform
  installs providers: more machinery than two carried versions need. It can come
  later if two versions aren't enough.
