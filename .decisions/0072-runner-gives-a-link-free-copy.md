---
id: '0072'
title: Where an extractor's runtime can't read without following links, the runner gives it a copy with no links in it
status: accepted
date: 2026-12-26
kind: decision
supersedes: ['0060']
superseded_by: []
keywords:
  - Java
  - Java SDK
  - Java 17
  - Java 21
  - Java 22
  - SecureDirectoryStream
  - foreign function API
  - FFM
  - linkFree
  - extractor.linkFree
  - repository.linkFree
  - link-free copy
  - symlink
  - junction
  - reparse point
  - openat
  - NtCreateFile
  - fail closed
  - jpa-schema
paths:
  - 'packages/cli/src/runtime/link_free/**'
  - 'packages/extractors/sdk-java/extractor/src/main/java22/**'
  - 'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/NoFollow.java'
  - 'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/NativeReads.java'
  - 'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/RepositoryPaths.java'
  - 'packages/extractors/sdk-java/scripts/**'
  - 'packages/extractors/sdk-java/Build.java'
links:
  - 'https://github.com/githubnext/projections/issues/1787'
  - '.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md'
  - '.decisions/0060-java-sdk-native-reads-from-java-22.md'
---

# Where an extractor's runtime can't read without following links, the runner gives it a copy with no links in it

## Decision

An extractor declares, in its definition's `extractor.linkFree` (or, for a
built-in, its descriptor), the operating systems on which its runtime can't read
the revision's files without following a link. On those systems, whenever the
revision is on disk (`in-place`, `workspace` or `materialized` mode, never
`git-objects`), the runner gives it `repository.linkFree.root`: a new private
directory holding a copy of the files it may read (the listed files within its
scope, and its build outputs) at the same relative paths as under
`repository.root`, with only regular files and directories in it. Every symlink,
junction, other reparse point and special file is left out, and the extraction's
limitations name them. `repository.root` doesn't change, so tools still run in
the checkout. Under container isolation the copy is mounted read-only at
`/link-free`.

The runner makes the copy by a walk that opens each name relative to the
directory before it and refuses a link (`openat` with `O_NOFOLLOW` on Unix,
`NtCreateFile` relative to the parent's handle with `FILE_OPEN_REPARSE_POINT`
and `OBJ_DONT_REPARSE` on Windows); on macOS it clones each file from the
descriptor it opened. It holds at most the runner's file and copy limits.

The Java SDK reads a revision's file, in order of preference:

- from `repository.linkFree.root` when the request has one, by its path, which
  no link can redirect;
- through `SecureDirectoryStream` where the JDK offers it: Linux on every Java,
  macOS from Java 24;
- from Java 22, through the operating system's own calls, made with the foreign
  function API, as [0060](0060-java-sdk-native-reads-from-java-22.md) decided:
  `openat(O_NOFOLLOW | O_NONBLOCK)` relative to each directory on macOS, and on
  Windows `NtCreateFile` relative to each directory's handle, refusing a reparse
  point;
- otherwise (Windows and macOS on Java 17 to 21, with no copy) it fails closed,
  saying to declare `extractor.linkFree` or to run on Java 22 or newer.

## Why

- **Every Java from 17 works everywhere.** Java 17 and 21 are what most teams
  run (each near half of 2026's surveys; Java 25, the first long-term release
  with the foreign function API, about a sixth). Before this, a Java extractor
  on Windows or macOS needed Java 22, so moving `jpa-schema` from Rust, which
  needs no JDK, to Java would have refused those teams.
- **The runner already reads safely.** It is Rust, with `openat` and
  `NtCreateFile` on every operating system, and already copies a revision's
  files to extract another commit. A copy of the scope's regular files is the
  same work, bounded the same way.
- **Declared, not discovered.** The runner can't tell which JDK a command will
  start, and shouldn't know any SDK's limits. A declaration is explicit,
  deterministic, in the definition's digest, and needs no second run: retrying
  after a refusal would start the extractor twice and do its work up to the
  first read twice.
- **Nothing in the copy can be a link.** The runner creates it, private to the
  user and under a name nothing in the revision knows, and writes only regular
  files and directories into it, so a read by path there can't leave the
  revision. A process that could change it already runs as the user.

## Implications

- A Java extractor that teams may run on Java 17 to 21 declares
  `linkFree: [windows, macos]`; `jpa-schema` does when it moves to Java.
- On those systems a declaring extractor gets the copy even on Java 22 or newer,
  where it could read safely without it. That costs a copy of its scope (on
  macOS a clone, which copies no data), an accepted cost for one rule that holds
  whatever JDK the command starts. Once the runner starts Java extractors itself
  from their manifest, it can skip the copy for a JDK of 22 or newer.
- A file the copy leaves out, a link or a special file, reads as absent there,
  as the SDK would refuse it in the checkout.
- An extractor without the declaration reads as 0060 decided.
- The extraction doesn't depend on the copy, so the cache key doesn't include
  it.

## Rejected alternatives

- Retrying with a copy after the extractor refuses a read: two starts, and the
  work before the first read done twice.
- The runner reading the JDK's version (its `release` file) to decide: it can't
  see which JDK a launcher script or a build tool starts.
- The SDK asking the runner for a copy while it runs, through a CLI command: a
  protocol command of its own, and nothing to call back to in a container.
- A copy for every extractor on every system: a copy of every scope on every
  run, for runtimes that read safely without one.
- A JNI library per platform, and following links on Windows and older macOS:
  rejected in 0060 for the reasons it gives.
