---
description: The Elixir extractor SDK (Elixir 1.16+, Elixir and OTP alone), its conformance driver and tests
---

# The Elixir extractor SDK

`githubnext_projections`, the extractor SDK for Elixir, is being built in slices
([#1787](https://github.com/githubnext/projections/issues/1787), the plan in
[extractor SDKs](../../../docs/design/proposals/extractor-sdks.md)). It passes
the core tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/elixir.yaml`; the cases Elixir rules out are declared in
[`gaps.json`](../../schemas/fixtures/sdk/gaps.json)). It isn't published yet.

It needs Elixir 1.16 or later, the oldest Elixir that still receives security
patches, on Erlang/OTP 25 or later (Elixir 1.16 runs on OTP 24 to 26, and the
SDK writes floats as OTP 25 first could), and depends on nothing else. Why it is
built this way is
[decision 0087](../../../.decisions/0087-elixir-sdk-elixir-and-otp-alone.md).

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

Until it is on Hex, add it from the repository, at the tag of the Projections
release that runs your extractor:

```elixir
{:githubnext_projections,
 git: "https://github.com/githubnext/projections.git",
 tag: "vVERSION",
 sparse: "packages/extractors/sdk-elixir"}
```

## Modules

- `Projections.Extractor`: the entry point (`run/2`, `fail/2`, and `log/1`,
  which writes diagnostics to stderr), and `normalize/1`, which reads an
  extraction as the runner does.
- `Projections.Request`: the request, its accessors (`root/1`, `files/1`,
  `inputs/1`, `trusted?/1` …), the subject's anchors (`subject_exists?/2`,
  `subject_matches?/2`), warnings (`warn/2`), tools run with bounded output
  (`run/4`), and the finished extraction (`finish/2`, `write/3`). A request
  keeps what the extractor reports to it, so any process may read it and warn
  through it. A commit the runner gives as Git objects, with nothing on disk
  (`repository.mode` `git-objects`), is listed from its tree.
- `Projections.Diagnostic`: a located message, for a warning or the first error
  of a failure.
- `Projections.Pipeline` and `Projections.Stage`: pipelines of named stages over
  a context of a library's own type, each stage a function from the context to
  the next one, which a team extends by name (`insert_before/3`,
  `insert_after/3`, `replace/3`, `without/2`).
- `Projections.JSON`: JSON read strictly, as the Engine reads it (a member given
  twice, a lone surrogate or a number no float holds is an error), and written
  with members in order of key. Elixir's own `JSON` arrived in 1.18, past the
  oldest Elixir still supported, and keeps the last of a member given twice.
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

## Generated and hand-written

`tools/sdkgen` generates `contract.ex`, `messages.ex`, `token_weights.ex`,
`schema/` and `domains/` under `lib/projections` from the SDK contract
([`contract.json`](../../schemas/fixtures/sdk/contract.json)) and the published
schemas, as `mix format` writes them, with no Elixir needed; don't edit them,
`tools fix --only sdkgen` regenerates them. They are data: each record's fields
and their JSON names, which `Projections.Record` reads and writes. Everything
else is written by hand. `conformance/` is the suite's driver, compiled only
with `MIX_ENV=conformance`, and `test/` the SDK's own tests.

## Building and testing

`mix test` runs the SDK's tests (`npm run test:elixir`), and
`npm run test:sdk-conformance` runs the shared cases through the driver.
`npm run check:elixir` checks that the sources are formatted as `mix format`
formats them and compile, the driver's too, with every warning an error. None of
them fetches a package: the SDK has no dependencies, so Mix never needs Hex.
