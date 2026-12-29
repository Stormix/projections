# GitHubNext.Projections.Extractors.DotnetServices

The `dotnet-di` extractor, built from public parts: the services a .NET
application registers, read from its executed service collection, and the
constructor graph the container composes from them, drawn as an
`architecture/v0` extraction with the `dependency-injection/v0` vocabulary.

`DotnetDi.ReadModel(request)` checks `inputs.appConfiguration`, builds the
project the definition names with the repository's own `dotnet` and runs the
prebuilt .NET helper in its own process. The helper builds the application's
host the way `dotnet ef` finds it (or calls an explicit factory), without
starting it, and reads its complete `IServiceCollection` by reflection, with the
application's own Microsoft.Extensions.DependencyInjection. Whatever your own
conventions register (an `AddAcme…()` extension method, assembly scanning) is
already there, because it ran. It gives a `ServicesModel`:

- `Registrations`, in the collection's order: each `Registration`'s `Service`
  type, `Lifetime`, key (`Key`, its stable identity, null when the key has none,
  such as an object compared by reference, and `KeyLabel`, how C# writes it),
  and what it binds the service to (`Binding`): an `Implementation` type, an
  instance of one, or a `Factory`, named by its source (`Binds`, `Shown`), never
  by a name the compiler makes up.
- `Types`, by ID (`Assembly:Namespace.Type`): each service and implementation
  type's `Label` and `Name`, `Namespace` and `Assembly`, `BaseTypes` and
  `Interfaces` (`Implements(id)`, `ArgumentsOf(id)` for a generic interface),
  the `Attributes` declared on it (`Attribute(id)`, with constructor and named
  arguments as `TypedConstant`s, an array's elements in its `Items`, read
  without running them), and, for a closed type a type registration binds, its
  public `Constructors` and what each `ConstructorParameter` asks for.

A pre-exported snapshot, or a revision without what the inputs name, is an
extraction it gives as it is. How the helper hands the collection over is the
extractor's own ([facts](../../../../docs/contracts/facts.md)); the model's
types are its public API.

`DotnetDi.Defaults()` are the extractor's stages, in order:

| Stage                       | What it draws                                                                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dotnet-di/registrations`   | Each registration, the service it registers (the first time) and the service's `registration` link to it, whose `ordinal` is its place among the service's registrations.               |
| `dotnet-di/implementations` | The implementation type each type or instance registration binds its service to, and the registration's `implements` link to it.                                                        |
| `dotnet-di/dependencies`    | Each dependency of a constructed implementation (`dependsOn`, derived): the container's own constructor selection over the services drawn so far, and those it can't construct, listed. |
| `dotnet-di/limitations`     | `metadata.limitations`: what the extraction always leaves out.                                                                                                                          |

Each reads the context's `Model` and draws through the `ServicesContext`, which
draws as the built-in does, so an extension's items read alike:
`Register(registration)` (`Registration.OfType`, `OfFactory`, `WithKey`),
`Implementation(registration, type)`, `AddEntity`, `Link` and `Derive` (a
relationship derived by the container's rules), `Entity(id)` for a copy of one,
`Change(id, label, data)` to change its label or data (never its ID), and
`Remove(id)` with its relationships. `Dependency(parameter)` and
`Constructor(type)` approximate the container's resolution over the services
drawn so far: a registration a stage adds before `dotnet-di/dependencies` serves
constructors as the collection's own do. It isn't an exact activation check: the
container also injects an empty sequence for an `IEnumerable<T>` nothing serves,
which this counts as unserved. `DotnetDi.ServiceId`, `ImplementationId` and
`EdgeId` write the built-in's IDs; items an extension adds use an ID prefix of
its own, never the built-in's (`service:`, `implementation:`, and `edge:` for
relationships). The context holds data, never settings: a stage with settings
(the attribute a convention reads, say) takes them from the factory that makes
it, as each of the built-in's stages is made by its own
(`DotnetDi.Registrations()` and so on).

`DotnetDi.Draw(model, stages)` runs the stages and returns the extraction.
`DotnetDi.Run(stages)` is the whole extractor: it reads the collection, runs the
stages and writes the extraction. The built-in is `DotnetDi.Run()` with
`Defaults` ([`cmd/dotnet-di`](../cmd/dotnet-di/Program.cs)).

## Extending

A team's conventions are stages of its own, composed on top of `Defaults`.
Fernhollow, an invented company, registers its message handlers by scanning an
assembly, as Scrutor does, and each handler declares its module with
`[Module("Billing")]`. Its `AddFernhollowClient<T>()` registers a typed client
through a factory, which the container can't see into, though the team knows it
creates each client over the shared `IChannel`. These stages draw each module,
with the registrations it provides, and each client factory's dependency on the
channel:

```csharp
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.DotnetServices;

const string Module = "Fernhollow:Fernhollow.Platform.ModuleAttribute";
const string Client = "Fernhollow:Fernhollow.Platform.FernhollowServiceCollectionExtensions::AddFernhollowClient<";

static Stage<ServicesContext> Modules(string attribute) => new("fernhollow-modules", context =>
{
    var provided = context.Registered
        .Select(registered => (registered.Id, Name: context.Model.Type(registered.Registration.Constructed ?? "")?.Attribute(attribute)?.Arguments is [var name, ..] ? name.Text : null))
        .Where(each => each.Name is not null)
        .ToList();
    foreach (var (registration, name) in provided)
    {
        var module = $"fernhollow-module:{name}";
        context.AddEntity(module, "module", name!, []);
        context.Link("provides", module, registration, []);
    }
});

static Stage<ServicesContext> Clients() => new("fernhollow-clients", context =>
{
    var factories = context.Registered
        .Where(registered => registered.Registration.Factory?.Binds.StartsWith(Client, StringComparison.Ordinal) == true)
        .Select(registered => (registered.Id, registered.Registration.Factory!.Shown))
        .ToList();
    var channel = DotnetDi.ServiceId("Fernhollow:Fernhollow.Platform.IChannel", DotnetDi.Unkeyed);
    foreach (var (registration, shown) in factories)
    {
        var factory = $"fernhollow-client:{registration}";
        context.AddEntity(factory, DotnetDi.ImplementationKind, shown, new JsonObject { ["factory"] = shown });
        context.Link(DotnetDi.Implements, registration, factory, []);
        var data = new JsonObject { ["parameter"] = "channel", ["injection"] = "factory", ["collection"] = false, ["optional"] = false };
        context.Derive(DotnetDi.DependsOn, factory, channel, "channel", data);
    }
});

return DotnetDi.Run(DotnetDi.Defaults().After(DotnetDi.StageDependencies, Modules(Module), Clients()));
```

Reading isn't a stage: `ReadModel` runs before the pipeline, because a snapshot
or a revision without the project has no collection, and then the extraction is
returned as it is, with no stage run. `Run` is only that composition, so a
program that reads differently writes its own with the same parts:

```csharp
return Extractor.Run(request =>
{
    var read = DotnetDi.ReadModel(request);
    if (read.Given is { } given)
    {
        given.Vocabularies = [DotnetDi.Vocabulary];
        return given;
    }

    return DotnetDi.Draw(read.Model!, stages);
}, keepReceivedJson: true);
```

The library carries the prebuilt .NET helper, which the build copies beside the
program (`projections-dotnet-helper/`), where `ReadModel` runs it from. Until
the .NET packages publish to NuGet
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
reference the library from a Projections checkout at the release you run
(`<ProjectReference Include="…/packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.DotnetServices/GitHubNext.Projections.Extractors.DotnetServices.csproj" />`),
and publish the helper there once first, with
`node packages/extractors/dotnet-support/scripts/publish.mjs` (the .NET 10 SDK
and NuGet access): the build copies what that publishes, and doesn't publish it
itself.

Built ahead of extraction by a prepare step, the program runs as a custom
extractor with the repository's .NET 10
(`"command": ["dotnet", "tools/Fernhollow.Projections/bin/Release/net10.0/Fernhollow.Projections.dll"]`),
with the `inputs` and `execution.environment` `dotnet-di` takes. It runs the
application, so it requires `--trust`, as the built-in does.

The built-in's items stay as `Defaults` draw them, which
`GitHubNext.Projections.Extractor.Testing`'s `Preservation.Compose` checks; the
library's tests
([`ExtendTests`](../test/GitHubNext.Projections.Extractors.DotnetServices.Tests/ExtendTests.cs))
run this example through it, over the facts the helper reads from the
[Fernhollow fixture](../../dotnet-support/tests/fixtures/fernhollow), which
`dotnet-di`'s native output test pins.
