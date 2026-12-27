# Write your first extractor

Projections ships with built-in extractors for common ecosystems. Whenever your
repository has a concept they don't know about—feature flags, message topics, or
a custom plugin system—you can write an extractor of your own.

An extractor is any executable program that:

- Reads a **request** from standard input.
- Inspects the repository at `request.repository.root`, reading any installed
  dependencies (such as `node_modules`) from `request.repository.checkout`
  without modifying it.
- Writes a single **extraction** to standard output.

Aim to make your extractor's output a pure function of the revision so the same
commit always produces the same extraction. Read declared or resolved structure
(manifests, lockfiles, compiler output, schemas) instead of timings, profiles,
or live services; sort what you emit; and keep clocks, absolute paths, and tool
versions out of IDs. Projections won't block a non-deterministic extractor, but
uncontrolled variation makes every diff noisy. Declare `execution.determinism`
honestly (`pure`, `environmental`, or `observed`), and `projections check` will
measure reproducibility by rerunning it; see
[determinism and authority](../models/domain-model/extension-points.md#determinism-and-authority).

In this walkthrough, we'll build an extractor that reads feature flags from
`flags.yaml` along with the teams that own them.

## 1. Write the program

```python
#!/usr/bin/env python3
# tools/extract-flags.py
import pathlib

import yaml
from projections import request, result

flags = yaml.safe_load((pathlib.Path(request.root) / "flags.yaml").read_text())

entities = {}
relationships = []
for name, flag in flags.items():
    entities[f"flag:{name}"] = {
        "kind": "flag",
        "label": name,
        "data": {"default": flag["default"]},
        "evidence": [{"kind": "file", "source": "flags.yaml"}],
    }
    for owner in flag.get("owners", []):
        entities[f"team:{owner}"] = {"kind": "team", "label": owner}
        relationships.append({
            "id": f"owns:{owner}:{name}",
            "kind": "owns",
            "from": f"team:{owner}",
            "to": f"flag:{name}",
        })

result(entities=entities, relationships=relationships)
```

The `projections` module is the Python extractor SDK. When the project has none
installed, Projections provides its own copy for Python extractors, so there's
nothing to install to start. Install `githubnext-projections` in the environment
the extractor runs in to pin the version it runs with (see
[the SDK's README](../../packages/cli/python/README.md#pin-it)): an installed
SDK always comes first, and an extraction made with Projections' copy says so
among its limitations. The `request` object wraps the JSON request (it's still a
`dict`) and exposes convenient attributes: `request.root` points to the examined
revision (or the project subdirectory for a
[nested project](../runner/execution.md#nested-projects)), `request.checkout`
points to where dependencies are installed, `request.inputs` holds the
definition's `inputs`, and `request.files()` lists the project's files in the
examined revision (see [step 5](#5-make-it-correct-in-place)).

`result()` serializes the extraction for you. Pass entities and relationships
either as lists where each entry has an `id`, or as dicts keyed by ID. It
defaults to the general `graph/v0` schema unless you pass `schema="..."`, and
accepts optional `metadata`, `volatile`, and `missing_inputs`. Before writing
output, it sorts items by ID, checks required fields, and fails with a clear
error if anything is missing.

If you want to run the script directly from your shell while debugging, pipe in
a request, with Projections' copy of the module on `PYTHONPATH` unless the
environment installs the SDK:
`PYTHONPATH="$(projections __python-path)" python3 tools/extract-flags.py < request.json`
(or in PowerShell,
`$env:PYTHONPATH = projections __python-path; Get-Content request.json | python tools/extract-flags.py`).

In JavaScript or TypeScript, `@githubnext/projections-sdk/extractor` gives you
the same helpers, and Projections provides its own copy for extractors run with
`node` when the project has none installed—so there's nothing to install here
either. Its accessors use camelCase (`request.root`, `request.repositoryRoot`),
and `result()` takes a single object. With the flags stored in JSON, which Node
reads natively:

```js
// tools/extract-flags.mjs
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {request, result} from '@githubnext/projections-sdk/extractor'

const flags = JSON.parse(readFileSync(join(request.root, 'flags.json'), 'utf8'))
result({
  entities: Object.entries(flags).map(([name, flag]) => ({
    id: `flag:${name}`,
    kind: 'flag',
    label: name,
    data: {default: flag.default},
  })),
})
```

Install `@githubnext/projections-sdk` as a development dependency to pin the
version the extractor runs with and get its TypeScript types: an installed SDK
always comes first. Until then, the extraction's limitations say it ran with the
copy bundled with Projections. For an extractor that others extend with their
own conventions, or that grows past one script, build it as a pipeline of named
stages: see [write an extractor in TypeScript](write-an-extractor.md). To run
the extractor by hand while debugging, preload the module the same way
Projections does:
`node --require "$(projections __node-require)" tools/extract-flags.mjs < request.json`.

Under the hood, the request and extraction are plain JSON over stdin and stdout
([the extractor contract](../contracts/extractors.md)), so you can write an
extractor in any language. In Go, the
[Go extractor SDK](../../packages/extractors/sdk-go/README.md) gives you the
same helpers as a Go module (`go get` it, since Projections doesn't inject it):
`extractor.Run` reads the request and writes what your function returns, with
`request.Root()`, `request.Files()` and `request.Inputs()` to read the revision.

In Java, the [Java extractor SDK](../../packages/extractors/sdk-java/README.md)
gives you the same helpers, and Projections puts its own copy on the class path
of an extractor run with `java`, so there's nothing to install or commit:
`projections init <id> --language java` writes one file, `Extract.java`, that
Java's source launcher runs (Java 17 or newer, no build step). `Extractor.run`
reads the request and writes what your function returns, with `request.root()`,
`request.files()` and `request.inputs()` to read the revision. A class path the
command names comes first, so a build that pins the SDK runs with its own copy.
Until the SDK publishes to Maven Central, this copy is the one way to use it
without adding the release's Maven repository
([0091](../../.decisions/0091-sdks-bundled-until-their-registry-publishes.md)).
To run the extractor by hand while debugging:
`java -cp "$(projections __java-class-path)" Extract.java < request.json`.

## 2. Define the projection

```json
// .github/projections/feature-flags/projection.json
{
  "id": "feature-flags",
  "title": "Feature flags",
  "extractor": {
    "command": ["python3", "tools/extract-flags.py"],
    "access": "files"
  },
  "renderer": "graph",
  "execution": { "scope": ["flags.yaml", "tools/extract-flags.py"] }
}
```

Using `python3` works across platforms: Projections resolves a bare `python3` or
`python` to whichever Python 3 installation is available, including `python` or
the `py -3` launcher on Windows ([process](../contracts/extractors.md#process)).

`"access": "files"` says the extractor only reads the revision's files, so
another commit is a quick temporary copy, and none of the repository's
[prepare steps](../runner/environments.md#which-projections-run-prepare-steps)
(installs, builds) run before it. Leave it out for an extractor that runs a
build or reads installed dependencies.

`execution.scope` tells Projections which files the extractor reads. It's
optional, but worth declaring early: `--workspace sparse` checks out only those
files for non-checked-out revisions, oversized revisions copy just those files,
edits outside the scope reuse cached extractions, and `projections check`
verifies your extractor doesn't read anything else. In a large repository, that
can turn a multi-second comparison into a fraction of a second
([scopes](../runner/execution.md#scopes)).

## 3. Show the extraction

```sh
projections show -p feature-flags --trust
```

Projections runs the extractor against your working tree, validates its output
against the [extraction schema](schemas.md#extraction-schema), and prints it as
text. Pass `--json` to see the document Projections saves, with the extraction
at `.extraction`, or `--html FILE` to write a page that draws it with its
renderer.

If anything in the extraction is invalid—like a relationship pointing to a
missing entity, or two entities sharing an ID—Projections tells you exactly what
went wrong and where.

For a TypeScript extractor that grows past one script, or that others extend,
follow [write an extractor in TypeScript](write-an-extractor.md). For more
involved extractors that analyze source code with your project's compiler,
browse the TypeScript samples in
[`examples/extractors`](../../examples/extractors/README.md). They cover feature
flags, HTTP routes, message handlers, and Redux slices, each targeting a
built-in renderer.

> **Why `--trust`?** A custom extractor executes code from your repository with
> access to your files. Extractors—including built-ins that run your build or
> application startup code—aren't sandboxed from the filesystem or network; they
> run with your privileges. Projections therefore asks for explicit permission
> first. In a comparison, `--trust` covers _both_ revisions. Comparators never
> need `--trust` because they run in a sandbox, and built-in extractors that
> only read files (like `workspace-dependencies`) don't need it either. Run
> `projections list` to see which projections require trust, or read
> [Trust](how-it-works.md#trust) for details.

For a tight feedback loop with the extraction, diagnostics, and rendered view
side by side, open the repository in VS Code (in a trusted workspace, since the
extractor is repository code) and select the projection from the **Projections**
side bar. The tab automatically applies your uncommitted changes ("Your edits")
and displays **Out of date** with a **Refresh** button whenever a save affects
what it shows. From there, the **Definition** view lists the projection's parts,
**Show Extraction Output** sends the raw JSON to the Projections output channel,
validation errors appear in Problems, and the **Testing** view runs the
projection's checks.

## 4. Compare two revisions (optional)

Once the extraction looks right, compare how it changes across revisions:

```sh
projections compare main..HEAD -p feature-flags --trust
```

A comparison evaluates both revisions using a single projection definition—by
default, the base revision's. If the head revision changes the definition or
extractor, or removes the projection altogether, Projections attaches a notice
to the comparison (printed in the CLI and stored in the document so every viewer
displays it). Pass `--definition head` if you want to compare both revisions
using the head's version instead.

Sometimes a file named in the projection's inputs only exists at one of the two
revisions—maybe the base predates it, or the head deleted it. Built-in
extractors handle this gracefully by emitting an empty extraction for the
missing side and recording the path in `missingInputs`, so the comparison shows
the contents as added or removed alongside a notice like
"`packages/api/prisma/schema.prisma` is new at `d9ac67b0`: it doesn't exist at
`07f32353`, so everything in it shows as added." The renderer's pane for that
side says the change adds (or removes) it, rather than that it is empty. That
only applies when a file, folder, or glob is absent; a file that exists but
fails to read or parse still raises an error. On its own, `projections show`
notes that there is nothing to display at that revision, and `projections check`
still fails since a missing input at the checked revision indicates a broken
definition.

Custom extractors get the same behavior from the helpers. Check whether the file
the projection describes exists before reading it. If it doesn't, return no
items:

```python
from projections import request, result

if not request.subject_exists("flags.yaml"):
    result()  # presence "absent", with flags.yaml in missingInputs
else:
    ...  # read flags.yaml and call result(entities=...) as before: presence "present"
```

In JavaScript the check is `request.subjectExists('flags.json')`, and
`request.subjectMatches('flags/*.json')` (`subject_matches` in Python) checks a
glob. `result()` writes `presence`: the extraction is `absent` when none of the
anchors you checked exists, with those anchors in `missingInputs`, and `present`
otherwise. An anchor checked beside one that exists, such as a fallback
location, isn't missing, so it isn't listed. If an absent extraction returns
items, the helper raises an error. Hosts can then tell "the revision has no
`flags.yaml`" from "`flags.yaml` declares no flags" (see
[presence](../contracts/extractions.md#presence)). Use these checks only for the
files that make up the subject. A missing file whose absence leaves the subject
in place belongs in `missingInputs` on its own.

If the extractor raises instead, a pull request or CI artifact shows only the
SDK's words (`The extractor failed with KeyError`) and where the whole error is,
never the exception's message, which can hold a tool's output or a secret; the
traceback goes to stderr, the run's log. **To share why, call `fail` with a
reason in your own words** (`from projections import fail`), keeping tool output
and secrets out of it:
`fail("flags.yaml isn't a mapping: list the flags as keys")`.
`set_summaries("messages")`, before reading the request, designates your
exceptions' messages for output instead: keeping tool output and secrets out of
them is then yours.

Run a tool with `request.run(program, arguments, purpose=...)`: an argument
list, never a shell, with the base environment and the variables the definition
grants, its stdout bounded by `execution.maxOutputBytes`. When it fails, the
summary says which tool and how, led by your purpose
(`Reading the packages failed: npm exited with exit code 1`), in either mode.
The purpose is shared too: you are responsible for it holding no tool output and
no secret.

Because the default comparator matches entities by `id`, pick IDs that stay
stable when unrelated code changes. `flag:checkout-v2` is durable; `flag:3` (an
array index) isn't. Keep mutable attributes like version numbers out of IDs and
inside `data` instead, so a version bump shows up as one modified package rather
than a removal and an addition. When something genuinely gets renamed, list its
old ID in `previousIds` so the comparison reports a rename.

Keep `data` focused on facts about the item itself. The default comparator marks
an item modified whenever its `data` changes, so fields that depend on other
files will cause false positives on unrelated commits. Common culprits are
counts or lists of callers ("files importing this module" changes whenever any
file adds an import), file line counts, and line numbers (which shift whenever
code above them moves). Omit derived counts—or model them as relationships—and
record source locations in `evidence` instead, with the file in `source` and the
position in `location`
(`{"kind": "file", "source": "flags.yaml", "location": {"line": 12}}`; a
top-level `line` is rejected). Because the default comparator ignores
`evidence`, shifting lines won't show up as a change. To help catch noisy fields
early, `projections check` warns about count-, list-, and line-like `data`
fields in custom extractor output unless the definition reads them or marks them
`volatile`, and `projections explore --sweep -p <id> --trust` flags any
projection that changes on nearly every recent commit.

## 5. Make it correct in place

Projections extracts your working tree directly in place inside your checkout,
just like running a test suite. That means `request.repository.root` is your
working directory and contains ignored files—installed dependencies, build
artifacts, editor files—that aren't part of the Git revision. A clean commit at
`HEAD` (such as in CI) is extracted in place too, unless a trusted run's prepare
steps haven't run in your working tree, while other commits are read from Git
objects (for file-only built-ins) or checked out in a managed workspace. To stay
accurate in both cases:

- List the revision's files with `request.files()` from the Python or JavaScript
  helpers, or through the Rust SDK's context, rather than recursively walking
  `root`. They list the revision's own files, what Git lists for it, which the
  runner records before any [prepare step](../runner/environments.md) installs
  dependencies or generates files beside them, so the list is the same in place,
  in a workspace and in a copy of another commit (which has no `.git`, so
  `git ls-files` fails there). What a prepare step left under `root` is still
  there to read by path, such as `node_modules` for a TypeScript program; to
  treat a generated file as input, declare it as a
  [build output](../runner/execution.md#build-outputs). In another language,
  read the JSON array of paths that `repository.files.file` names.
- Don't write to `root` except ignored scratch or build files. In a Go
  repository, you can still compile a probe program against the revision's own
  packages: keep the probe in a temporary directory and map it into the module
  with an overlay, then run `go run -overlay overlay.json ./projectionsprobe` in
  `root`. In `overlay.json`, the `Replace` field maps the probe's path inside
  the module to the actual file, using absolute paths:
  `{"Replace": {"<root>/projectionsprobe/main.go": "/tmp/probe/main.go"}}`. Go
  compiles the probe as part of that revision's module, and nothing is written
  to `root`.
- Keep what the extractor builds or downloads itself, such as a harness it
  compiles against the examined revision's own crates, in its cache directory
  (`request.cacheDirectory`, `request.cache_directory` in Python,
  `$PROJECTIONS_EXTRACTOR_CACHE`), which lasts across runs and revisions, rather
  than in its temporary directory, which is removed when it ends. Never keep its
  extraction there, or anything it reads to make one: the extraction must come
  out the same with the cache empty. For a Rust harness, write its manifest in
  the temporary directory, depend on the revision's crates by their absolute
  paths, and build with `build.build-dir` in the cache and `--target-dir` in the
  temporary directory, so its dependencies are built once for every revision
  (see [extractor caches](../runner/caches.md#extractor-caches)).
- Never include the `root` path itself in your extraction.
- Never read repository files relative to the current working directory or the
  extractor script's own path. During a comparison, those point to the
  definition's revision on both sides, so you'd end up comparing a revision to
  itself. Declare the extractor's own code and config in `extractor.sources`;
  `projections check` warns if it reads anything else there.

## 6. Declare its environment (when it needs dependencies)

An extractor that Node or Bun runs needs no environment file to get its
packages: other commits borrow your installed packages, or, with `--trust` and
`--remote`, install their own when their JavaScript lockfile differs (see the
end of this section). Declare prepare steps only when the project needs more,
such as a build or install scripts.

If your extractor runs a project toolchain (`tsc`, `go list`, a build step, or
the project's own code), it needs installed dependencies. In your working tree,
it uses the ones you already have installed. For other commits, tell Projections
how to install them in `.github/projections/environment.json`, just as you would
in CI:

```json
{
  "format": "projections.environment",
  "version": 0,
  "prepare": [
    {"id": "install", "run": ["npm", "ci", "--ignore-scripts"], "key": ["package-lock.json"]}
  ]
}
```

Before running a toolchain extractor in a managed workspace, Projections runs
each prepare step—but only when the hash of its `key` files has changed since
the last run in that workspace. Switching between commits with the same lockfile
skips installation completely. Prepare steps are repository code, so they
require `--trust`, may access the network, run under a timeout (`timeoutMs`, ten
minutes by default), and write a log whose path is shown if a step fails.

Projections never runs prepare steps in your working tree automatically; run
`projections prepare --trust` when you want to execute them locally, and use
`projections doctor` to see what's declared, prepared, or stale. If you don't
provide an environment file, other commits borrow your working tree's installed
dependencies, and any extraction whose lockfile differs is marked _approximate_.
An extractor that Node or Bun runs (`node extract.mjs`) is the exception: with
`--trust` and `--remote`, a commit whose JavaScript lockfile differs installs
its own packages in its workspace, with scripts disabled; with `--trust` alone,
it fails, unless `--hold-extractor` lends it yours. See
[environments and workspaces](../runner/environments.md#environments-and-workspaces)
for all available fields and workspace strategies.

## 7. Build on a built-in (optional)

If your extractor enriches information a built-in already collects, such as
adding capability metadata to each package a built-in finds, don't re-parse the
manifests and lockfiles yourself. Build your extractor from the built-in's
library instead: start from its default pipeline and add a stage of your own
after the one that adds the items you want to describe. Your stage reads the
library's typed model, so nothing is parsed twice, and it can add facts to the
built-in's items or new items of its own.
[Write an extractor in TypeScript](write-an-extractor.md#7-add-your-own-stages-on-top)
shows how.

An extractor never receives another extractor's extraction, so to combine
several built-ins, compose their libraries' stages in one extractor.
[Extractor composition](../design/extractor-composition.md) explains why, and
what doesn't compose yet.

## Write an extractor in Rust

You can write an extractor in any language, though Rust comes with an official
SDK: [`projections-extractor-sdk`](../../packages/extractors/sdk/README.md).
Every built-in extractor is built on this exact library, and built-ins get no
special privileges—they run as processes reading the same request and writing
the same extraction. The SDK handles request parsing, listing revision files,
checking trust before running external tools, supervising child processes,
reading files safely without following symlinks, and generating stable IDs:

```rust
use projections_extractor_sdk::{Context, extraction, key, read_source, relationship};
use serde_json::json;

fn main() -> std::process::ExitCode {
    projections_extractor_sdk::run("flags", |cx: &Context| {
        let mut entities = vec![];
        let mut relationships = vec![];
        for file in cx.files()?.iter().filter(|file| file.ends_with("flags.txt")) {
            let owner = format!("file:{file}");
            entities.push(json!({"id": owner, "kind": "file", "label": file}));
            for flag in read_source(cx.root(), file)?.lines().filter(|line| !line.is_empty()) {
                let id = key(&["flag", flag]);
                entities.push(json!({"id": id, "kind": "flag", "label": flag}));
                relationships.push(relationship("declares", &owner, &id));
            }
        }
        Ok(extraction("graph/v0", entities, relationships, None))
    })
}
```

If `collect` returns an error, the failure's summary is only the SDK's words
(`The extractor failed`), never the error's message, which can hold a tool's
output or a secret; the whole error goes to stderr, the run's log the summary
points to. To share why it failed, return `projections_extractor_sdk::fail` with
a reason in your own words. `run_with(Summaries::Messages, …)` designates your
errors' messages for output instead: keeping tool output and secrets out of them
is then yours.

Point `extractor.command` at the compiled binary and list its crate in
`sources`. For a complete example with tests, see
[`examples/extractors/cargo-features`](../../examples/extractors/cargo-features/README.md).

---
