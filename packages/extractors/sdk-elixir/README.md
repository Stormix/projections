---
description: The Elixir extractor SDK (Elixir 1.16+, Elixir and OTP alone), its conformance driver and tests
---

# The Elixir extractor SDK

`githubnext_projections`, the extractor SDK for Elixir, is being built in slices
([#1787](https://github.com/githubnext/projections/issues/1787), the plan in
[extractor SDKs](../../../docs/design/proposals/extractor-sdks.md)). It passes
every tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/elixir.yaml`; the cases Elixir rules out are declared in
[`gaps.json`](../../schemas/fixtures/sdk/gaps.json)). It isn't on Hex yet: each
release attaches its Hex package ([installing](#installing)).

It needs Elixir 1.16 or later, the oldest Elixir that still receives security
patches, on Erlang/OTP 25 or later (Elixir 1.16 runs on OTP 24 to 26, and the
SDK writes floats as OTP 25 first could), and depends on nothing else. Why it is
built this way is [below](#why-it-is-built-this-way).

```elixir
Projections.Extractor.run(fn request ->
  entities =
    for path <- Projections.Request.files(request), Path.basename(path) == "mix.exs" do
      %{"id" => "project:" <> path, "kind" => "project", "label" => Path.dirname(path)}
    end

  %{entities: entities}
end)
```

`Projections.Extractor.run/2` reads the request on stdin, runs the function and
[publishes](../../../docs/contracts/extractor-result.md) its extraction to the
file the request names, so stdout is free for any output (`mix run` prints what
it compiles there), or else to stdout. The function returns the extraction's
fields as a map or keyword list (`entities:`, `relationships:`, `schema:`,
`metadata:`, `missing_inputs:` …) or a `Projections.Schema.Extraction`; its
items are maps with the protocol's keys, or `Projections.Schema.Entity` and
`Projections.Schema.Relationship` records, in a list or a map keyed by ID. The
SDK checks them, lists them in order of ID and fills in the subject's presence.

An error the extractor doesn't rescue is reported in the SDK's words alone: a
pull request or CI artifact shows which stage failed, how a tool
`Projections.Request.run/4` ran ended, or the exception's type
(`The extractor failed with RuntimeError`), and where the whole error is, never
its message, which can hold a tool's output or a secret. **To share why, fail
with a reason in your own words**, keeping tool output and secrets out of it:
`Projections.Extractor.fail("No mix.exs in the project: set inputs.project")`.
`Projections.Extractor.run(extract, summaries: :messages)` designates your
exceptions' messages for output instead: you are then responsible for none of
them holding a tool's output or a secret, and a tool's error still says only the
SDK's words. Either way, a tool run with a `purpose:`, what the extractor was
doing in your words, leads the summary with it
(`Building the application failed: mix exited with exit code 1`). The summary
follows an exception's `cause` field, where it holds another exception, as
`Projections.StageFailedError`'s does.

## Installing

Until it is on Hex
([Hex publishing](../../../docs/maintainers/hex-publishing.md)), add it from the
repository, at the tag of the Projections release that runs your extractor:

```elixir
{:githubnext_projections,
 git: "https://github.com/githubnext/projections.git",
 tag: "vVERSION",
 sparse: "packages/extractors/sdk-elixir"}
```

Every release also attaches the package Hex will publish,
`githubnext_projections-VERSION.tar`, with its `.sha256` and the release's
attestation. To build without reaching GitHub, unpack its `contents.tar.gz` into
a directory and depend on that with `path:`:

```sh
mkdir -p deps-local/githubnext_projections
tar -xOf githubnext_projections-VERSION.tar contents.tar.gz | tar -xz -C deps-local/githubnext_projections
```

```elixir
{:githubnext_projections, path: "deps-local/githubnext_projections"}
```

## Modules

- `Projections.Extractor`: the entry point (`run/2`, `fail/2`, and `log/1`,
  which writes diagnostics to stderr), and `normalize/1`, which reads an
  extraction as the runner does.
- `Projections.Request`: the request, its accessors (`root/1`, `files/1`,
  `inputs/1`, `trusted?/1` …), the subject's anchors (`subject_exists?/2`,
  `subject_matches?/2`), warnings (`warn/2`), the revision's files read safely
  (`read_file/3`, `read_text!/3`, `resolve_path/3`), tools run with bounded
  output (`run/4`), token estimates (`estimate_tokens/3`), and the finished
  extraction (`finish/2`, `write/3`). A request keeps what the extractor reports
  to it, so any process may read it and warn through it.
- `Projections.Diagnostic`: a located message, for a warning or the first error
  of a failure.
- `Projections.Pipeline`, `Projections.Stage`, `Projections.Graph` and
  `Projections.Namespace`: pipelines of named stages over a context of a
  library's own type, each stage a function from the context to the next one,
  which a team extends by name (`insert_before/3`, `insert_after/3`,
  `replace/3`, `without/2`), and the items they draw, kept once by ID.
- `Projections.CanonicalJSON`, `Projections.Basis` and
  `Projections.Generations`: canonical JSON and generated values.
- `Projections.Tokens`: token estimates, a port of the reference estimator.
- `Projections.Testing`: a request for a fixture directory, golden files, and
  `Projections.Testing.Preservation.compose/3`, the check that an extension
  keeps every item of the built-in it extends.
- `Projections.JSON`: JSON read strictly, as the Engine reads it (a member given
  twice, a lone surrogate or a number no float holds is an error), and written
  with members in order of key. Elixir's own `JSON` arrived in 1.18, past the
  oldest Elixir still supported, and keeps the last of a member given twice.
  `Projections.Request.write/3` writes a number past JavaScript's safe-integer
  range in an item's `data` or the `metadata` (an integer, or an integer-valued
  float such as `1.0e308`) as an
  [exact number](../../../docs/contracts/extractions.md#exact-numbers),
  `{"exactNumber": "9223372036854775807"}`, and escapes a real object that looks
  like one with `~`, so an extractor never builds the form.
  `Projections.Generations` reads a replayed value's exact numbers back as
  numbers (a `Projections.ExactNumbers.Held` for a double's text no float holds,
  such as `1e+400`).
- `Projections.Schema`: the protocol's records (`Extraction`, `Entity`,
  `Relationship`, `Evidence`, the request's `Request` …), structs whose fields
  are the protocol's in snake_case. `from_json/1` reads one leniently, keeping
  the fields this SDK doesn't know in `extra`, and `to_json/1` writes it back as
  it was read.
- `Projections.Domains`: each domain schema's kinds, what their `data` holds,
  and a constructor per kind (`Projections.Domains.Database.column/3`).
- `Projections.Written`: an `api/v0` declaration's signature and written form,
  built together a fragment at a time (`push/3`, `signature/1`, `fragments/1`),
  and a written form's text (`text/2`).
- `Projections.Contract`: the contract's constants (`protocol_version/0`,
  `max_warnings/0` …).

## Reading the revision's files

Erlang opens a file by its path and can't refuse a symlink at the open itself,
so the SDK reads a revision on disk only from the copy with no links in it that
the runner makes for an extractor whose definition names every operating system
in `extractor.linkFree`
([#1853](https://github.com/githubnext/projections/pull/1853)):

```json
"extractor": {"command": ["elixir", "tools/extract/extract.exs"], "access": "files", "linkFree": ["linux", "macos", "windows"], "sources": ["tools/extract"]}
```

Without the copy, `Projections.Request.read_file/3` refuses rather than risks
reading outside the revision. A commit the runner gives as Git objects
(`repository.mode` `git-objects`) is listed from its tree and read with
`git cat-file`, a symbolic link listed but never read. Either way, a file is
read only when it is one of the revision's own files, within the declared scope.
Tools still run in the revision's directory (`resolve_path/3` names one, never
through a symlink).

## Generated and hand-written

`tools/sdkgen` generates `contract.ex`, `messages.ex`, `token_weights.ex`,
`schema/` and `domains/` under `lib/projections` from the SDK contract
([`contract.json`](../../schemas/fixtures/sdk/contract.json)) and the published
schemas, as `mix format` writes them, with no Elixir needed; don't edit them,
`tools fix --only sdkgen` regenerates them. They are data: each record's fields
and their JSON names, which `Projections.Record` reads and writes. Everything
else is written by hand. `conformance/` is the suite's driver, compiled only
with `MIX_ENV=conformance`, and `test/` the SDK's own tests.

## The built-ins' libraries and programs

Beside the SDK are the Elixir built-ins' libraries, each a Mix project of its
own that depends on the SDK, and their programs:

- [`elixir/`](elixir/README.md), `githubnext_projections_elixir`: the reader of
  Elixir source the built-ins share.
- [`ecto/`](ecto/README.md), `githubnext_projections_ecto`: the core of
  [`ecto-schema`](../ecto-schema/README.md).
- [`phoenix/`](phoenix/README.md), `githubnext_projections_phoenix`: the core of
  [`phoenix-routes`](../phoenix-routes/README.md).
- `cmd/<id>/main.exs`: each built-in's program, its library's default
  composition, which the CLI runs with the machine's Elixir until the libraries
  publish to hex.pm
  ([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).

## Why it is built this way

Every extractor SDK follows
[decision 0111](../../../.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md):
it depends on its language alone, generates its types with `tools/sdkgen`, and
follows its language's idioms. What that means here:

The Elixir extractor SDK, the Hex package `githubnext_projections`, depends on
Elixir and OTP alone and needs Elixir 1.16 or later on Erlang/OTP 25 or later.
Its core carries its own strict JSON reader and writer. Its types are structs,
generated by `tools/sdkgen` as data (each field's name, JSON name and shape) for
a hand-written `use Projections.Record` to read and write. Its names follow
Elixir's idioms:

- Modules under `Projections` (`Projections.Extractor`, `Projections.Request`,
  `Projections.Pipeline`), as the Python SDK, `githubnext-projections`, is
  imported as `projections`; a built-in's library is
  `Projections.Extractors.<Name>` in a package of its own,
  `githubnext_projections_<ecosystem>`.
- Functions in snake_case taking the request first (`Request.root(request)`), a
  predicate ending with `?` (`Request.trusted?/1`, `Request.subject_exists?/2`)
  and a function that raises where another returns an error with `!`
  (`Request.read!/2` beside `Request.read/2`); options as a keyword list
  (`Extractor.run(extract, summaries: :messages)`); exceptions named `…Error`;
  constants as `Projections.Contract`'s functions (`Contract.max_warnings()`).
- `Pipeline.insert_before/3` and `insert_after/3` for the contract's `before`
  and `after`: `after` is a reserved word in Elixir.

### Why

- **Elixir and OTP alone.** Each SDK's core depends on its standard library
  alone
  ([the proposal](../../../docs/design/proposals/extractor-sdks.md#consumption-in-our-own-builds)),
  so a team adds the SDK and fetches nothing else, and our builds need nothing
  from Hex, which the committed registry doesn't serve
  ([0013](../../../.decisions/0013-committed-registry.md)).
- **Elixir 1.16.** It is the oldest Elixir that still receives security patches
  (1.16 to 1.19 do, and 1.20 bug fixes). It runs on OTP 24 to 26; the SDK writes
  a float's shortest form, which OTP 25 added, so OTP 25 is the floor. CI tests
  the floor and the newest release.
- **A JSON reader of its own.** Elixir's `JSON` arrived in 1.18 and OTP's `json`
  in 27, so either would raise the floor past two supported Elixirs, and both
  keep the last of a member given twice, which the Engine refuses. The writer is
  needed anyway: canonical JSON and items in order of their IDs' UTF-16 code
  units are the SDK's own.
- **Structs from data.** A generated file carries no logic a reader would step
  through (the proposal's rule): the generated modules list fields, and one
  hand-written macro defines the struct, `from_json/1` (lenient: a field it
  doesn't know is kept in `extra`) and `to_json/1` (exact).
- **Tools through `/bin/sh` on POSIX.** An Erlang port gives a program a pipe
  for stdin and one for stdout, can't close the first while reading the second,
  and can't read stderr. So the tool runner starts a tool through a fixed `sh`
  script that opens its stdin from a file and its stderr to a file and `exec`s
  its argument list as given, never parsing it. On Windows the tool starts
  directly, its stderr going to the run's log.

- **Reads only from the runner's copy with no links in it.** Erlang opens a file
  by its path, with no `openat` or `O_NOFOLLOW`, so it can't refuse a link at
  the open itself, as reads of the analyzed checkout must
  ([0073](../../../.decisions/0073-reads-open-relative-to-each-directory.md)). A
  check of each component before the open would leave the window 0073 closes. So
  the SDK reads a commit given as Git objects through `git cat-file`, and a
  revision on disk only from the copy the runner makes when the definition names
  every operating system in `extractor.linkFree`; without one it refuses, as the
  Java SDK does where it can't open safely.

### What follows

- An Elixir built-in's library (the planned `phoenix-routes` and `ecto-schema`)
  lives in a Mix project of its own beside the SDK and may depend only on it,
  Elixir and OTP.
- A port reports a process a signal stopped as exit status 128 and the signal's
  number, and Elixir has no exception that holds several, so the conformance
  cases that need either are declared gaps.
- An Elixir extractor that reads the revision's files declares
  `"linkFree": ["linux", "macos", "windows"]`, so the runner copies the files it
  may read on every run.
- A team on Elixir 1.15 or earlier, or OTP 24, can't use the SDK; both are out
  of upstream support.

### Rejected alternatives

- Elixir's `JSON` (1.18) or Jason: a floor past supported Elixirs, or a
  dependency for every team at a version that may clash with theirs, and neither
  refuses a member given twice.
- A namespace after the package's name (`GithubnextProjections`) or GitHub's
  (`GitHubNext.Projections`): longer at every call for no clarity, where
  `Projections` reads as Python's module does.
- Atoms for enums and keys: JSON's strings round-trip exactly and never grow the
  atom table from a request's data.

## Building and testing

`mix test` runs the SDK's tests, and each library's in its own directory
(`npm run test:elixir` runs them all), and `npm run test:sdk-conformance` runs
the shared cases through the driver. `npm run check:elixir` checks that the
sources are formatted as `mix format` formats them and compile, the driver's
too, with every warning an error. None of them fetches a package: the SDK has no
dependencies, so Mix never needs Hex.
