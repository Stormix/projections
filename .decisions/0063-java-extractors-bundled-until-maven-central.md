---
id: '0063'
title: "Interim: the CLI bundles the Java extractors, in Java, until they publish to Maven Central"
status: superseded
date: 2026-12-24
kind: decision
supersedes: []
superseded_by: ['0102']
keywords:
  - interim
  - exception
  - bundled
  - bundle
  - Java
  - Maven Central
  - spring-di
  - jpa-schema
  - prebuilt program
  - java-support
  - bridge
  - Rust crate
  - JDK
paths:
  - "packages/extractors/java-support/**"
  - "packages/extractors/spring-di/**"
  - "packages/extractors/sdk-java/cmd/**"
  - "packages/extractors/sdk-java/scripts/publish.mjs"
  - "packages/cli/build.rs"
links:
  - ".decisions/0036-dotnet-extractors-bundled-until-nuget.md"
  - ".decisions/0030-bundled-extractors.md"
  - ".decisions/0018-integrations-as-extractors.md"
  - ".decisions/0111-extractor-sdks-language-alone-and-idiomatic.md"
  - docs/design/proposals/extractor-sdks.md
---

# Interim: the CLI bundles the Java extractors, in Java, until they publish to Maven Central

## Decision

Until the Java extractors' artifacts publish to Maven Central, the CLI keeps
shipping `spring-di`, and `jpa-schema` after it, as each moves to Java, one at a
time: each one's Rust crate then only describes it and runs its prebuilt Java
program, a jar the CLI embeds (`helpers/java-programs`) and runs with the
repository's own JDK, the one the extractor already needed. As for .NET
([0036](0036-dotnet-extractors-bundled-until-nuget.md)), this is a temporary
exception to [0030](0030-bundled-extractors.md). It ends when the artifacts
publish to Maven Central: then the extractors move out as artifacts a team
depends on ([0018](0018-integrations-as-extractors.md)), and the bridge is
deleted.

## Why

Maven Central publishing waits on approval; until then the SDK ships as a
release's Maven repository. Moving the extractors to Java now, behind the same
definitions and with byte-identical output, lets their Java libraries and public
stages ship without changing anyone's definition twice.

## Implications

- The Rust-to-Java bridge stays thin and is marked interim in code (the
  `java-support` crate's `program`, each crate's call to it, the CLI's
  `helpers/java-programs`), so it can be deleted at the switch.
- Each Rust Java-extractor crate's library is removed in the release its Java
  extractor ships: `spring-beans` with `spring-di`'s.
- Running them needs nothing new: `spring-di` already needed a JDK and
  `--trust`. Building Projections with them needs a JDK 17 or newer: the release
  build has one, and a source build without one warns and leaves the program
  out, which the extractor then reports.

## Rejected alternatives

- Moving them out as artifacts now: there's no registry to publish them to yet,
  and every team would change its definitions before the artifacts exist.
- Compiling the extractor at extraction time from sources the CLI ships, as the
  Spring helper is: the SDK and library would compile on every run, with the
  repository's JDK, for no gain over a prebuilt jar that JDK runs.
