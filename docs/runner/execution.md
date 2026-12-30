# Definitions and execution

## Projection definitions

Running `init` creates a new projection in `.github/projections` by default, as
a folder named for its ID holding its definition, `ID/projection.json` (see
[a projection's folder](../contracts/definitions.md#a-projections-folder)), or
you can pass `--definition-directory .projections` to use the alternative
location. Discovery reads each folder's `projection.json` from **both**
directories, sorts them by ID, and rejects a `projection.json` whose `id` isn't
its folder's name, duplicate IDs (even if the files are identical), symlinked
definitions or parent directories, and unknown configuration fields. For one
release it also reads `.json` files directly in either directory, the deprecated
flat layout, with a warning that names `projections migrate`; an ID defined in
both layouts is a duplicate. Deeper directories are never searched for
definitions. Projection IDs and renderer names must be filename-safe, while
entity IDs can be any valid Unicode string allowed by the engine.

When a repository has no definitions of its own, Projections falls back to the
built-in default `workspace-dependencies` with a root `package.json`; otherwise
there are no projections. Once you add your own definitions, the default no
longer appears in listings, though you can still target it explicitly by ID
(`show -p workspace-dependencies`) unless one of your definitions reuses that
ID.

### Nested projects

Definitions belong to a project, which defaults to the repository root. Any
subdirectory inside the repository that has its own `.github/projections` or
`.projections` folder is also treated as a project, making it easy for each
package in a monorepo to maintain its own projections:

- When you run a command inside that directory (or point `-C` at it),
  Projections walks up to the repository root and uses the nearest directory
  containing definitions as the active project. Only that project's definitions
  are discovered—the root's and other projects' definitions are ignored.
- You can pass `--root DIR` (relative to the `-C` directory) to pick a project
  explicitly, even if it doesn't have definitions yet.
- Each project owns its own `.projections-bookmarks.json` and
  `environment.json`, and `init` and `adopt` write into it. Likewise, `explore`
  only inspects that project's files. In CI, set the Action's
  `working-directory` to target it
  ([Add Projections to CI](../setup/ci.md#where-it-goes)).
- Every path inside a definition—extractor commands and `sources`, comparator
  files, renderer bundles, `execution.scope`, and inputs—is resolved relative to
  the project, and extractors run with the project as their working directory
  (`.github/projections/x/extract.mjs`, not
  `packages/app/.github/projections/x/extract.mjs`). Built-in extractors treat
  the project as their root too, keeping paths and entity IDs relative to it.
  The request reports the project path in
  [`repository.project`](../contracts/extractors.md), relative to
  `repository.root`.

Because paths are project-relative, a definition moves cleanly with its project.
A directory that lives as a nested project in a monorepo can be published as its
own standalone repository (or exported via `git archive HEAD:packages/app`) and
the exact same definition keeps working—something repository-root paths couldn't
do. Paths are resolved lexically against the project, so a path may climb upward
with leading `../` segments, but never outside the repository; any path that
escapes the repository makes the definition invalid and names the offending
field.

By default, a nested project's [scope](#scopes) is its own directory unless its
definition declares `execution.scope` or its built-in implies one. If an
extractor needs to read files outside the project—such as a shared folder or a
root lockfile—widen the scope explicitly using `.` for the project itself and
`../` for everything else:

```json
"execution": {"scope": [".", "../../package-lock.json", "../shared"]}
```

A scope path that resolves to the repository root (such as `..` from a top-level
project) covers the whole revision. The project path is also part of the
definition's identity: it feeds into `definitionDigest` and cache keys, and each
project has its own generation store, so definitions in `a/` and `b/` with
identical relative paths never collide.

## Exact source and explicit execution

Projections extracts each revision in the cheapest place that still guarantees
exact results (see the [local execution design](../design/local-execution.md)
for the rationale and benchmarks). Files are only copied to disk when a
toolchain needs a revision that isn't currently checked out:

<!-- prettier-ignore -->
| Revision | Extractor | Where it runs | `provenance.execution.source` |
|---|---|---|---|
| The working tree | Any | In place, in the checkout | `local-in-place` |
| A commit that is the checkout's `HEAD`, with no changes (with `--in-place`, with only untracked ones) | A toolchain or custom extractor | In place | `local-in-place` |
| Any commit | A built-in that only reads files (`access: files`, shown by `projections extractor view`) | Git objects, with nothing on disk | `local-git-objects` |
| Another commit | A custom extractor that only reads files (`extractor.access: files`) | A temporary copy, with nothing prepared | `local-materialized` |
| Another commit | A toolchain or custom extractor | A temporary copy | `local-materialized` |
| Any, with container isolation | Repository-owned commands | A temporary copy, mounted read-only | `local-materialized` |

Commit refs are resolved once to immutable Git object IDs. When reading from Git
objects directly (`ls-tree` and `cat-file`), Projections bypasses archive
attributes, `export-ignore`, `export-subst`, smudge filters, hooks, checkouts,
stashes, index rewrites, and branch switches. Temporary copies write the exact
blobs and executable bits. Internal relative symlinks are preserved, while
escaping or absolute symlinks and path traversal are rejected during copy; when
reading in place, the SDK reports symlinks as symlinks without following them,
and adapters guard their input paths against symlink traversal.

Like `git archive`, submodule gitlinks and other special entries (plus nested
repositories and special files in the working tree) are skipped, with up to 10
skipped paths listed in provenance `limitations` and comparison notices. If a
definition explicitly requires a skipped path—such as a declared source or
extractor program inside a submodule—extraction fails and names the submodule.
On Windows, symlinks are skipped the same way because creating them requires
Developer Mode or administrator rights; extractors that depend on symlinks
should run on Unix or inside a container. A runtime that can't read without
following links gets [a copy with no links in it](link-free.md).

File names follow the runner's platform. On macOS and Linux, any name Git can
track is written as is, including names with `:` or `\`. On Windows, Projections
skips names containing `<>:"|?*\` or control characters, names ending in a dot
or space, and reserved device names such as `NUL` or `COM1`. If a definition
explicitly requires one of those skipped names (a declared source or extractor
program), extraction fails and names the file. On a case-insensitive file system
(the default on macOS and Windows), two tracked paths that differ only in case
can't both be written out. Projections writes the first in byte order and skips
the second. Skipped paths are listed in provenance `limitations`, each with its
reason, and `projections doctor` warns about them ahead of time.

Skipping never applies to a path that would land outside the revision's
directory or inside `.git`. That covers empty or absolute paths, paths with `.`
or `..` segments, and `.git` (along with the names Windows treats as `.git`). On
Windows, it also covers a drive such as `C:` or a `\..\` segment. Git itself
refuses to check out these paths, so Projections refuses any revision that
contains one, and the error names the path.

For the working tree, Projections sees the same files Git does: tracked files as
they currently exist on disk, plus untracked non-ignored files, respecting
deletions. File-only built-ins see that exact set (the SDK refuses ignored
paths), so their extraction depends solely on the working tree's Git tree hash,
computed with a temporary index seeded from the real one (`git add -A`,
`git write-tree`) without touching your index or refs. Toolchain extractors
running in place can also read ignored files like installed dependencies and
build caches, just like tests do, so those caches persist across runs.

To catch concurrent edits during an in-place run, Projections records the
working tree's identity before and after execution; if the tree changed
mid-extraction, `provenance.execution.fidelity` is marked `stale` with a
matching limitation instead of pretending the result matches either state.
Working-tree extractions record their actual dirty flag and base commit, and
cannot be exported as clean immutable commit artifacts. Temporary copies are
always cleaned up on success, failure, and abort, and neither temporary paths
nor your checkout path are ever persisted in documents.

Every comparison applies **one** projection definition—and one version of its
component code—to both revisions. By default, that is the base (first)
revision's definition, matching pull request review so a change cannot reshape
how it is explained. Pass `--definition head` to use the head revision's
definition instead. If the chosen definition revision doesn't define the
projection, the CLI returns an explicit error suggesting an option that works:
`--definition` for the other revision if it defines the projection, or
`--definition-revision` pointing to the working tree (or `HEAD`). Without
`--definition` or `--definition-revision`, `compare` and `bookmark run` fall
back to the working tree's definition when neither revision defines the
projection (as right after `adopt`, before the definition is committed), with a
notice saying so. A definition either revision has is always read from that
revision, so a committed definition explains comparisons in CI as before.

Because the extractor program always comes from the definition revision,
relative `extractor.command` paths and the process working directory resolve in
the definition's project there, while `request.repository.root` points to the
directory holding the revision being examined (with the project at
`request.repository.project` inside it). Extractors must therefore read
repository files through `request.repository.root`. When a toolchain runs on a
temporary copy, it borrows installed dependencies from your checkout via
`request.repository.checkout`, and Node resolves its imports from your
checkout's installed packages, linked into the copy; there are no hidden fixture
inputs or automatic dependency repairs, and any installed-language executable
argv extractor works without an SDK.

One consequence is worth keeping in mind: **any file read relative to the
working directory or the extractor's own location comes from the definition
revision on both sides**, regardless of which revision is being examined. In
`compare HEAD~1..HEAD`, both sides would read `HEAD~1`'s copy and show no
change. Neither `determinism`, `execution.scope`, nor the cache can fix that,
because they describe the examined revision that such a read bypasses. Put the
extractor's own code and configuration in `sources` (so they are intentionally
read from the definition revision and included in its digest, with a notice when
the other revision changes them), and read all repository data through
`request.repository.root`. Running [`projections check`](commands.md) catches
this mistake by re-running custom extractors from a copy containing only the
definition's own files (definition directories, declared sources, and command
paths) while keeping the working tree at `root`, warning if the output differs
or fails.

Built-in extractors run under the exact same pipeline as custom ones. The runner
launches each as a subprocess of the CLI itself (`projections __extract <id>`),
passing the built-in definition's request on stdin under the same supervision,
environment allowlist, timeout, output limits, and trust rules, and then
decodes, normalizes, and records the result identically. Only the provenance
differs: it names the built-in, and built-ins that run no tools or repository
code need no trust. The CLI passes `--helpers` or `--cache-dir` so the
subprocess can locate its own helpers despite the restricted environment.
Container isolation remains limited to repository-owned extractor commands
because the container image doesn't include the Projections executable.

Every saved extraction records its definition and `definitionDigest`: the
SHA-256 of the RFC 8785 canonical definition, followed (for nested projects) by
its project directory, followed by the repository path and bytes of every file
under each declared `sources` path of the extractor and comparator (plus the
comparator file itself) from the definition revision in sorted order. The
renderer's `sources` aren't included: a renderer only draws extractions and
comparisons, so editing it, even while a comparison runs, never makes them
incomparable. Two extractions can be compared only if their digests match;
otherwise the error tells you whether the definition itself or its extractor's
or comparator's declared sources differ.

If the other revision defines the projection differently, the comparison still
runs and surfaces a **notice** explaining whether the other revision changed the
definition, changed its extractor's or comparator's declared sources, or doesn't
define the projection, and suggesting `--definition head` (or `base`) to run
that revision's code. Text output prints notices ahead of the steps, and
comparison documents include them in `notices`.

### Comparators

Comparisons are produced by the projection's comparator. The built-in default
comparator is a WebAssembly module embedded in the CLI
(`default-comparator.wasm`) that runs in the same sandbox as custom comparator
files; it is identified by its module digest (`comparator.id` `default`), and
its options are validated by running it. A definition can configure the default
comparator directly:

```json
"comparator": {"options": {"order": {"by": "dependents", "direction": "descending"}}}
```

Or it can point to a custom comparator file—the only supported kind of custom
comparator—which is a YAML file (`comparator.yaml` in the projection's folder,
or `<name>.comparator.yaml`) defining identity passes, classifications, and step
orders in CEL (see [Custom comparators](../guides/comparators.md)). Reference it
either as a bare path or as `{file, sources?, options?}`:

```json
"comparator": ".github/projections/dependencies/comparator.yaml"
"comparator": {"file": ".github/projections/dependencies/comparator.yaml", "options": {"priority": ["package:core"]}}
```

A string or an object containing `file` selects a custom comparator; an object
without `file` configures the default comparator. Using the removed
`comparator.rules` key or a filename other than `comparator.yaml` or one ending
in `.comparator.yaml` (or their `.yml` forms) is rejected with migration
instructions.

The runner reads the comparator file from the definition revision (it must be a
regular file, not behind a symlink, and at most 64 MiB) and executes it inside
the embedded `rules.wasm` interpreter running on `wasmi`. The interpreter
validates the file (reporting every issue with its YAML line and column),
computes the default baseline, and applies the rules within a fuel budget, a 256
MiB memory cap, 32 MiB input/output caps (each grown in proportion for larger
extractions, up to a 320 MiB input and 4 GiB of memory), and the comparator's
deterministic cost budget. Any invalid file, exhausted budget, failed check or
expression, or Engine validation failure produces an explicit error—the baseline
is never silently substituted.

Each comparison records
`comparator: {id: <comparator file path>, digest: <comparator digest>}`, where
the digest reflects the file's semantics (ignoring comments and formatting) and
the interpreter language (see
[comparator files](../contracts/comparisons.md#comparator-files)). Because
comparators have no access to files, the network, the clock, or randomness,
running them never requires `--trust`.

When comparing saved extractions that use a custom comparator, supply the
comparator file from the definition revision with `--comparator FILE`. To try a
comparator file (named `comparator.yaml` or `<name>.comparator.yaml`) on
extractions whose definition uses the default comparator, pass it the same way:
it applies in the default comparator's place, the comparison records it by its
file name, and a notice says so. Running `validate --comparator FILE`
re-executes the comparator and checks for an identical result; without that
flag, `validate` and the Inspector still verify a saved custom comparison
against both extractions through the Engine (ensuring it cannot hide or invent
changes), though they cannot reproduce its ordering and summaries.

Passing `--trust` explicitly authorizes local execution of the projection's
extractor—and any code or subprocesses it runs—on **both revisions**. Without
it, custom argv extractors and tool-executing adapters fail before running,
reporting `TRUST_REQUIRED` in batch and Inspector results (a definition file
that isn't valid reports `INVALID_DEFINITION`, other runner failures
`RUNNER_ERROR`). Parser-only built-ins can read repository data without trust.
`--trust` also authorizes the projection's custom renderer, which is repository
code too; see [Trust](../contracts.md#trust) for the full policy and the
self-navigation threat it mitigates. Declarations like `network: false` or
`hermetic` are metadata, not sandboxes, and normal local runs honestly report
`local` provenance rather than claiming a hermetic environment.

The runner copies environment variables from the invocation environment rather
than mutating `process.env`. Both built-in and custom extractors receive only
`PATH`, Windows `SystemRoot` and Windows' other machine-wide locations and
settings (`ProgramFiles`, `ProgramData` and the like; see
[the extractor's environment](../contracts/extractor-environment.md)),
deterministic locale and timezone settings, a private temporary directory the
runner removes when they end (`TMPDIR`, `TMP` and `TEMP`), on Windows empty
stand-ins for `APPDATA` and `LOCALAPPDATA` inside it unless the definition
grants the real ones, Projections' own Go build cache (`GOCACHE`) and module
cache (`GOMODCACHE`), a Cargo target directory (`CARGO_TARGET_DIR`) for the
projection and the places it builds from, or a private one for a temporary copy
(see [toolchain caches](caches.md#toolchain-caches)), and variables explicitly
listed in `execution.environment` (see
[the extractor's environment](../contracts/extractor-environment.md)). A custom
extractor also gets its projection's own cache directory, kept across runs and
revisions for what it builds and downloads, in `PROJECTIONS_EXTRACTOR_CACHE` and
the request's `cache.directory` (see
[extractor caches](caches.md#extractor-caches)). `HOME`, tokens, proxies, loader
hooks, and other ambient variables are never forwarded automatically. If a
built-in extractor needs user caches or tool configuration—such as Go's module
cache, the NuGet packages folder, or a JDK via `JAVA_HOME`—the definition must
grant those variable names explicitly. The definitions `projections adopt` and
`projections init` write for a built-in that runs a toolchain (Cargo, Go, a JDK
or `dotnet`), and for a Go starter, already grant the variables that locate it,
and `projections doctor` names any such variable your shell sets that a
definition doesn't grant. Allowlisted values are never written to provenance,
cache keys, or manifests, though extractors should still avoid printing secrets
since stdout becomes extraction data and raw stderr is shown in local errors and
the Inspector. Django `inputs.env` is rejected in favor of the per-invocation
environment plus allowlist.

Extractors have a size limit and a timeout (up to an hour, `execution.timeoutMs`
3600000). Stdout, the extraction, may be 64 MiB and hold 50,000 entities unless
the definition raises `execution.maxOutputBytes` (up to 128 MiB) or
`execution.maxEntities` (up to 250,000); see
[extraction size](#extraction-size). Stderr has no limit. A custom extractor
gets 30 seconds by default. Each built-in extractor declares its own default in
the extractor catalog: 30 seconds for one that reads files, and three to five
minutes for one that runs a toolchain (a compiler, a build, a package manager or
a cloud CLI), enough for a first run on a cold cache;
[the extractor reference](../reference/extractors.md) lists each.
`projections doctor` and `projections explore` show the timeout that applies,
and a definition's `execution.timeoutMs` always takes precedence. Because the
timeout covers the extractor and every tool it spawns, built-in extractors that
invoke a build (.NET, Go) or run the TypeScript compiler on a large codebase
typically need a higher `execution.timeoutMs`—and declaring a scope helps keep
them fast by limiting what they read. If an extractor times out, the error names
`execution.timeoutMs`, after what fetches a
[partial clone](#partial-and-shallow-clones)'s files at once.

Executables are always spawned directly without a shell. Timeouts, aborts,
output overflows, missing tools, nonzero exit codes, invalid UTF-8, JSON, or
extractions, and cleanup failures all surface as explicit errors. When a run
finishes, fails, or is cancelled, the runner terminates the extractor and all of
its descendant processes together: on Unix by freezing and killing its process
group, and on Windows by starting it suspended inside a kill-on-close,
no-breakaway Job Object that is terminated until empty (and automatically kills
the tree if the CLI exits abruptly). Ctrl+C, Ctrl+Break, and console close
cancel cleanly just like SIGINT and SIGTERM.

Temporary copies are capped at 50,000 files and 256 MiB (override the byte limit
with `PROJECTIONS_MAX_COPY_BYTES`; no setting raises the file limit) with no
truncation-to-success. If a revision exceeds that cap, the runner copies only
the definition's scope plus its own files (definition directories, declared
sources, and command paths) when a scope is declared and records that in
provenance; without a scope, the run fails and names `execution.scope`.
Revisions read in place or from Git objects have no copy cap.

## Partial and shallow clones

A partial clone (`git clone --filter=blob:none`, as some tools and CI checkouts
make) has every commit but not every file: Git fetches each file it doesn't have
from the remote when something reads it, one request at a time. Before an
extractor reads a commit from Git objects, and before the runner copies a commit
out (for a fresh workspace or a container), the runner fetches the files the
commit holds within the definition's scope that the clone lacks, in one request,
and that time doesn't count against the extractor's timeout. If that fetch
fails, each file is still fetched as it's read. A tool that reads other files,
or reads them another way, still fetches them one at a time, within its timeout.

When an extractor in a partial clone times out, or fails because Git couldn't
fetch a file, the error says the clone is partial and how to fetch everything at
once, before suggesting a longer `execution.timeoutMs`: `git backfill` (Git 2.49
or later) fetches the files of the history `HEAD` reaches in batches;
`git fetch --refetch --no-filter origin` fetches everything once; or clone again
without `--filter`. Raising `execution.timeoutMs` in a committed definition
works around one slow clone but changes the definition for everyone, so prefer
fetching. `projections doctor` reports a partial clone, and
`projections explore` says so before it sweeps.

A shallow clone (`--depth`) has every file of the commits it has, but its
history stops early: `explore` sweeps and comparisons can't reach commits before
it. `projections doctor` and `explore` say so; `git fetch --unshallow` fetches
the rest.

## Extraction size

One extraction's size bounds the memory the CLI, the comparator and a viewer
spend on it, so each has a limit that its definition may raise:

| Setting                    | Default               | At most             |
| -------------------------- | --------------------- | ------------------- |
| `execution.maxOutputBytes` | 67108864 (64 MiB)     | 134217728 (128 MiB) |
| `execution.maxEntities`    | 50000                 | 250000              |
| Relationships              | 500,000, not settable | 500,000             |

```json
{"execution": {"maxOutputBytes": 100000000, "maxEntities": 120000}}
```

An extraction over a limit fails with an error naming its setting and the value
it needed, such as `set execution.maxEntities to at least 60123`, and
`projections doctor` warns about a projection whose latest extraction on this
machine came within 80% of one. Past the ceilings, narrow what the projection
extracts (its inputs or `execution.scope`) or split it into several projections.
`execution.maxOutputBytes` also bounds what each tool a built-in extractor runs
writes to stdout, such as the Go helper of `go-public-api`: a tool over it fails
with the same advice rather than as a missing tool. Larger extractions cost
memory: the CLI uses roughly 20 to 60 times an extraction's size while it
extracts and compares, more for many small entities than for a few large ones
(about 700 MB to compare two 9 MiB extractions of 50,000 entities each). The
graph renderers draw at most 500 entities at once and fold the rest, so drawing
a large graph costs little more than drawing a small one.

## Extractor memory

A built-in extractor runs as its own process, and that process may hold at most
4 GiB of memory by default; `PROJECTIONS_EXTRACTOR_MEMORY_BYTES` sets another
ceiling, in bytes, for every built-in on this machine. The runner measures the
process as it runs (its physical footprint on macOS, its resident set on Linux,
its private bytes on Windows) and stops it as soon as it holds more. The
extraction fails, naming the extractor, the ceiling and how to raise it, and the
rest of the run continues as it does after any extraction that fails. The
default is about 100 times the largest any built-in holds on its test fixtures
(39 MiB, `code-statistics`), with room for large repositories, and below what a
CI runner or a laptop has, so a runaway extraction fails rather than the
machine.

The ceiling counts only that process, never the tools it starts, such as the Go,
.NET or Node helpers some built-ins run, which their timeout bounds instead. A
custom extractor isn't measured: it relies on its own limits.

What an extractor writes to stderr never fails it, however long. The runner
keeps the last 1 MiB, which errors show, and writes all of it to a log under the
per-user cache's `logs/` directory, which keeps the latest 32 logs and none
older than 14 days; an error names the log. Outside CI, a failed extraction's
whole error, its stderr with URL credentials removed, is a log of its own there
too, which the failure names
([the failure's log](../contracts/extractor-failure-log.md)).

## Scopes

By default, an extraction depends on the entire revision—or, for a
[nested project](#nested-projects), on the project's own directory—which is
always safe. To narrow that dependency set, declare `execution.scope` with
project-relative files, directories and globs (`.` means the project itself, and
`../` widens a nested project's scope beyond it):

```json
"execution": {"scope": ["api", "package.json", "adapters/*/package.json", "**/build.gradle.kts"]}
```

A glob (`*` within a path segment, `**` across them) names what it matches in
each revision: the runner resolves it against that revision's own files, so a
matching file or directory added later is in scope, and everything below names
those paths (`repository.scope`, a sparse workspace, `check`'s copy and the
cache key), whichever SDK an extractor bundles. A directory a glob matches holds
everything in it, as `packages/features/**/tasker/trigger` does. A glob that
matches nothing reads nothing. Alternatives (`{a,b}`) may nest 124 deep: the
runner refuses a definition whose glob nests them deeper, and an SDK given one
in `repository.declaredScope` matches it only as the path it names.

A few built-ins infer a default scope from their inputs: `github-actions-jobs`
scopes to its `workflowPath`, `prisma-schema` to the `schema`, `schemas`, or
`snapshot` it names, `jpa-schema` to the files and folders `sources` names (not
globs) or its `snapshot`, and `nuget-dependencies` to its `assetsPaths`. An
explicit `execution.scope` always overrides the inferred one.

Scopes are enforced wherever the runner mediates reads, and trusted only when
enforced or verified:

- **Reads through the extractor SDK** (both Git objects and in-place runs) hide
  files outside the scope and fail loudly if an extractor tries to read one
  (`read …, outside its declared scope`). The request also passes the resolved
  repository-relative scope as `repository.scope` and, when it has globs, the
  scope as declared as `repository.declaredScope`, which subject anchors are
  checked against too.
- **Workspaces** using the `sparse` strategy check out only the declared scope.
- **`projections check`** re-extracts the working tree from a copy containing
  only the scope and compares the results. If they match, the scope is recorded
  as verified for that definition digest in `scopes/<repository>.json` inside
  the per-user cache; if they differ, it warns and lists what changed so you
  know the extractor read outside its scope. The copy borrows your installed
  packages; when one of them links to the repository's own source outside the
  scope and the extractor's own code (an npm workspace package), the scoped run
  could read that source from your working tree, so `check` warns and names the
  package rather than verifying the scope, and drops any earlier verification.
  Its "Reads through repository.root" step warns the same way when such a
  package is outside the extractor's own code and that code (with what its
  command evaluates or preloads) imports it, or a package it imports depends on
  it; executables count when it names `npx`, `yarn` or `.bin`. What it can't
  read (`import(name)`, `require.resolve`, a shell, a path through
  `node_modules`, Node run another way) counts every such package. CI runs it.

When a scope is enforced (a built-in reading through the SDK) or verified, the
[extraction cache](caches.md#extraction-cache) keys the extraction by the
scope's Git objects instead of the full tree, so edits outside the scope still
hit the cache; otherwise any edit is a cache miss. The applied scope is recorded
in `provenance.execution.scope`, and `GET /api/identity` exposes `scope`,
`scopedTree`, and `scopeVerified`. Toolchain extractors running in place or in a
full workspace are not yet confined at the OS process level—enforcing that with
a macOS sandbox profile or Linux Landlock remains future work.

## Build outputs

An extractor reads the files a revision tracks. Some projections need files an
earlier build step produces instead: data tables an OpenRewrite run exported, a
SCIP index, a test or coverage report. Git usually ignores those, and committing
them means they churn on every run and go stale. Declare them in
`execution.buildOutputs` instead, as globs relative to the project:

```json
"execution": {"buildOutputs": ["target/rewrite/datatables/**/*.csv"]}
```

Where the runner reads them depends on where the revision is:

- **In place** (the working tree, or a commit that is the clean checkout's
  `HEAD`, as in a CI job), it reads them from disk even when Git ignores them. A
  built-in that only reads files would read a commit from Git objects; with
  build outputs declared, it reads the checkout in place instead whenever it
  can. Build output Git doesn't ignore counts as an untracked file, which keeps
  a commit out of place unless you pass `--in-place` (the GitHub Action does).
- **In a workspace or temporary copy**, it reads them only when the
  environment's [prepare steps](environments.md) ran there, since those are the
  only way they could belong to that revision.
- **From Git objects**, they don't exist.

Each glob must match at least one file. When one doesn't, or the revision isn't
on disk where they could be, the extractor doesn't run and the extraction fails
with `BUILD_OUTPUTS_UNAVAILABLE`, naming the globs. An extraction without its
inputs would describe a revision that never existed, so it's reported as
unavailable rather than as an empty projection. In CI, the GitHub Action reports
a projection whose build outputs the job didn't produce as
[not produced](../setup/ci.md#not-produced) rather than failing. Locally,
`--remote` reuses the extraction a commit's CI run made in place, and says when
CI hasn't produced it.

In place, the files must also be the checkout's own. Git leaves ignored files
alone when it checks out another commit, so build output written before then was
produced from another revision's files: tables built at a pull request's head,
say, still on disk after checking out its base, or built from changes a hard
reset then discarded. When a move of `HEAD` since the newest file the globs
match was written replaced tracked files, the extraction fails, naming the file
and the move, instead of reading them as this revision's. A move is a checkout,
switch, reset, merge, rebase or pull in `HEAD`'s reflog, and it replaced files
when it wrote a tracked file, or removed one the commit it left tracks (Git
changes the files just before it records the move). A commit records the working
tree rather than replacing it, and a new branch where `HEAD` is, or a soft
reset, writes no file, so none of those count. Run the step that produces them
again, and extract after it.

The files a run reads go to the extractor in `repository.buildOutputs`, and the
SDKs list them with the revision's other files. They're recorded, with their
SHA-256 digests, in `provenance.execution.buildOutputs`, so the extraction says
what it read beyond the examined tree. If they change while the extractor runs
(the globs match other files, or the same files hold other bytes), the
extraction is labelled `stale`. Because the tree doesn't identify them,
extractions that read build outputs aren't kept in the local extraction cache,
and the Inspector and VS Code watch the files they match: rebuilding, adding or
removing one makes a result that read them in place out of date.

Build outputs are untrusted data, like the repository's tracked files: reading
one runs nothing, so declaring them doesn't change what needs `--trust`. They
stay inside the project (no `..` segments), symbolic links are neither matched
nor followed, and with an `execution.scope` they must be inside it too.
