---
id: '0073'
title: Reads of the analyzed checkout open each component relative to the directory before it
status: accepted
date: 2026-12-26
kind: decision
supersedes: []
superseded_by: []
keywords:
  - symlink
  - junction
  - reparse point
  - no-follow
  - O_NOFOLLOW
  - openat
  - NtCreateFile
  - check-then-open
  - TOCTOU
  - open_beneath
  - read_beneath
  - read_link_beneath
  - link_beneath
  - build outputs
  - discovery
  - working tree
  - extractor input
paths:
  - 'packages/extractors/sdk/src/beneath.rs'
  - 'packages/extractors/sdk/src/beneath/**'
  - 'packages/extractors/sdk/src/paths.rs'
  - 'packages/extractors/sdk/src/source.rs'
  - 'packages/cli/src/runtime/entries.rs'
  - 'packages/cli/src/runtime/capture/**'
  - 'packages/cli/src/explore/files.rs'
  - 'packages/cli/src/runtime/build_outputs.rs'
  - 'packages/cli/src/runtime/revision.rs'
links:
  - 'https://github.com/githubnext/projections/pull/1802'
  - packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/Paths/NoFollow.cs
---

# Reads of the analyzed checkout open each component relative to the directory before it

## Decision

When the runner or the Rust extractor SDK reads a file of the checkout it
analyzes, it opens `root` as given and then each component below it relative to
the handle of the directory before it, holding that directory open while it
opens the next. A symlink or junction at any component below `root` is refused
at the open itself, not only by an earlier check. The Rust SDK's `open_beneath`,
`read_beneath`, `read_link_beneath` and `link_beneath` do it, and the runner
uses them to read revision files, copy the working tree, compute digests, read
build outputs and in discovery's shared readers (`explore::files`), so there is
one implementation:

- Unix: `openat` with `O_DIRECTORY | O_NOFOLLOW` for each directory (opened only
  to search it, `O_PATH` or `O_SEARCH`, when it may be searched but not read, as
  a lookup by path allows), and `O_NOFOLLOW | O_NONBLOCK` for the file, which
  must then be a regular file.
- Windows: `NtCreateFile` relative to the parent's handle, opening each
  component as itself (`FILE_OPEN_REPARSE_POINT`), each directory held to
  traverse (not list) without delete sharing. A symbolic link or junction (a
  name-surrogate reparse point) is refused. Any other reparse point (a
  compressed, deduplicated or cloud file) is opened again by its name in the
  same held directory, as its file system filter presents it, without following
  a link (`OBJ_DONT_REPARSE`), and must still be the same file. A name that
  became a link in between fails to open: the reopen never follows one.

A path may still be checked first, by path, for its familiar errors (a missing
file, a path outside the scope, a link the reader refuses). The check never
stands in for the open: only a handle-relative open reads.

## Why

Checking each parent with `lstat` and then opening the whole path again from the
root leaves a window: a directory swapped for a link between the check and the
open redirects the read out of the checkout. The .NET SDK already opens
handle-relative on every operating system, and the Java SDK does the same
([#1802](https://github.com/githubnext/projections/pull/1802)); this brings the
Rust SDK and the runner in line, with the same errors.

## Implications

- A new reader of the analyzed checkout uses `open_beneath` (or `read_beneath`),
  never `root.join(relative)` and a no-follow open of the last component.
- Paths handed to an external tool, which opens them itself, are outside this
  decision: the tool follows what it follows.
- A link's target is read relative to the held directory too. On Unix the link's
  identity (device, inode, change time) is read there before and after its
  target, so a caller can tell the target came from the link it inspected.
- Discovery's shared readers open a project's files from the checkout's root,
  with the project's prefix in the relative path, so no directory between them
  is followed. Some discovery code still reads `project.join(file)` directly
  (TypeScript, Go, Rust, NestJS, OpenAPI, Terraform, Django, .NET and the
  committed-file reader, among others): those reads follow links and aren't
  covered yet. Moving them to `explore::files` is follow-up work, and new
  discovery code uses `explore::files`.
- The SDK's free readers (`read_source`, `read_json`, `read_beneath`) protect
  components below the root they're given and open that root as given. The
  context's reads (`Context::read_source`, `read_json`, `read_bytes`) open from
  the repository's root, so a nested project's own directories are protected
  too. Some built-in extractors still pass the project's directory to the free
  readers (Tetragon, ARM, Terraform plan, NestJS and Spring snapshots, .NET,
  Rust API and Cargo packages); moving them to the context's reads is follow-up
  work.
