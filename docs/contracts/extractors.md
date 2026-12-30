# Extractor request and execution

Every extractor is a process of its own: it reads one JSON request on stdin,
[publishes](extractor-result.md) one JSON extraction, and logs to stderr.
Repository URLs are inert: nothing fetches, opens or links them.

```json
{
  "protocolVersion": 0,
  "projection": {"id": "dependencies", "definition": {}},
  "repository": {
    "mode": "in-place",
    "root": "/abs/path",
    "project": "packages/app",
    "revision": {"kind": "commit", "ref": "<sha>", "commit": "<sha>", "dirty": false},
    "checkout": "/abs/path"
  },
  "capabilities": {"trusted": true, "network": false}
}
```

`capabilities.trusted` is `--trust`. `capabilities.network` says whether the
extractor may use the network: true when its definition says so
(`"execution": {"network": true}`) or a built-in declares a need for its inputs,
and the run isn't offline ([network use](../runner/network.md)). An extractor
whose tools have an offline mode runs them in it when it is false.

An optional field extends the request when a projection uses generated values:

- `generations` points to the runner's generation store snapshot,
  `{"file": "/abs/path/generations.jsonl"}`—a read-only JSON Lines file of
  `{"path", "basis", "value"}` entries recording previously generated values for
  a declared path pattern and [basis digest](extractions.md#generated-values).
  An extractor that produces generated values should reuse any matching entry,
  while still working cleanly when `generations` is absent (such as on a first
  run or with `--regenerate`).

The request carries no other extraction: an extractor never receives another
extractor's output. To build on a built-in, compose its library's stages within
your own extractor
([Add your own stages on top](../guides/write-an-extractor.md#7-add-your-own-stages-on-top));
[extractor composition](../design/extractor-composition.md) explains why the
request's former `upstream` field was removed.

`repository.mode` tells the extractor how the runner is exposing the examined
revision (see [why](../design/local-execution.md)):

<!-- prettier-ignore -->
| Mode | `root` | The revision's files | When |
|---|---|---|---|
| `in-place` | The user's checkout | What Git lists there: tracked files and untracked ones it doesn't ignore | The working tree, and a commit that is the checkout's clean `HEAD` (when a trusted run's prepare steps are current in the working tree) |
| `materialized` | A temporary copy | Everything under `root` | A toolchain on another commit, a custom extractor declaring `access: files` on another commit, and container isolation |
| `git-objects` | Absent | The Git tree named by `repository.git` (`directory`, `tree`) | A built-in that declares `access: files`, on a commit |

Extractors read the examined revision from `repository.root`—or, when using the
SDK, through the context (`files`, `entry`, `read_source`), which handles every
mode transparently. **An extractor must behave correctly in place.** In
`in-place` mode, `root` is the user's live checkout and may contain ignored
files (installed dependencies, build artifacts, editor files) that are not part
of the revision. In a workspace or temporary copy, the environment's
[prepare steps](../runner/environments.md) may also have installed dependencies
and generated files under `root` before the extractor ran. List the revision's
files through the SDK or the helpers' `request.files()`, which read
`repository.files` (below) and handle every mode. Otherwise, read the list that
`repository.files.file` names; only for a request without one, list them the way
Git does (`git ls-files --cached --others --exclude-standard`) in `in-place` and
`workspace` mode, and walk `root` in `materialized` mode, whose copy has no
`.git`. Never write into `root` except to ignored scratch or build directories.

The process working directory is always the definition's project in the revision
that supplied the projection definition, so relative command paths in
`extractor.command` execute the definition's version of the extractor. During a
comparison, the definition's revision and the examined revision differ on at
least one side, so **never read the examined revision relative to the working
directory or the extractor's own location**—if you do, both sides read the same
revision and the comparison shows no change. Code or configuration files the
extractor needs from its own revision belong in `sources`, which come from the
definition's revision by design. `projections check` warns if an extractor reads
anything else beside itself.

`repository.project` names the definition's
[project](../runner/execution.md#nested-projects)—the directory holding
`.github/projections` or `.projections`—relative to `root` (and to the Git tree
in `git-objects` mode), using `/` separators. It is empty for the repository
root and something like `packages/app` for a nested project. Because every path
in a definition (`sources`, `extractor.command`, `inputs`) is project-relative,
read the project's files under `root` joined with `project` (such as
`path.join(root, project)` in Node) and report evidence paths relative to the
project too. Built-in extractors using the SDK see the project directly as their
root: `Context::root` returns the project directory, `Context::files` lists
files relative to it, and reads accept project-relative paths (with `../`
reaching outside the project where scope permits). `repository.scope` remains
repository-relative, with its globs resolved to what they match here;
`repository.declaredScope` holds a scope with globs as declared. The runner
always includes `project`; if absent, treat it as the repository root.

Submodules and other special Git entries are omitted from examined revisions,
matching `git archive`, and the runner logs any skipped paths in the saved
extraction's `limitations`. For links, see [`linkFree`](../runner/link-free.md).

`repository.buildOutputs` lists, repository-relative, the files under `root`
that the definition's
[`execution.buildOutputs`](../runner/execution.md#build-outputs) matched: build
output the revision doesn't track, which Git may ignore. It's present only when
the definition declares some, and never in `git-objects` mode. Treat these files
as part of the revision: the SDKs' file listings (`Context::files`,
`request.files()`) include them. An extractor that lists files with
`git ls-files` itself should add them.

`repository.files.file` names a read-only JSON file holding the examined
revision's own files: an array of repository-relative, `/`-separated paths in
byte order. They're what Git lists for the revision (a commit's tree; in the
working tree, tracked files and untracked ones Git doesn't ignore), and the
runner lists them before any prepare step runs, so installed dependencies and
generated files are never among them, and the list is the same whether the
revision is read in place, in a workspace or in a temporary copy. The SDKs'
`Context::files` and `request.files()` list these, with
`repository.buildOutputs`, within `repository.scope`. Files a prepare step left
under `root` stay there to read by path (a TypeScript program resolving
`node_modules`, for example), but they're not part of the revision; generated
files an extractor should treat as input reach it only as
[build outputs](../runner/execution.md#build-outputs). The runner gives
`repository.files` whenever the revision is on disk; it's absent in
`git-objects` mode, where the Git tree is the list.

`repository.checkout` points to where the repository's dependencies
(`node_modules`, a virtual environment) and toolchain configuration are
installed for the run—for a nested project, inside its `project` directory
there, which `Context::checkout` returns. In `in-place` mode it is `root`
itself; in `materialized` mode it points to the user's checkout when a temporary
copy borrows its installed dependencies so one installation can analyze every
compared revision, just like a toolchain on `PATH`. A copy that borrows them
links the user's installed packages into it, beside its files (a workspace
package to the copy's own source), so Node resolves an extractor's imports, and
those of the project's modules it loads from `root`, as it would in place. Treat
it as read-only: extractors must not write to it. Container isolation and
`git-objects` mode omit `repository.checkout`.

A built-in extractor that only reads files through the SDK declares
`access: files` in its descriptor. The runner can then serve it directly from
Git objects, where `Context::root` is unavailable (calling it panics and names
the extractor). The TypeScript, Python and Go SDKs read such a commit too:
`request.files()` lists its tree, and their file reads (`request.readText()`,
`request.read_text()`, `Request.ReadText`) read its blobs. All other extractors
use `access: checkout`. A custom extractor's definition can declare
`extractor.access: "files"` too: it then runs in place or in a temporary copy of
another commit, never in a workspace, and nothing prepares it, so
`repository.checkout` is absent. The copy still links the user's installed
packages for the extractor's own imports.

**Breaking changes in v0** (before any public deployment): `repository.mode` is
now required; `repository.root` is omitted in `git-objects` mode; the working
tree and a clean `HEAD` are no longer copied, meaning `root` can be the user's
checkout with ignored files present; `repository.checkout` now indicates where
dependencies are installed for the run rather than always pointing to the user's
checkout; saved extractions add an optional `provenance.execution` block
(covered in the saved documents contract); definitions add
`execution.determinism` and `execution.scope`; built-in extractor descriptors
add `access` and `determinism`; and requests add `repository.project`.
Definition paths are now relative to the definition's project rather than the
repository root, extractors run from the project directory, and built-in
extractors see the project as their root (unchanged for root-level definitions,
which was the only option before nested projects).

## Process

The runner gives the extractor process a minimal, explicit environment, which
[the extractor's environment](extractor-environment.md) lists: what it needs to
find and run programs, a private temporary directory, the toolchain caches
Projections keeps and the variables its definition grants.

For custom extractors, `PYTHONPATH` starts with a directory the runner unpacks
into its per-user cache, followed by the runner's own `PYTHONPATH` if
`execution.environment` includes it. That directory holds a copy of the Python
extractor SDK, the `projections` module, and a `sitecustomize.py` that Python
runs as it starts, so a Python extractor can read requests and emit extractions
without hand-writing JSON or installing packages:
`from projections import request, result`, then
`result(entities=..., relationships=...)` (see
[first extractor](../guides/first-extractor.md#1-write-the-program)). The SDK
the extractor's environment installed (`githubnext-projections`, the version it
pins, in a virtual environment or on the passed-through `PYTHONPATH`) always
comes first; only when nothing on `sys.path` provides `projections` as a module
or a regular package does the bundled copy load (an installed one that fails to
import fails as it would without the runner). As such an extractor exits, the
bundled copy writes a warning that it ran as the last line of stderr, and the
runner keeps it among the extraction's limitations, since the project didn't
choose that version. Python run with `-S` or `-I` skips `sitecustomize.py`, and
so the fallback. You can run `projections __python-path` to print that directory
when testing an extractor manually. Built-in extractors do not receive it, and
the underlying protocol remains plain JSON over stdin and stdout so any language
works directly.

Custom extractors whose program is the bare name `node` get the same helpers for
JavaScript and TypeScript. Before the command's own arguments, the runner
prepends `--require` pointing to a preload script unpacked into its cache (and
when the command enables Node's permission model with `--permission`, grants
read access to that directory; before Node 22.15 the hook also requires
`--allow-worker`, otherwise the import resolves normally). The preload registers
a resolve hook for a single specifier, `@githubnext/projections-sdk/extractor`,
leaving every other import untouched. The SDK the extractor's project installed,
the version its lockfile pins, always comes first; only when the project has no
such package does the hook load the module bundled with the runner (an installed
one that doesn't resolve, such as an unbuilt one, fails as it would without the
runner). Because ES modules don't search `NODE_PATH`, extractors in `.mjs`,
`.js`, or `.ts` can then import `{request, result}` without installing anything.
As such an extractor exits, the bundled module writes a warning that it ran as
the last line of stderr, and the runner keeps it among the extraction's
limitations, since the project didn't choose that version. Installing
`@githubnext/projections-sdk` pins the version the extractor runs with, adds its
TypeScript types and lets other runners such as `npx tsx` import it. Run
`projections __node-require` to print the preload script's path when running an
extractor by hand. Both the Python and Node modules share the same behavior and
error messages, enforced by `packages/schemas/fixtures/sdk/protocol.json`. The
[Go extractor SDK](../../packages/extractors/sdk-go/README.md), a Go module an
extractor depends on rather than one the runner injects, runs the same cases.

How the runner finds a command's program, a bare `python3` or `python` and any
other name with or without `--trust` included, is in
[how the runner finds a command's program](../runner/program-search.md).

Extractors may spawn child tools such as a language compiler. Those children
remain under the extractor's supervision—a single process group on Unix or a Job
Object on Windows—so the runner can terminate the whole tree cleanly when the
extractor exits, fails, times out, or is cancelled. Do not detach child
processes (for example with `setsid`). The timeout covers both the extractor and
every tool it invokes. Pass child tools only the environment they need, and
forward any diagnostic output you want surfaced to the extractor's stderr.

The runner executes argv directly without a shell, and historical extractions
always run against the exact selected Git revision. The default timeout is 30
seconds (up to a maximum of an hour, 3600000 ms). The extraction is capped at 64
MiB and 50,000 entities by default; a definition raises them with
`execution.maxOutputBytes` (up to 128 MiB) and `execution.maxEntities` (up to
250,000), and an extraction over either fails with an error naming the setting
and the value it needs. A tool run through an SDK's tool runner (an argument
list, never a shell) is held to the same `execution.maxOutputBytes` on its
stdout, and one over it fails with that advice. Stderr is never a failure,
however long: the runner keeps its last 1 MiB for diagnostics and writes all of
it to a log in the per-user cache (`logs/`, which keeps the latest 32 logs, none
older than 14 days), which the error names. On timeout, cancellation, missing
tools, invalid output, or partial extraction, fail explicitly with a nonzero
exit status and a clear message on stderr—never recover by emitting a
valid-looking empty extraction.

## Failures and warnings

An extractor knows which of its tool's diagnostics is the failure; TypeScript,
Roslyn and Go each nest or repeat theirs differently. So rather than leave the
runner to pick a line of stderr, an extractor that understood why it failed
reports it: it publishes a failure report instead, and exits nonzero.

```json
{"protocolVersion": 0,
 "failure": {"summary": "TypeScript reported 3 errors in the sources the public API reads",
             "first": {"message": "Object literal may only specify known properties …",
                       "path": "src/plugins/build.ts", "line": 924, "code": "TS2353"}},
 "warnings": [{"message": "Slow to read"}]}
```

`summary` says what went wrong in one line, in the extractor's own words, and
`first` is the first error it found: a `message` and, where known, its `path`
(relative to the project, `/`-separated), `line` and `column` (from 1) and the
tool's `code`. Write the whole explanation to stderr as before; the runner keeps
it in the run's log.

A failure is said two ways. Where others read it (a batch, a CI artifact's
manifest, a pull request comment, a job summary, annotations, SARIF), the
runner's diagnostic is its envelope: the summary and the first error's location
and code, never `first.message` or a line of stderr, then what only the runner
knows (below), and it always ends by saying where the whole error is. In CI
that's the run's log, linked when CI says where it is
(`… First: src/plugins/build.ts:924 TS2353. The whole error is in the run's log (https://github.com/…/actions/runs/…/attempts/1).`,
else `… The whole error is in the run's log.`). Outside CI it's a file the CLI
writes for each failed extraction
(`… The whole error is in ~/Library/Caches/projections/logs/2026-12-20T10-49-59Z-api-typescript-public-api.log`;
see [the failure's log](#the-failures-log)). A summary past 500 characters is
cut there, never the location, the code or where the whole error is. A tool's
message can quote whatever the tool read, a credential in a connection string or
a value a running application took from its configuration, so it stays in the
run's log: the terminal, or the CI job's log, where a batch writes each failure
in full, URL credentials removed: its reason, then what its process wrote to
stderr as the runner kept it (its last 1 MiB), so a diagnosis an extractor only
printed is there too. In a GitHub Actions job, workflow commands are stopped
around it, so no line of it becomes an annotation. So write `summary` yourself,
from your own vocabulary, and never put a tool's or an application's text in it;
that text belongs in `first.message` or on stderr. Both forms add what only the
runner knows: what the run borrowed, such as the working tree's installed
packages for a commit whose lockfiles differ, and, where it applies, every
workspace strategy that can hold the commit.

### The failure's log

Outside CI, the CLI writes each failed extraction's whole error to a file only
you can read, and the failure names it: see
[the failure's log](extractor-failure-log.md).

An extractor that doesn't report one is said, where others read it, by how it
exited (`python3 exited with exit status: 1`), with a note that it didn't report
why, then where its whole error is, as any failure ends. **If you write a custom
extractor and want a pull request or a CI artifact to say why it failed, report
the failure with `fail` and a summary a person can act on, in your own words**
(`fail("No flags file at config/flags.yaml: add one or set inputs.path")`);
whatever you only print to stderr stays in the run's log. Put a tool's or an
application's own text in `first.message`, never in the summary. The run's log
names its stderr's line that says why: its first error line, else the first line
naming a file and line with a message (`src/a.ts:3: …`,
`App.cs(12,7): error CS0103: …`, never a warning), never just the last line when
one names a file. Every SDK reports any other error **in its own words**
([0034](../../.decisions/0034-failure-summaries-are-the-sdks-words.md)): the
stage, a failed tool's ending, else the error's type, never a message, led by
the `purpose` you gave its tool runner.

A warning is something about the revision that doesn't fail the extraction, such
as errors in files outside what it reads. It is a diagnostic like `first`,
written beside the extraction as one of its `warnings` (at most 20). The runner
takes them off before it reads the extraction and records each among the saved
extraction's limitations (`The extractor warned: …`). The SDKs do all of this:
`warn()` and `fail()` in TypeScript and Python (`fail()` writes the report and
exits), `Context::warn` and `fail` in Rust and `Request.Warn` and `Fail` in Go
(returned as the error, which `run`/`Run` writes as the report). Limitations are
shared wherever the extraction is, so a warning's message is the extractor's own
words: it says where the problem is with `path`, `line` and `code`, and never
quotes the sources or a tool's output, which can hold a credential. Those belong
on stderr, the run's log.

The protocol reserves the top-level names `failure` and `warnings` in what an
extractor writes: neither is a field of an extraction in any schema, and the
Engine rejects an extraction that has one, so a schema's own warnings or
failures go in `metadata` or an item's `data`. The runner parses the extractor's
stdout as JSON once, takes these from the parsed top-level object (whatever way
the key is spelled, `"warn\u0069ngs"` included), and gives the Engine the rest
as the extraction. A `failure` in the output of an extractor that exited
successfully is an error.

### Reading apart

An extractor whose input is too large to read at once can ask to be run again
reading it in parts: it fails with a report whose `first.code` is `retry-apart`.
The runner then runs it once more, with `PROJECTIONS_READ_APART=1` in its
environment and a fresh timeout of the same size (`execution.timeoutMs`), since
the first run spent its time finding it couldn't. Run so, it reads its parts one
at a time and announces each it begins on stderr (`Reading apart: <part>`), so a
run that still runs out of time says which part it was reading. A grouped
`typescript-public-api` whose packages run out of memory read together does
this. The Rust SDK's `apart` module has `retry_apart`, `reading_apart` and
`announce_part`.

## An absent subject

If what the projection describes doesn't exist at the revision, emit an absent
extraction instead of failing or returning a bare empty one. Examples: a
workflow the revision predates, or a manifest it removed. An absent extraction
has `presence: "absent"`, no items, and the missing path in `missingInputs` (see
[presence](extractions.md#presence)). A pull request that adds the subject then
compares an absent base with a present head and shows it as added.

The helpers do this for you. Check each anchor of the subject, a path or glob
that names it, with each SDK's subject check (Rust's `subject_exists` and
`subject_matches`; see [SDK consistency](#sdk-consistency) for the others). The
extraction is `absent`, with the anchors it lacks in `missingInputs`, when none
checked exists or the extractor reports `presence: "absent"`. Otherwise it's
`present`, and anchors checked beside one that exists (a fallback, say) aren't
missing: record a declared file lacking beside others as an auxiliary input
(Rust's `missing_input`). An extractor that finds no subject but returns items
fails, naming the anchors. A path, or a glob without a wildcard, outside the
declared scope is an error, not a missing anchor: its files aren't listed. An
anchor a scope glob holds (`repository.declaredScope`) is absent at a revision
without it, as is the directory a glob ending in `/**`, `/*` or `/**/*` names
before that ending (`notes/**` holds `notes`, not `notesx`). An anchor exists
when the revision's listing (`repository.files` and `repository.buildOutputs`)
holds it, not because a prepare step left it on disk; a wildcard glob is matched
within the scope's listing. Check auxiliary inputs, which leave the subject in
place, with Rust's `input_exists`: they never affect `presence`. With no anchor
checked, `presence` is unreported unless set: hosts read it as unknown.

## SDK consistency

Projections has an extractor SDK per language: TypeScript
(`@githubnext/projections-sdk/extractor`), Python (`githubnext-projections`, the
`projections` module, which the runner also bundles), Rust
(`projections-extractor-sdk`), Go (`packages/extractors/sdk-go`), C#
(`GitHubNext.Projections.Extractor`) and Java
(`com.githubnext.projections:projections-extractor`), and expects more. They
differ only where a language's idioms require it, so an extractor reads the same
in each. Names follow TypeScript's, in each language's case: Python and Rust use
snake_case, Go's exported names and C#'s are capitalized, and Java's are methods
in camelCase with constants in `UPPER_SNAKE_CASE`. Messages use the same words,
the SDK contract's shared messages, and every SDK runs the same cases
([conformance](#conformance)). Each adds the inputs it records as missing to
those an extractor gives, as one set in byte order, and leaves a `missingInputs`
that isn't an array of strings for the runner to report.

Swift's is the SwiftPM package `projections-swift`, with the library
`ProjectionsExtractor` (`packages/extractors/sdk-swift`). Its
`projections init --language swift` starter is a SwiftPM package that depends on
it: on the copy the CLI bundles, which the runner names in
`PROJECTIONS_SWIFT_SDK`, until the SDK's mirror repository publishes it
([0091](../../.decisions/0091-sdks-bundled-until-their-registry-publishes.md)).

Each shared concept has a name in every SDK. A `—` cell is a deliberate gap and
says why. This table is also the checklist for a new SDK, and
`packages/cli/test/extractor-sdks.test.mjs` fails when an SDK doesn't declare a
name the table gives it, a cell is empty, or an SDK column has no sources to
check. `tools/sdkgen` generates it, with each SDK's shared constants and
messages, from the SDK contract
([`contract.json`](../../packages/schemas/fixtures/sdk/contract.json), written
from `packages/schemas/src/sdk.ts`), so edit the contract rather than the table:

<!-- generated: sdk-concepts -->
<!-- prettier-ignore -->
| Concept | TypeScript | Python | Rust | Go | C# | Java | Swift | Elixir | PHP | Ruby |
|---|---|---|---|---|---|---|---|---|---|---|
| Read the request | `readRequest()`, `request` | `read_request()`, `request` | `Context::read` | `ReadRequest` | `Request.ReadStdin()`, `Request.Read()` | `Request.readStdin()`, `Request.read()` | `Request.readStandardInput()` | `Request.read_stdin!()`, `Request.read!()` | `Request::readStdin()`, `Request::read()` | `Request.read`, `Request.parse` |
| The project's directory | `Request.root` | `Request.root` | `Context::root` | `Request.Root` | `Request.Root` | `Request.root()` | `Request.root` | `Request.root()` | `Request::root()` | `Request#root` |
| The repository's root | `Request.repositoryRoot` | `Request.repository_root` | `Context::repository_root` | `Request.RepositoryRoot` | `Request.RepositoryRoot` | `Request.repositoryRoot()` | `Request.repositoryRoot` | `Request.repository_root()` | `Request::repositoryRoot()` | `Request#repository_root` |
| The project | `Request.project` | `Request.project` | `Context::project` | `Request.Project` | `Request.Project` | `Request.project()` | `Request.project` | `Request.project()` | `Request::project()` | `Request#project` |
| The revision's files | `Request.files()` | `Request.files()` | `Context::files` | `Request.Files` | `Request.Files()` | `Request.files()` | `Request.files()` | `Request.files()` | `Request::files()` | `Request#files` |
| The definition | `Request.definition` | `Request.definition` | `Context::definition` | `Request.Definition` | `Request.Definition` | `Request.definition()` | `Request.definition` | `Request.definition()` | `Request::definition()` | `Request#definition` |
| Its inputs | `Request.inputs` | `Request.inputs` | `input` | `Request.Inputs`, `Request.DecodeInputs` | `Request.Inputs` | `Request.inputs()` | `Request.inputs` | `Request.inputs()` | `Request::inputs()` | `Request#inputs` |
| Installed dependencies | `Request.checkout` | `Request.checkout` | `Context::checkout` | `Request.Checkout` | `Request.Checkout` | `Request.checkout()` | `Request.checkout` | `Request.checkout()` | `Request::checkout()` | `Request#checkout` |
| The extractor's cache | `Request.cacheDirectory` | `Request.cache_directory` | `Context::cache_directory` | `Request.CacheDirectory` | `Request.CacheDirectory` | `Request.cacheDirectory()` | `Request.cacheDirectory` | `Request.cache_directory()` | `Request::cacheDirectory()` | `Request#cache_directory` |
| Trust | `Request.trusted` | `Request.trusted` | `Context::trusted` | `Request.Trusted` | `Request.Trusted` | `Request.trusted()` | `Request.trusted` | `Request.trusted?()` | `Request::trusted()` | `Request#trusted?` |
| Run a tool, with a purpose | `Request.run()` | `Request.run()` | `Context::tool`, `ToolCommand` | `Request.Run` | `Request.Run()` | `Request.run()`, `ToolCommand` | `Request.run()`, `ToolCommand` | `Request.run()` | `Request::run()` | `Request#run` |
| A subject anchor, a path | `Request.subjectExists()` | `Request.subject_exists()` | `Context::subject_exists` | `Request.SubjectExists` | `Request.SubjectExists()` | `Request.subjectExists()` | `Request.subjectExists()` | `Request.subject_exists?()` | `Request::subjectExists()` | `Request#subject_exists?` |
| A subject anchor, a glob | `Request.subjectMatches()` | `Request.subject_matches()` | `Context::subject_matches` | `Request.SubjectMatches` | `Request.SubjectMatches()` | `Request.subjectMatches()` | `Request.subjectMatches()` | `Request.subject_matches?()` | `Request::subjectMatches()` | `Request#subject_matches?` |
| Report the subject's presence | `extraction()` | `extraction()` | `Context::finish` | `Request.Finish` | `Request.Finish()` | `Request.finish()` | `Request.finish()` | `Request.finish()` | `Request::finish()` | `Request#finish` |
| The extraction, checked and sorted | `extraction()` | `extraction()` | `extraction`, `normalize_extraction` | `Extraction`, `Normalize` | `Request.Finish()` | `Request.finish()` | `Request.finish()` | `Request.finish()` | `Request::finish()` | `Request#finish`, `Projections.normalize` |
| Write it, once | `result()` | `result()` | `run` | `Result`, `Write` | `Request.Write()` | `Request.write()` | `Extractor.run()` | `Request.write()` | `Request::write()` | `Request#write` |
| Run the extractor process | — a script reads `request` and calls `result()` | — a script reads `request` and calls `result()` | `run`, `serve` | `Run` | `Extractor.Run()`, `Extractor.RunAsync()` | `Extractor.run()` | `Extractor.run()` | `Extractor.run()` | `Extractor::run()` | `Projections.run` |
| The protocol's version | `PROTOCOL_VERSION` | `PROTOCOL_VERSION` | `PROTOCOL_VERSION` | `ProtocolVersion` | `ProtocolVersion` | `PROTOCOL_VERSION` | `protocolVersion` | `Contract.protocol_version()` | `PROTOCOL_VERSION` | `PROTOCOL_VERSION` |
| The default schema | `DEFAULT_SCHEMA` | `DEFAULT_SCHEMA` | `DEFAULT_SCHEMA` | `DefaultSchema` | `DefaultSchema` | `DEFAULT_SCHEMA` | `defaultSchema` | `Contract.default_schema()` | `DEFAULT_SCHEMA` | `DEFAULT_SCHEMA` |
| A presentation declaration | `Presentation` | `Presentation` | `Presentation` | `Presentation` | `Presentation` | `Presentation` | `Presentation` | `Presentation` | `Presentation` | `Schema::Presentation` |
| A generated value's basis | `basis()` | `basis()` | `Basis` | `NewBasis` | `Basis.Of()` | `Basis.of()` | `Basis` | `Basis.new()` | `Basis::of()` | `Projections.basis` |
| Its digest | `basisDigest()` | `basis_digest()` | `basis_digest` | `BasisDigest` | `Basis.Digest()` | `Basis.digest()` | `Basis.digest` | `Basis.digest()` | `Basis::digest()` | `Projections.basis_digest` |
| The generation store | `generations()` | `generations()` | `Context::generations` | `LoadGenerations` | `Generations.Read()` | `Generations.read()` | `Generations.read()` | `Generations.read()` | `Generations::read()` | `Generations.read` |
| Reuse or generate a value | `Generations.generate` | `Generations.generate` | `Generations::generate` | `Generate` | `Generations.Generate()` | `Generations.generate()` | `Generations.generate()` | `Generations.generate()` | `Generations::generate()` | `Generations#generate` |
| Canonical JSON | `canonicalJson()` | `canonical_json()` | `canonical_json` | `CanonicalJSON` | `CanonicalJson.Write()` | `CanonicalJson.write()` | `JSONValue.canonicalJSON` | `CanonicalJSON.encode!()` | `CanonicalJson::encode()` | `Projections.canonical_json` |
| The basis limits | `MAX_BASIS_PARTS`, `MAX_BASIS_PART_BYTES` | `MAX_BASIS_PARTS`, `MAX_BASIS_PART_BYTES` | `MAX_BASIS_PARTS`, `MAX_BASIS_PART_BYTES` | `MaxBasisParts`, `MaxBasisPartBytes` | `MaxBasisParts`, `MaxBasisPartBytes` | `MAX_BASIS_PARTS`, `MAX_BASIS_PART_BYTES` | `maxBasisParts`, `maxBasisPartBytes` | `Contract.max_basis_parts()`, `Contract.max_basis_part_bytes()` | `MAX_BASIS_PARTS`, `MAX_BASIS_PART_BYTES` | `MAX_BASIS_PARTS`, `MAX_BASIS_PART_BYTES` |
| Write a declaration's written form | `Written` | `Written` | `Written` | `Written` | `Written` | `Written` | `Written` | `Written` | `Written` | `Written` |
| A written form's text | `writtenText()` | `written_text()` | `written_text` | `WrittenText` | `Written.Text()` | `Written.text()` | `Written.text()` | `Written.text()` | `Written::text()` | `Written.text` |
| Compose a pipeline of stages | `Pipeline` | `Pipeline` | `pipeline::Pipeline` | `pipeline.Pipeline` | `Pipeline` | `Pipeline` | `Pipeline` | `Pipeline` | `Pipeline` | `Pipeline` |
| Check an extension preserves the built-in's items | `compose()` | `compose()` | `testing::compose` | `pipeline.Preserve` | `Preservation.Compose()` | `Preservation.compose()` | `Preservation.compose()` | `Preservation.compose()` | `Preservation::compose()` | `Testing.compose` |
| Report a warning | `warn()` | `warn()` | `Context::warn` | `Request.Warn` | `Request.Warn()` | `Request.warn()` | `Request.warn()` | `Request.warn()` | `Request::warn()` | `Request#warn` |
| A located message | `Diagnostic` | — a dict with its fields, or a string for a message alone | `Diagnostic` | `Diagnostic` | `Diagnostic` | `Diagnostic` | `Diagnostic` | `Diagnostic` | `Diagnostic` | `Diagnostic` |
| The most warnings kept | `MAX_WARNINGS` | `MAX_WARNINGS` | `MAX_WARNINGS` | `MaxWarnings` | `MaxWarnings` | `MAX_WARNINGS` | `maxWarnings` | `Contract.max_warnings()` | `MAX_WARNINGS` | `MAX_WARNINGS` |
| Write to the run's log | `log()` | `log()` | — `eprintln!` writes to stderr, the run's log | `Log` | `Extractor.Log()` | `Extractor.log()` | `Extractor.log()` | `Extractor.log()` | `Extractor::log()` | `Projections.log` |
| Report a failure | `fail()` | `fail()` | `fail` | `Fail` | `Extractor.Fail()` | `Extractor.fail()` | `Extractor.fail()` | `Extractor.fail()` | `Extractor::fail()` | `Projections.fail` |
| The failure, as an error | — `fail()` writes it and exits | — `fail()` writes it and exits | `Failed` | `Failed` | `ExtractorFailedException` | `ExtractorFailedException` | `ExtractorFailure` | `ExtractorFailedError` | `ExtractorFailedException` | `ExtractorFailedError` |
| Estimate tokens, with the definition's estimator | `Request.estimateTokens()` | `Request.estimate_tokens()` | `Context::estimate_tokens` | `Request.EstimateTokens` | `Request.EstimateTokens()` | `Request.estimateTokens()` | `Request.estimateTokens()` | `Request.estimate_tokens()` | `Request::estimateTokens()` | `Request#estimate_tokens` |
| Estimate tokens, with a named estimator | `estimateTokens()` | `estimate_tokens()` | `estimate_tokens` | `EstimateTokens` | `Tokens.Estimate()` | `Tokens.estimate()` | `Tokens.estimate()` | `Tokens.estimate()` | `Tokens::estimate()` | `Projections.estimate_tokens` |
| The token estimator versions | `TOKEN_ESTIMATORS` | `TOKEN_ESTIMATORS` | `token_estimators` | `TokenEstimators` | `Tokens.Estimators` | `Tokens.ESTIMATORS` | `Tokens.estimators` | `Tokens.estimators()` | `Tokens::estimators()` | `TOKEN_ESTIMATORS` |

<!-- end generated: sdk-concepts -->

Where a name differs beyond case, the language requires it. In Go, `NewBasis`,
`LoadGenerations` and `Normalize` avoid colliding with the `Basis` type, the
`Request.Generations` field and the `Extraction` type (`Normalize` is Rust's
`normalize_extraction`). Rust's and Go's failure is `Failed` because Rust's
`Failure` is a tool that failed; both return it as an error, where a script's
`fail()` exits. `Generate` is a function because Go methods can't take type
parameters. `Request.Finish` (Rust's `Context::finish`) is a separate step
because Go keeps the subject checks on the request rather than in package state;
`Run` applies it. C# follows Go's split (`Request.Finish`, `Request.Write`,
`Extractor.Run`); its `Extractor.Fail` returns the `ExtractorFailedException` an
extractor throws. Java follows C#, with its accessors as methods
(`Request.root()`) and an `Extractor.run` overload given streams, which runs an
extractor without ending the process, as a test does. A new SDK adds a column to
the contract, a file to `.sdks/` and a conformance driver. Rust's token helpers
are the reference estimator's own
([`projections-tokens`](../../packages/tokens/README.md)); the others port it,
with every version's weight table, and must give its answers exactly.

## Conformance

One suite holds every SDK to the contract. Its cases are shared, in
`packages/schemas/fixtures/sdk/`, and grouped in families, and its families in
tiers ([`contract.json`](../../packages/schemas/fixtures/sdk/contract.json)
lists both):

<!-- generated: sdk-tiers -->
<!-- prettier-ignore -->
| Tier | Families |
|---|---|
| `core` (required) | `protocol`, `scope-globs`, `round-trip`, `failures`, `result`, `contract` |
| `paths-and-processes` | — none yet |
| `generated-values` | — none yet |
| `tokens` | `tokens` |
| `pipeline` | `composition`, `preservation`, `well-formed` |
| `redaction` | — none yet |

<!-- end generated: sdk-tiers -->

- **`protocol`**: a request (or text) and a revision. A case reads the request,
  then answers accessors, checks the subject's anchors, reports warnings and
  fails or writes an extraction, and expects the values, the failure report or
  the shared message.
- **`scope-globs`**: subject anchors checked against `repository.declaredScope`,
  generated from the runner's own glob matcher (`runtime/scope/corpus.rs`).
- **`round-trip`**: a request or an extraction that uses every property. The SDK
  decodes it into its types and encodes it, unchanged.
- **`contract`**: each of the contract's constants, by name. The SDK answers the
  value it uses.
- **`tokens`**: the token estimator's cases
  ([`token-estimates.json`](../../packages/schemas/fixtures/token-estimates.json)).
- **`well-formed`**: an extraction the extension conformance harness reads,
  checked for the structure every harness promises: closed fields, numbers
  within the safe integers outside `data` and `metadata`, nesting within 50
  levels, `missingInputs` (at most 256, then each in input order, then no two
  the same), and `volatile` and `presentation` as arrays of objects. A case
  expects it well formed, or the shared message for the first problem, which is
  the one the Engine finds first. The cases are generated from the Engine's
  reading (`packages/extractors/sdk/tests/well_formed.rs`), so they can't drift
  from it. Schema names, vocabularies and what declarations mean are the
  Engine's to check, so no case is about them.

Each SDK declares itself in `.sdks/<language>.yaml`: its packages, its
conformance driver, and the tiers it implements. `core` is always required, and
an SDK ships once it passes `core`. A driver is a small program that reads one
case on stdin, `{"family": "protocol", "case": {…}}`, and writes `{"value": …}`
or `{"error": "…"}` on stdout. The runner,
`npm run tools -- test sdk-conformance`, builds each driver, runs every case of
the families of the tiers the SDK declares, and compares the answers with what
each case expects. Before it runs a `protocol` case, it writes the case's files
to a fresh directory, which then replaces the root the request names.

An explicit `--filter` selects cases by a substring of their ID. At least one
must match across the selected SDKs, minus their gaps, or it fails before any
driver builds; one SDK may match none. A filter matching only gaps names them.

A case an SDK doesn't run is a gap, declared with its reason in
[`gaps.json`](../../packages/schemas/fixtures/sdk/gaps.json): a value its types
rule out (Go's `Extraction.Entities` is a slice), or behavior it leaves to the
Engine. A gap for a case that no longer exists fails, and the file's `ceiling`
is the number of gaps. A gap can only be removed: the runner compares the gaps
with the base revision's (the branch a pull request targets), and a gap for a
case an SDK ran there fails. Only a new case, family, tier or SDK may come with
gaps.

## Built-in extractors

Built-in extractors use the exact same interface as custom ones. Each runs as
its own process, `projections __extract <id>`, reading the same stdin request
and writing one extraction to stdout under identical supervision, environment,
limits, trust gating, and provenance. A definition can invoke a built-in either
way: with the same binary, `"extractor": "repository-map"` and
`"extractor": {"command": ["projections", "__extract", "repository-map"]}` yield
the same extraction. The only difference is trust: a custom command is always
repository code and requires `--trust`, whereas a built-in that runs no external
tools or repository code does not, because its code ships inside the CLI
executable itself.
