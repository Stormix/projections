# GitHubNext.Projections.Extractors.PublicApi

The `dotnet-public-api` extractor, built from public parts: a C# project's
effective public API, drawn as an `api/v0` extraction.

`DotnetPublicApi.ReadModel(request)` builds the project the definition names
with the repository's own `dotnet`, which reports its exact compiler arguments,
and runs the prebuilt .NET helper in its own process, which replays them with
the Roslyn of the SDK that ran the build, the project's source generators
included. It gives an `ApiModel`: the `Project` the definition names, the
`Assembly` it compiles, and its `Declarations`, every public or protected type
and member a caller can name, each with its `Symbol` kind, metadata `Name`,
`Parent` (the assembly, or its type), `Signature`, `api/v0` `Contract` and the
`Sites` it is declared at, in the compiler's order (one for each part of a
partial type). A pre-exported snapshot, a revision without the project, or a
Windows-only project this operating system can't build, is an extraction it
gives as it is. How the helper hands the model over is the extractor's own
([facts](../../../../docs/contracts/facts.md)); the model's types are its public
API.

`DotnetPublicApi.Defaults()` are the extractor's stages, in order:
`dotnet-public-api/assembly` and `dotnet-public-api/declarations`
(`DotnetPublicApi.StageAssembly` and `StageDeclarations`), each made by a
factory of its own (`DotnetPublicApi.Assembly()` and `Declarations()`). Each
reads the context's `Model` and draws into its `Graph`; the context holds data,
never settings, so a stage with settings takes them from the factory that makes
it. The context's `Metadata` holds the project and the ecosystem, `dotnet`,
which compatibility judges the contracts by.
`DotnetPublicApi.Draw(model, stages)` runs them and returns the extraction.
`DotnetPublicApi.Run(stages)` is the whole extractor: it reads the model, runs
the stages and writes the extraction. The built-in is `DotnetPublicApi.Run()`
with `Defaults`
([`cmd/dotnet-public-api`](../cmd/dotnet-public-api/Program.cs)).

## Extending

A house convention is a stage of its own, composed on top of `Defaults`. This
one marks, in a namespace of its own, each declaration the team hides from
IntelliSense with `[EditorBrowsable(EditorBrowsableState.Never)]`, which a
contract's `attributes` name:

```csharp
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.PublicApi;

const string Hidden = "System.ComponentModel.EditorBrowsableAttribute(System.ComponentModel.EditorBrowsableState.Never)";
var conventions = new ExtensionNamespace("conventions", DotnetPublicApi.Reserved);
var hidden = new Stage<ApiContext>("hidden-declarations", context =>
{
    foreach (var declaration in context.Model.Declarations)
    {
        var attributes = declaration.Contract["attributes"]?.AsArray().Select(attribute => attribute?.GetValue<string>()) ?? [];
        if (!attributes.Contains(Hidden))
        {
            continue;
        }

        var mark = context.Graph.Draw(new Entity
        {
            Id = conventions.Id($"hidden:{declaration.Id}"),
            Kind = "mark",
            Label = $"{declaration.Name} is hidden from IntelliSense",
        });
        context.Graph.Connect("marks", mark, declaration.Id);
    }
});

return DotnetPublicApi.Run(DotnetPublicApi.Defaults().After(DotnetPublicApi.StageDeclarations, hidden));
```

Reading isn't a stage: `ReadModel` runs before the pipeline, because a snapshot
or a revision without the project has no model, and then the extraction is
returned as it is, with no stage run. `Run` is only that composition, so a
program that reads differently writes its own with the same parts:

```csharp
return Extractor.Run(request =>
{
    var read = DotnetPublicApi.ReadModel(request);
    return read.Given ?? DotnetPublicApi.Draw(read.Model!, stages);
}, keepReceivedJson: true);
```

The library carries the prebuilt .NET helper, which the build copies beside the
program (`projections-dotnet-helper/`), where `ReadModel` runs it from. Until
the .NET packages publish to NuGet
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
reference the library from a Projections checkout at the release you run
(`<ProjectReference Include="…/packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.PublicApi/GitHubNext.Projections.Extractors.PublicApi.csproj" />`),
and publish the helper there once first, with
`node packages/extractors/dotnet-support/scripts/publish.mjs` (the .NET 10 SDK
and NuGet access): the build copies what that publishes, and doesn't publish it
itself.

Built ahead of extraction by a prepare step, the program runs as a custom
extractor with the repository's .NET 10
(`"command": ["dotnet", "tools/Shop.Projections/bin/Release/net10.0/Shop.Projections.dll"]`),
with the `inputs` and `execution.environment` `dotnet-public-api` takes.

The built-in's items stay as `Defaults` draw them, which
`GitHubNext.Projections.Extractor.Testing`'s `Preservation.Compose` checks; the
library's tests
([`ExtendTests`](../test/GitHubNext.Projections.Extractors.PublicApi.Tests/ExtendTests.cs))
run this example through it.
