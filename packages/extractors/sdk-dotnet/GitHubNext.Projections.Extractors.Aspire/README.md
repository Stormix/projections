# GitHubNext.Projections.Extractors.Aspire

The `aspire-app-model` extractor, built from public parts: the resources an
Aspire AppHost declares and how they depend on each other, read from its C#
source without building or running it, and drawn as an `architecture/v0`
extraction.

It reads the source itself, with no .NET SDK, compiler or network: a lexer, a
reader and an evaluator for the C# an AppHost is written in, and a reader of its
MSBuild project files. The
[`aspire-app-model` README](../../aspire-app-model/README.md#how-the-source-is-read)
describes how. It only reads the revision's files, so it needs no `--trust`.

## The core

What a stage works with is public:

- `AppModelContext` is what the stages build: the `Request`, the `Hosts`, then
  the `Extraction`.
- A `Host` is one AppHost: its `App` (an `AppHost`), the files that declare it
  with their `Sources`, and the `Helpers`, the other files of its project whose
  helper methods its calls are followed into.
- An `AppHost` has its `Directory`, `Label`, `Project` and `Files`, and once
  evaluated its `Resources` by key (each a `Resource` with its `Kind`, `Data`,
  `Endpoints`, `Calls`, whether it is `Conditional`, and where it is added), its
  `Edges` (`references`, `waits-for` and `parent`, each an `Edge` with the calls
  that make it, `Via`) and its `Unresolved` calls.
- `Kinds` is what kind of resource each `Add*` method adds: `Kinds.Aspire()`
  names Aspire's integrations' methods by name and suffix, and
  `Define(method, kind)` names a team's own, which come first. An `Add*` method
  it doesn't name adds a `resource`, with its method in `data.method`. A kind
  defined names the resource's kind only: its arguments are read, and a secret
  parameter's value redacted, as the method's own kind says.
- `AspireAppModel.DeclaresAppHost(source)` tells whether C# source declares an
  AppHost, and `AppHostId`, `ResourceId` and `RelationshipId` give the IDs the
  graph stage draws.

## Stages

`AspireAppModel.Defaults(options)` runs these stages over an `AppModelContext`,
in order:

| Stage                                         | What it does                                                                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aspire-app-model/hosts` (`StageHosts`)       | Finds the AppHosts among the C# files `Include` and `Exclude` select (and test projects' when `IncludeTests`), with their projects, the `const` fields their names may be, and their helper files |
| `aspire-app-model/evaluate` (`StageEvaluate`) | Evaluates each AppHost's files with the resource kinds it was made with into its resources, their relationships and the calls it can't resolve                                                    |
| `aspire-app-model/graph` (`StageGraph`)       | Draws each AppHost as a boundary around its resources and relationships; a revision without one is absent                                                                                         |

Each stage has a factory that makes it:
`AspireAppModel.Hosts(include, exclude, includeTests)`, `Evaluate(kinds)` and
`Graph()`. `Defaults(options)` builds the pipeline from them, giving the hosts
stage its part of `AspireOptions`, which `AspireOptions.Read(definition)` reads
once from the definition's inputs (`include`, `exclude`, `includeTests`), and
the evaluate stage Aspire's kinds (`Kinds.Aspire()`); no stage reads the inputs
while it runs. `AspireAppModel.Extract(request, compose)` reads the options,
runs the pipeline `compose(options)` makes and returns the extraction;
`Run(compose)` runs it as an extractor process. The built-in is
`AspireAppModel.Run()` with `Defaults`
([`cmd/aspire-app-model`](../cmd/aspire-app-model/Program.cs)).

## Extending

A team's integration packages add resources with methods of their own, which the
built-in draws as plain `resource`s. The evaluate stage made with their kinds
names them; a stage after it can change what was read (a resource's `Kind` or
`Data`, an `AppHost`'s `Edges`):

```csharp
using GitHubNext.Projections.Extractors.Aspire;

var integrations = Kinds.Aspire().Define("AddAcmeBus", "broker").Define("AddAcmeLedger", "database-server");
return AspireAppModel.Run(options =>
    AspireAppModel.Defaults(options).Replace(AspireAppModel.StageEvaluate, AspireAppModel.Evaluate(integrations)));
```

Every resource keeps its ID and what the built-in reads of it, so a comparison
with the built-in's extraction lines up, which
`GitHubNext.Projections.Extractor.Testing`'s `Preservation.Compose` checks; the
library's tests
([`ExtendTests`](../test/GitHubNext.Projections.Extractors.Aspire.Tests/ExtendTests.cs))
run this example through it.

Until the .NET packages publish to NuGet
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
reference the library from a Projections checkout at the release you run
(`<ProjectReference Include="…/packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Aspire/GitHubNext.Projections.Extractors.Aspire.csproj" />`).
Built ahead of extraction by a prepare step, the program runs as a custom
extractor on .NET 10
(`"command": ["dotnet", "tools/Shop.Projections/bin/Release/net10.0/Shop.Projections.dll"]`),
with the `inputs` `aspire-app-model` takes.

## Tests

`dotnet test --project test/GitHubNext.Projections.Extractors.Aspire.Tests`
(from `packages/extractors/sdk-dotnet`) runs the reader's tests on focused
snippets (`ReaderTests`, `MemberAccessTests`), every output the built-in pins
for its fixtures, byte for byte (`GoldenTests`), and the conformance test
(`ExtendTests`).
