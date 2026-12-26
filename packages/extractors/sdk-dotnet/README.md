---
description: The .NET extractor SDK (net10.0, the base class library alone), its tests and, as they land, its libraries
---

# The .NET extractor SDK

`GitHubNext.Projections.Extractor`, the extractor SDK for .NET, is being built
in phases
([the plan](../../../docs/design/proposals/extractor-sdks.md#phase-1-the-net-sdk-and-its-libraries)).
It targets `net10.0` and depends on the base class library alone, and it passes
every tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/dotnet.yaml`; the cases its types rule out are declared in
[`gaps.json`](../../schemas/fixtures/sdk/gaps.json)). Its packages aren't
published yet.

```csharp
using GitHubNext.Projections.Extractor;

return Extractor.Main(request =>
{
    var entities = request.Files()
        .Where(path => path.EndsWith(".csproj", StringComparison.Ordinal))
        .Select(path => new Entity { Id = $"project:{path}", Kind = "project", Label = path })
        .ToList();
    return new Extraction { ProtocolVersion = 0, Schema = "graph/v0", Entities = entities, Relationships = [] };
});
```

An exception the extractor doesn't catch is reported in the SDK's words alone: a
pull request or CI artifact shows which stage failed, how a tool `Request.Run`
ran ended, or the exception's type
(`The extractor failed with System.InvalidOperationException`), and where the
whole error is, never its message, which can hold a tool's output or a secret.
**To share why, throw `Extractor.Fail` with a reason in your own words**,
keeping tool output and secrets out of it:
`throw Extractor.Fail("No App.csproj in the project: set inputs.project");`.
`Extractor.Main(extract, summaries: Summaries.Messages)` designates your
exceptions' messages for output instead: you are then responsible for none of
them holding a tool's output or a secret, and a tool's error still says only the
SDK's words. Either way, a tool run with a `ToolCommand.Purpose`, what the
extractor was doing in your words, leads the summary with it
(`Building the application failed: dotnet exited with exit code 1`); you are
responsible for it holding no tool output and no secret.

On Windows, a tool resolved to a `.cmd` or `.bat` file (including a bare name
found through `PATHEXT`) refuses arguments containing `" % & | < > ^ !` or a
line break. The error identifies the argument's position, not its contents:
those characters cannot be passed literally to a batch file. Use a program
rather than a batch file, or explicitly run `cmd.exe` with an authored command
line.

- `GitHubNext.Projections.Extractor`: the entry point (`Extractor.Main`,
  `Extractor.Fail`); the request, its accessors, the revision's files and the
  subject's anchors; warnings and failures; paths read inside the revision and
  tools run with bounded output (`Request.ReadText`, `Request.Run`); canonical
  JSON, generated values and token estimates; pipelines of stages
  (`Pipeline<TContext>`, `Stage<TContext>`, `Graph`).
- `GitHubNext.Projections.Extractor.Testing`: the extension conformance harness
  (`Preservation.Compose`).
- `GitHubNext.Projections.Extractors.DotnetServices`, `.EfCore` and
  `.PublicApi`: the libraries of the .NET built-ins (`dotnet-di`,
  `efcore-schema` and `dotnet-public-api`). Each holds the
  [fact kinds](../../../docs/contracts/facts.md#kinds) the .NET helper gathers
  for it, typed (`EfCoreFacts.Kinds`), the built-in's named stages and
  `Defaults` (the READMEs of
  [`.DotnetServices`](GitHubNext.Projections.Extractors.DotnetServices/README.md),
  [`.EfCore`](GitHubNext.Projections.Extractors.EfCore/README.md) and
  [`.PublicApi`](GitHubNext.Projections.Extractors.PublicApi/README.md)).
- [`GitHubNext.Projections.Extractors.Dotnet/`](GitHubNext.Projections.Extractors.Dotnet/README.md):
  the orchestration the .NET built-ins' libraries will share around the prebuilt
  helper (the project's build, the helper in its own process and failure
  reporting), ported from `dotnet-support`. It is internal source, compiled into
  each library that uses it, and into its tests.

`GitHubNext.Projections.Extractors.Dotnet/Facts/` isn't a package: it is the
.NET extractors' private [facts](../../../docs/contracts/facts.md) format, the
helper's JSON, read by `internal` source each of them compiles in.

`tools/sdkgen` generates `GitHubNext.Projections.Extractor/Contract/` (the
contract's constants, shared messages and token weights) and
`GitHubNext.Projections.Extractor/Schema/` (the protocol's and domain schemas'
types) from the SDK contract
([`contract.json`](../../schemas/fixtures/sdk/contract.json)) and the published
schemas, and the facts types from their schemas in `Facts/schemas`; don't edit
them, `tools fix --only sdkgen` regenerates them. Everything else is written by
hand. `conformance/` is the suite's driver, and `test/` the SDK's own tests.

## Building and testing

`global.json` pins the .NET SDK this directory builds with; packages restore
through the repository's `nuget.config`.

```sh
tools test packages/extractors/sdk-dotnet       # dotnet test of GitHubNext.Projections.slnx
tools check --only dotnet                       # dotnet format --verify-no-changes, and a build with warnings as errors
tools test sdk-conformance                      # every SDK's conformance driver, this one's included
tools fix --only dotnet-format                  # dotnet format
```

Every project builds with warnings as errors and enforces the code style in
`.editorconfig`, so a build fails on what `dotnet format` would change. Restores
are locked: after changing a package version in `Directory.Packages.props`, run
`dotnet restore --force-evaluate` to update each `packages.lock.json`.

`cmd/<built-in>` is each .NET built-in's program, its library's `Defaults` as an
extractor process. `node packages/extractors/dotnet-support/scripts/publish.mjs`
publishes them, framework-dependent on .NET 10, into `cmd/publish/` beside the
prebuilt helper, and the CLI embeds them (`helpers/dotnet-programs`),
first-party assemblies only. Without this SDK at build time the CLI is built
without them, and the built-ins they draw say so.
