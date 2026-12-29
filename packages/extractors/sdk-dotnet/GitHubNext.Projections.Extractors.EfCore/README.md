# GitHubNext.Projections.Extractors.EfCore

The `efcore-schema` extractor, built from public parts: an application's EF Core
relational model, drawn as a `database/v0` extraction.

`EfCoreSchema.ReadModel(request)` builds the project the definition names with
the repository's own `dotnet` and runs the prebuilt .NET helper in its own
process, which loads the application and reads its EF Core model with the
application's own EF Core. It gives a `SchemaModel`: the relational model's
`Tables`, `Columns`, `Keys`, `Indexes`, `CheckConstraints` and `ForeignKeys`,
and the entity model behind it, `EntityTypes` and their `Properties`, linked to
the tables and columns they map to by ID, so a convention can start from a CLR
type. A pre-exported snapshot, or a revision without what the inputs name, is an
extraction it gives as it is. How the helper hands the model over is the
extractor's own ([facts](../../../../docs/contracts/facts.md)); the model's
types are its public API.

`EfCoreSchema.Defaults()` are the extractor's stages, in order:
`efcore-schema/tables`, `columns`, `keys`, `indexes`, `check-constraints`,
`foreign-keys` and `limitations`, each named `efcore-schema/<stage>`
(`EfCoreSchema.StageTables` and so on) and made by a factory of its own
(`EfCoreSchema.Tables()` and so on). Each reads the context's `Model` and draws
into its `Graph`; the context holds data, never settings, so a stage with
settings takes them from the factory that makes it.
`EfCoreSchema.Draw(model, stages)` runs them and returns the extraction.
`EfCoreSchema.Run(stages)` is the whole extractor: it reads the model, runs the
stages and writes the extraction. The built-in is `EfCoreSchema.Run()` with
`Defaults` ([`cmd/efcore-schema`](../cmd/efcore-schema/Program.cs)).

## Extending

A house convention is a stage of its own, composed on top of `Defaults`. This
one says every table needs a primary key, and draws a finding, in a namespace of
its own, for each table without one:

```csharp
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.EfCore;

var conventions = new ExtensionNamespace("conventions", EfCoreSchema.Reserved);
var keyed = new Stage<SchemaContext>("tables-have-primary-keys", context =>
{
    var keyedTables = context.Model.Keys
        .Where(key => key.Primary)
        .Select(key => key.Table)
        .ToHashSet(StringComparer.Ordinal);
    foreach (var table in context.Model.Tables.Where(table => !keyedTables.Contains(table.Id)))
    {
        var finding = context.Graph.Draw(new Entity
        {
            Id = conventions.Id($"no-primary-key:{table.Id}"),
            Kind = "finding",
            Label = $"{table.Name} has no primary key",
        });
        context.Graph.Connect("flags", finding, table.Id);
    }
});

return EfCoreSchema.Run(EfCoreSchema.Defaults().After(EfCoreSchema.StageKeys, keyed));
```

Reading isn't a stage: `ReadModel` runs before the pipeline, because a snapshot
or a revision without the project has no model, and then the extraction is
returned as it is, with no stage run. `Run` is only that composition, so a
program that reads differently writes its own with the same parts:

```csharp
return Extractor.Run(request =>
{
    var read = EfCoreSchema.ReadModel(request);
    return read.Given ?? EfCoreSchema.Draw(read.Model!, stages);
}, keepReceivedJson: true);
```

The library carries the prebuilt .NET helper, which the build copies beside the
program (`projections-dotnet-helper/`), where `ReadModel` runs it from. Until
the .NET packages publish to NuGet
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
reference the library from a Projections checkout at the release you run
(`<ProjectReference Include="…/packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.EfCore/GitHubNext.Projections.Extractors.EfCore.csproj" />`),
and publish the helper there once first, with
`node packages/extractors/dotnet-support/scripts/publish.mjs` (the .NET 10 SDK
and NuGet access): the build copies what that publishes, and doesn't publish it
itself.

Built ahead of extraction by a prepare step, the program runs as a custom
extractor with the repository's .NET 10
(`"command": ["dotnet", "tools/Shop.Projections/bin/Release/net10.0/Shop.Projections.dll"]`),
with the `inputs` and `execution.environment` `efcore-schema` takes.

The built-in's items stay as `Defaults` draw them, which
`GitHubNext.Projections.Extractor.Testing`'s `Preservation.Compose` checks; the
library's tests
([`ExtendTests`](../test/GitHubNext.Projections.Extractors.EfCore.Tests/ExtendTests.cs))
run this example through it.
