# Publishing an extractor's result

An extractor publishes its one JSON document, the extraction or a failure
report, to a file the request names, and its stdout is then only log. This page
is part of the [extractor request and execution](extractors.md) contract.

Anything can reach a process's stdout: a `console.log()` or `print()` in a
module the extractor imports, a library's banner, a child process that inherits
the stream. So the runner names a file for the extractor's one document in the
request ([decision 0070](../../.decisions/0070-extractor-result-file.md)):

```json
"result": {"file": "/tmp/projections-extraction-4242-1/extraction.json", "maxBytes": 67108864}
```

- `file` is an absolute path in a directory inside a private one (`0700`) the
  runner makes for this attempt, outside the analyzed tree, and removes once it
  has read the result. The file doesn't exist when the extractor starts. Under
  container isolation the inner directory is mounted read-write at `/result`,
  and `file` is `/result/extraction.json`; the repository stays read-only. The
  inner directory is writable, and the SDKs write the file readable (`0644`), by
  anyone who reaches them, which the private directory limits to the runner's
  user: a container engine may map the extractor's user away from it, as
  rootless Podman does.
- The extractor publishes its document, the extraction or a
  [failure report](extractors.md#failures-and-warnings), once: it writes
  `<file>.tmp`, closes it and renames it to `file`. Every SDK does this once it
  has read a request with `result`; a hand-written extractor does the same. The
  TypeScript SDK, when it can't write the file (Node's permission model may deny
  it), writes its document to stdout instead, as one that publishes none does;
  the other SDKs fail.
- `maxBytes` is the definition's `execution.maxOutputBytes`. A document over it
  isn't published: the extractor publishes a failure report saying so instead,
  with the SDKs' shared `resultTooLarge` message, and exits 1. A failure report
  has a bound of its own, 256 KiB, whatever `maxBytes` is.
- The path is in the request, never in an environment variable, so the processes
  the extractor starts don't inherit it.

Stdout is then only log, like stderr: it's never stopped for its length, the
runner adds it to the run's log after stderr, and a failure shows its start and
end, saying how many bytes it left out between them. To write diagnostics, use
your SDK's `log` helper, which always writes to stderr: TypeScript and Python
`log()`, Go `Log`, Java `Extractor.log()` and C# `Extractor.Log()`; in Rust,
`eprintln!`. A warning that should be shown with the projection is `warn()`'s,
reported in the extraction.

While the extractor runs, the runner watches the directory and stops the run as
soon as it holds anything but `extraction.json` and `extraction.json.tmp`, each
a regular file, or more than twice the larger of `maxBytes` and 256 KiB. Under
container isolation the kernel also limits each file the extractor writes to
that size, or to 64 MiB if that is larger, which its `/tmp` already allows
(`--ulimit fsize`). The two bound what an extractor writes to the host's disk,
but not exactly: a fast writer can pass the total by what it writes before the
watch stops it, and the watch counts only the files the directory lists, not one
deleted while still open (a hard total needs a filesystem quota). A directory
the runner can't read stops the run too. Its reasons are the runner's words,
never a name the extractor chose.

Once the extractor and every process it started have ended, the runner reads the
file: a regular file (never a link), at most `maxBytes`, exactly one JSON
document. An extractor that exits 0 must have published an extraction; one that
exits nonzero never has its extraction accepted, though its failure report is
read as one. Nothing is read from one the runner stopped (a timeout, a
cancellation, too much memory): it published nothing it finished. Each of these
fails the run, saying which:

- it exited without publishing a result (exit 0, an empty stdout, no file);
- it left an incomplete result (`<file>.tmp` was never renamed);
- the result is a link, or not a regular file;
- the result exceeds `execution.maxOutputBytes` (and how many bytes it is);
- the result is truncated or invalid JSON at byte N.

An extractor that publishes nothing is read from stdout exactly as before: one
JSON document and nothing else, so anything else printed there breaks it. That
lets an older extractor, or one that doesn't read `result`, keep working within
protocol version 0, and that fallback is removed before 1.0.

## Conformance

The `result` family of the [SDK conformance suite](extractors.md#conformance)
holds every SDK to this: a request naming a result file, and an extractor that
prints to stdout before publishing, from a child process, after publishing and
before failing, and one whose extraction is over `maxBytes`. The driver answers
the exit status and stdout; the runner reads the file itself, which must hold
the document alone, while stdout holds only what was printed.
