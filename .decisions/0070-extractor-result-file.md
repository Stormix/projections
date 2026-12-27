---
id: '0070'
title: An extractor publishes its result to a file the request names, and stdout is only log
status: accepted
date: 2026-12-26
kind: decision
supersedes: []
superseded_by: []
keywords:
  - result file
  - result.file
  - ResultFile
  - maxBytes
  - resultTooLarge
  - publish
  - published result
  - stdout
  - standard output
  - stray output
  - console.log
  - print
  - println
  - stray print
  - noisy stdout
  - corrupted output
  - interleaved output
  - framing
  - log
  - logging
  - stderr
  - diagnostics
  - atomic rename
  - temporary file
  - .tmp
  - stdout fallback
  - legacy extractor
  - protocol version
  - protocolVersion
  - extractor request
  - container
  - /result
paths:
  - packages/schemas/src/typebox/extractor-request.ts
  - packages/schemas/schemas/extractor-request/v0.json
  - "packages/cli/src/runtime/**"
  - "packages/sdk/src/extractor/**"
  - "packages/cli/python/projections/**"
  - "packages/extractors/sdk/**"
  - "packages/extractors/sdk-go/**"
  - "packages/extractors/sdk-java/**"
  - "packages/extractors/sdk-dotnet/**"
  - "packages/schemas/fixtures/sdk/**"
  - docs/contracts/extractors.md
links:
  - docs/contracts/extractors.md
  - .decisions/0012-additive-schemas.md
  - "https://github.com/githubnext/projections/pull/1842"
---

# An extractor publishes its result to a file the request names, and stdout is only log

## Decision

The runner names a file in the extractor request, `result: {file, maxBytes}`,
and an extractor that reads it publishes its one document there (an extraction,
or a failure report when it fails) by writing `<file>.tmp` and renaming it to
`<file>` once. Its stdout is then only log, like stderr. The field is optional
and additive within protocol version 0 ([0012](0012-additive-schemas.md)): the
protocol version stays 0. An extractor that publishes nothing is read from
stdout as before, and that fallback is removed before 1.0.

## Why

Stdout carried the extraction and anything else that reached it: a
`console.log()` in a module the extractor imports, a library's banner, a child
process that inherits the stream. Any of them broke the JSON the runner read. No
framing inside one stream separates them, because other writers can interleave
with the marker itself and a child process writes to the same file descriptor. A
file only the SDK writes, committed by a rename, can't be interleaved with, and
an incomplete one is never mistaken for a result.

The path is in the request rather than an environment variable, so the processes
the extractor starts don't inherit it. Keeping the field optional within version
0 lets an older extractor, or one written without an SDK, run unchanged while
every SDK moves to the file.

## Implications

- The runner gives each attempt a fresh private directory outside the analyzed
  tree (in a container, mounted read-write at `/result`), adds `result` to the
  request after anything that hashes it, and drains stdout and stderr as logs.
  After the extractor and its descendants have ended, it reads the file: a
  regular file, no link, at most `maxBytes`, exactly one JSON document. Exit 0
  needs an extraction there; a nonzero exit, a timeout or a cancellation never
  accepts one.
- While the extractor runs, the runner watches the result directory and stops
  the run once it holds anything but the result and its temporary file, or more
  than they may hold together. In a container, the kernel also bounds each file
  the extractor writes (`--ulimit fsize`, at least the 64 MiB its `/tmp`
  allows). That per-file limit and the watch are the container's bound on the
  host's disk, not a hard cap on the directory's total: a fast writer can pass
  it by what it writes before the watch stops it, and the watch counts only the
  files the directory lists, not one deleted while still open, which only a
  filesystem quota would bound. A directory the runner can't read stops the run.
  A size-limited tmpfs would be a hard cap, but container engines discard a
  tmpfs's contents when the container stops, before the runner could read the
  result.
- Each SDK publishes through its one output writer, without redirecting stdout
  or moving file descriptors. A document over `maxBytes` is replaced by a
  failure report with the shared `resultTooLarge` message, and the extractor
  exits 1.
- Each SDK has a `log` helper that writes to stderr: the way to write
  diagnostics. Warnings stay in the extraction, where they are shown.
- The `result` conformance family holds every SDK to it.

## Rejected alternatives

- A marker or length prefix framing the document on stdout: other writers can
  still interleave with it, and a child process writes to the same stream.
- Redirecting stdout to stderr inside the SDK: it changes process-wide state the
  extractor's own code relies on, and doesn't reach child processes that already
  hold the descriptor.
- A new protocol version: the field is additive, and old extractors keep working
  through the fallback.
