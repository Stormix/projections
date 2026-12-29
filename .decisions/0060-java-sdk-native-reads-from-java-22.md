---
id: '0060'
title: From Java 22 the Java SDK reads without following links through the operating system's own calls; before it, Windows and older macOS fail closed
status: superseded
date: 2026-12-24
kind: decision
supersedes: []
superseded_by: ['0072']
keywords:
  - Java
  - Java SDK
  - Java 22
  - foreign function API
  - FFM
  - multi-release jar
  - SecureDirectoryStream
  - openat
  - O_NOFOLLOW
  - CreateFileW
  - junction
  - symlink
  - fail closed
  - JDK 25
paths:
  - 'packages/extractors/sdk-java/extractor/src/main/java22/**'
  - 'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/NoFollow.java'
  - 'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/NativeReads.java'
  - 'packages/extractors/sdk-java/scripts/**'
  - 'packages/extractors/sdk-java/Build.java'
links:
  - 'https://github.com/githubnext/projections/issues/1787'
  - '.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md'
---

# From Java 22 the Java SDK reads without following links through the operating system's own calls; before it, Windows and older macOS fail closed

## Decision

The Java SDK reads a revision's file only by a walk that can't follow a link at
any component, as the other SDKs do with `openat` and `O_NOFOLLOW`:

- Through `SecureDirectoryStream` where the JDK offers it: Linux on every Java,
  macOS from Java 24.
- Elsewhere, from Java 22, through the operating system's own calls, made with
  the foreign function API: `openat(O_NOFOLLOW | O_NONBLOCK)` relative to each
  directory on macOS (and on Linux, where only tests use it), and on Windows
  `NtCreateFile` relative to each directory's handle, opening each component as
  itself (`FILE_OPEN_REPARSE_POINT`, `OBJ_DONT_REPARSE`) and refusing a reparse
  point, each held open without delete sharing until the file is read. Opening
  relative to a held handle, never by a path from the root, means a directory
  turned into a junction in place after its check can't redirect the next open;
  the .NET SDK's path-based opens don't have that guarantee yet.
- On Windows and macOS with Java 17 to 21, a read fails closed, saying to run
  the extractor on Java 22 or newer.

These calls live in classes the jar keeps for Java 22 (`META-INF/versions/22`, a
multi-release jar); every other class still compiles for Java 17, the floor
[0058](0058-java-sdk-jdk-alone.md) chose. Building the jar therefore needs JDK
22 or newer: CI builds with JDK 25 for `--release 17` and `--release 22`, tests
on it, and runs the packed jar's proof on Java 17 too.

## Why

- **No check-then-open.** Checking each component and then opening the path lets
  a component swapped for a link in between take the read outside the revision.
  Java 17 to 21 have no call that opens relative to a directory without
  following a link except `SecureDirectoryStream`, which OpenJDK offers only on
  Linux (and on macOS from 24). Without a native library, failing closed is the
  only safe answer there.
- **The foreign function API, not a native library.** It is final in Java 22
  (JEP 454) and part of the JDK, so the SDK still depends on the JDK alone and
  ships no per-platform binary.
- **A multi-release jar.** One artifact serves every Java from 17: older ones
  load the Java 17 classes, newer ones the Java 22 versions of the same classes.

## Implications

- A team on Windows, or on macOS with Java 17 to 21, runs its Java extractor on
  Java 22 or newer to read files. Listing files, running tools and everything
  else works on 17.
- From Java 22 the JDK warns once, on stderr, that a restricted method was
  called; `--enable-native-access=ALL-UNNAMED` silences it.
- A contributor without JDK 22 builds and tests the Java 17 classes alone, and
  the `java` gate skips packing the jar; CI never does.

## Rejected alternatives

- Checking the components after opening and comparing identities: Java 17 has no
  `fstat`, and a directory swapped and swapped back keeps its identity.
- A JNI library per platform: a binary to build, sign and ship for each
  operating system and architecture, for Java versions that 22's API serves
  without one.
- Following links on Windows and older macOS: a read could leave the revision.
