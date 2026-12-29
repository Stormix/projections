---
description: The Rust library for writing extractors
---

# Extractor SDK

`projections-extractor-sdk` is the Rust library for writing a Projections
[extractor](../../../docs/contracts/extractors.md): a process that reads one
extractor request on stdin and
[publishes](../../../docs/contracts/extractor-result.md) one extraction to the
file the request names, so stdout is free for any output (write diagnostics to
stderr, the run's log, with `eprintln!`). Every built-in extractor is written
with it and depends on nothing else from Projections, so the built-ins use
exactly what a third-party extractor can. The SDKs for other languages share its
concepts
([SDK consistency](../../../docs/contracts/extractors.md#sdk-consistency)). No
SDK is required: an extractor can be written in any language.

## Write an extractor in Rust

```toml
[dependencies]
anyhow = "1"
# Not on crates.io; pin the release you use.
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v0.1.0" }
serde_json = "1"
```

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

Build it and name the executable in a projection definition, with its sources so
a change to it is recognized:

```json
{
  "id": "flags",
  "extractor": {"command": ["target/release/flags"], "sources": ["tools/flags"]},
  "renderer": "graph"
}
```

[`cargo-features`](../../../examples/extractors/cargo-features) is a complete
example with tests.

## What it provides

- `run` and `serve` run the extractor process: read the request, call your
  function, write its extraction, or its error first and then diagnostics on
  stderr with a nonzero exit.
- `Context`, one invocation built from the request and this process:
  - `files()`, `entry(path)`, `is_dir(path)`, `read_source(path)`,
    `read_bytes(path, max)` and `read_json(path)`: the examined revision's files
    in Git's order and their contents, however the runner gives them (see
    below); and `definition()`, with its `inputs`;
  - `root()` and `directory()`: the directory holding the revision, for tools
    that read it themselves; `mode()` says which (`in-place`, `materialized`,
    `workspace` or `git-objects`, which has no directory);
  - `exists(path)` and `input_exists(path)`: whether a file or folder is part of
    the revision; `input_exists` records a declared input the revision lacks
    (and `missing_input(glob)` one that matches nothing), which `serve` adds to
    the extraction's `missingInputs` (with any it gives, as one sorted set), so
    a revision from before the input was added extracts as empty rather than
    failing;
  - `subject_exists(path)` and `subject_matches(glob, files)`: the same for an
    anchor of what the projection describes; `serve` writes `presence`, `absent`
    when no anchor checked exists and `present` otherwise.
    `subject_matches_any(globs, files)` checks alternative discovery globs
    (`**/*.csproj`, `**/*.fsproj`), anchoring those that match, or every one
    when none does. `subject_found(anchor, exists)` records an anchor the
    extractor checked with matching rules of its own (Node's subpath patterns,
    say). Built-ins check their subject with these, keep `input_exists` for
    auxiliary inputs, and write `presence` themselves on paths that check no
    anchor;
  - `scope()`: the scope the runner enforces, if any;
  - `checkout()`: where the project's installed packages are for this run
    (absent under container isolation and for Git objects);
  - `cache_directory()`: a custom extractor's own cache directory for its
    projection, kept across runs and revisions for what it builds and downloads,
    never its extractions (absent for built-ins and under container isolation);
  - `trusted()` and `require_trust()`: call `require_trust` immediately before
    running ecosystem tools or repository code;
  - `environment(names)`: the base tool environment plus the named variables
    this process received, which are exactly the ones the definition grants
    through `execution.environment`;
  - `run(cwd, argv, stdin, environment)`: runs a tool as a child process, which
    stays in the runner's supervision, and records its stderr as a diagnostic;
  - `helper(installed, source)`: your executable's own helper files, from the
    directory you configure with `with_helpers` or their source location.
  - `compare(request)`: two extractions' comparison by the default comparator or
    a comparator file (its bytes, read from the revision), computed in the
    runner's comparator sandbox, for an extractor whose data holds comparisons
    (`renderer-scenarios`). Only a runner that provides the service, through
    `with_comparisons`, can: the `projections` CLI does for its built-in
    extractors; elsewhere `compare` fails, saying so. Extractors that don't call
    it are unaffected.
- `cx.tool(program)` starts a `ToolCommand`, which runs a tool from an argument
  list, never through a shell, after checking trust, with the base environment
  and the granted variables:
  `cx.tool("npm").args(["ls", "--json"]).purpose("Reading the project's packages").run()?`.
  Its builder sets the working directory (`dir`), `stdin`, extra variables
  (`env`, `envs`, or exactly those with `env_clear`), a lower stdout bound
  (`max_stdout`) and `skip_trust_check` for a tool that runs no repository code;
  `run_reporting` leaves out the generic installation advice and `run_json`
  parses its stdout. A failure's summary leads with the `purpose`, which you
  keep free of tool output and secrets; use `fail()` to share a reason of your
  own. The positional `execute`, `execute_reporting` and `Context::run` are
  deprecated and run through it. A program named without a directory is found on
  the `PATH` it runs with, as the runner finds the programs it starts, and
  starts by its absolute path: never in a relative directory, and in a run
  without `--trust` never in the examined repository, the directory it runs in
  or the checkout either is in, and on Windows only as an `.exe`. Under
  `--trust` on Windows, a batch file (`npm.cmd`) runs as the runner starts one.
- `path`, `read_source`, `read_json` and `read_file`: repository-contained paths
  that never traverse symlinks, and bounded reads. JSON is parsed by the
  Engine's strict parser, which rejects duplicate keys and unsafe numbers;
  `numbers::parse` reads a document's JSON with every integer exact instead, and
  `numbers::string` and `numbers::text` read what it parsed as the document
  wrote it.
- `open_beneath`, `read_beneath`, `read_link_beneath` and `link_beneath`: open a
  file (or read a link's target) below a root, each directory opened relative to
  the one before it, so a link at any component is refused at the open itself,
  even one swapped in after the path was checked. `link_beneath` also says which
  link it read (on Unix), so a caller can tell it's the one it inspected.
  `read_source` and the context's reads use them.
- `extraction`, `relationship`, `key`, `stable`, `exported` and friends: build
  extractions with stable, escaped identities; `normalize_extraction` checks and
  normalizes an extraction your data holds, such as a fixture, and `review` is
  the Engine's review of a comparison it holds (whether it changed and how many
  changes are reviewable), to record rather than count its `changes`. The
  extraction's writer, `Context::finish` (which `serve` and `testing::extract`
  call), writes each number past JavaScript's safe-integer range in its
  free-form data, such as an `int64` bound of `9223372036854775807` copied from
  a manifest, as an exact number, `{"exactNumber": "9223372036854775807"}`, and
  escapes a real object that looks like one (see
  [exact numbers](../../../docs/contracts/extractions.md#exact-numbers)), so an
  extractor copies what a document says as it is. Reading the request does the
  reverse: a generated value `Generations` replays comes back as the numbers it
  held (`i64`, `u64`, an integer past 64 bits as `numbers::parse` keeps one,
  `f64`, or a double's text no `f64` holds, such as `1e+400`, kept the same
  way), so writing one again gives what was stored. Such a number is a string
  that starts with U+E000, which `numbers::parse` gives a document's own such
  string a second one of; a string an extractor makes itself that starts with
  U+E000 and a number's text reads as that number.
- `database::Emitter` builds a `database/v0` extraction's table → constraint →
  column graph the way the built-in schema extractors do: it adds tables'
  columns, constraints (`database::Constraint`) and foreign keys
  (`database::ForeignKey`), joins them with `contains`, `constrains`,
  `references` and `foreign-key`, and links only the columns their tables have
  (`database::Table`). You pass it resolved IDs, evidence and confidence
  (`database::Origin`); naming and resolution stay in your extractor.
- `schema`: the protocol and its domain schemas as types, generated from the
  published JSON Schemas beside the `Value` API, which it doesn't replace:
  `schema::Request`, `schema::Extraction`, `schema::Entity` and the other
  messages, and per domain schema each kind's `data` as a record with a
  constructor that draws the item
  (`schema::database::column(id, label, &ColumnData {…})`). Records keep the
  fields they don't know, so what is read is written back unchanged. New code
  may use either.
- `Scratch::temporary`: a private build directory in the system's temporary
  directory, removed on drop.
- `programs`: how to find a program on a search path when the examined
  repository mustn't choose what runs, as the runner finds the programs it
  starts without `--trust`: `programs::search` passes over relative directories
  and the ones you exclude (the repository, the directory it runs in), returns
  an absolute path, and on Windows tries a bare name's extensions in a pinned
  order; `programs::enclosing_checkout` says where the checkout a directory is
  in begins, as Git finds it, and `programs::checkouts` lists a Git directory's
  checkouts, each of which `search` keeps out with an excluded checkout;
  `programs::path_of` reads the `PATH` a child process sees, however Windows
  spells it. The SDK finds the Git it reads the revision with, and the tools
  `cx.tool` runs, this way.
- With the `testing` feature, `testing::context` and `testing::trusted` build a
  context for a directory without a runner, and `golden` compares JSON with a
  golden file. `Context::with_tools`, `with_environment` and `with_files`
  substitute tools, variables and files.

`Descriptor`, `Trust`, `Access` and `Determinism` describe a built-in extractor
in the `projections catalog`; other extractors don't need them.

## Correct in place

The runner reads the working tree, and a commit that is the clean `HEAD`, in
place: `root()` is then the user's checkout, which also holds ignored files
(`node_modules`, build output, editor files). Read the revision through the
context: `files()` lists the revision's own files, what Git lists for it
(tracked files and untracked ones it doesn't ignore), and `read_source` refuses
anything else in a checkout, naming the path, so an extraction depends only on
the revision. The runner lists those files before any prepare step runs
(`repository.files`), so `files()` is the same in place, in a workspace and in a
temporary copy; installed dependencies and generated files are never among them,
though they stay on disk for tools to read by path. Generated files that are
input reach the listing only as declared build outputs
(`repository.buildOutputs`). Don't walk `root()` yourself, and don't write
there: put build output in a `Scratch::temporary` directory, which a stopped
extraction can't leave in the user's checkout.

An extractor that only reads files this way can declare `access: Access::Files`.
The runner then reads commits straight from Git's object store with nothing on
disk, which is much faster on large repositories; `root()` is unavailable (it
panics, naming the extractor) and the context reads blobs with one
`git cat-file --batch` process. When the runner enforces a scope, files outside
it aren't listed and reading one fails, naming it. Tools that read the checkout
themselves need `Access::Checkout`.

Extractors should be deterministic: the same revision should give the same
extraction. Prefer sources that are, such as the project's compiler or
lockfiles, over timing or profiling data.
