---
id: '0036'
title: "Interim: the CLI bundles the .NET extractors, in C#, until they publish to NuGet"
status: superseded
date: 2026-12-19
kind: decision
supersedes: []
superseded_by: ['0102']
keywords:
  - interim
  - exception
  - bundled
  - bundle
  - .NET
  - dotnet
  - C#
  - NuGet
  - efcore-schema
  - dotnet-di
  - dotnet-public-api
  - prebuilt program
  - helper
  - bridge
  - Rust crate
paths:
  - "packages/extractors/dotnet-support/**"
  - "packages/extractors/efcore-schema/**"
  - "packages/extractors/dotnet-di/**"
  - "packages/extractors/dotnet-public-api/**"
  - "packages/extractors/sdk-dotnet/**"
  - "packages/cli/**"
links:
  - ".decisions/0030-bundled-extractors.md"
  - ".decisions/0018-integrations-as-extractors.md"
  - docs/design/proposals/extractor-sdks.md
---

# Interim: the CLI bundles the .NET extractors, in C#, until they publish to NuGet

## Decision

Until the .NET extractors' packages publish to NuGet, the CLI keeps shipping
`efcore-schema`, `dotnet-di` and `dotnet-public-api` as each moves to C#, one at
a time (`efcore-schema` first): each one's existing Rust crate then runs its
prebuilt C# program, which the CLI embeds beside the .NET helper. This is a
temporary exception to [0030](0030-bundled-extractors.md), which bundles only
language-neutral formats. It ends when the packages publish to NuGet: then the
extractors move out as packages a team references
([0018](0018-integrations-as-extractors.md)), and the bridge is deleted.

## Why

Registry publishing is a few weeks out. Moving the extractors to C# now, behind
the same definitions and with byte-identical output, lets their C# libraries and
public stages ship without changing anyone's definition twice.

## Implications

- The Rust-to-C# bridge stays thin and is marked interim in code
  (`dotnet-support`'s `program`, each crate's call to it, the CLI's
  `helpers/dotnet-programs`), so it can be deleted at the switch.
- Each Rust .NET duplicate is removed in the release its C# extractor ships:
  `dotnet-services` with `dotnet-di`'s, and the helper's own drawing with each
  extractor's.
- The .NET extractors need a .NET 10 runtime from the release that moves them.

## Rejected alternatives

- Moving them out as packages now: there's no registry to publish them to yet,
  and every team would change its definitions before the packages exist.
