# Aspire app model

This extractor reads an [Aspire](https://aspire.dev) AppHost's C# source and
draws the app model it declares: every project, container, executable, database,
cache, broker and parameter the AppHost adds, inside the AppHost's boundary,
joined by what each resource references and waits for. Compared across a pull
request, it shows which resources the change adds or removes, which ones it
reconfigures, and how their dependencies are rewired.

It reads the source without building or running it, so it needs no .NET SDK,
container runtime, credentials or `--trust`.

<!-- generated: facts -->

- ID: `aspire-app-model`
- Extraction schema:
  [`architecture/v0`](../../reference/schemas/architecture.md)
- Drawn by default with: [`architecture`](../renderers/graph.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `**/AppHost.cs`, `**/apphost.cs`,
  `**/Program.cs`

<!-- end generated: facts -->

## When to use it

Use this extractor in a repository with an Aspire AppHost: a project, or a
file-based `apphost.cs`, that calls `DistributedApplication.CreateBuilder`. It
answers what the distributed application is made of and what depends on what,
which a review of `AppHost.cs` alone makes hard to see once the app grows past a
handful of resources. `projections explore` proposes it when an `AppHost.cs`,
`apphost.cs` or `Program.cs` calls `DistributedApplication.CreateBuilder`, with
an `execution.scope` of what it reads: each AppHost's project directory (a
file-based AppHost's own file), the project files of the projects it adds as
resources, and the directories of those it references for their code
(`IsAspireProjectResource="false"`). The scope also names where Aspire puts an
AppHost, as globs each revision resolves to its own paths (`**/*AppHost`
directories, `**/AppHost.cs` and `**/apphost.cs`), so an AppHost that an older
revision holds at another path, such as a project AppHost later converted to a
file-based `apphost.cs`, is read there too, and a comparison shows it moved
rather than added. A sweep then samples the changes that touch an AppHost rather
than every change in the repository. An AppHost project at the repository's root
is proposed without a scope.

It shows the app model as the source declares it, not the one a running AppHost
builds. Resources an integration adds by itself (such as a pgAdmin container
beside a Postgres server) and resources added by helpers in packages or other
projects aren't drawn. For what a service registers in its own dependency
injection container, use [`dotnet-di`](dotnet-di.md); for the packages each
project depends on, use [`nuget-dependencies`](nuget-dependencies.md).

It needs the .NET 10 runtime on `PATH`, outside the repository (the runtime
alone, not an SDK), except at a revision without C#: the built-in is a C#
program that ships with Projections and reads the AppHost's files as text, so
you customize it in the language your AppHost is written in. Projections never
installs it, and `projections doctor` says when it is missing. Earlier releases
needed no .NET
([0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).

## What it reads

Every `.cs` file outside `bin` and `obj` directories. A file that calls
`DistributedApplication.CreateBuilder` is an AppHost, and its directory's
`.csproj` names it (a file-based AppHost is named after its directory). The rest
are only checked for that call, or read for the constants an AppHost names.

AppHosts in test projects are skipped, since a test fixture's throwaway
`DistributedApplication` isn't the application's: a project that sets
`IsTestProject` or references a test SDK or framework (`Microsoft.NET.Test.Sdk`,
xUnit, NUnit, MSTest, TUnit or `Aspire.Hosting.Testing`), and anything under a
`test` or `tests` directory or one ending `.Tests`, `.UnitTests`,
`.IntegrationTests` or `.FunctionalTests`. Set `includeTests` to read them too.

- **Resources** come from each `Add*` call on the builder, or on another
  resource (`postgres.AddDatabase("catalogdb")`), whose name is a constant
  string: a literal, or a `const string` field (`Services.WebApi`, or `WebApi`
  through `using static`) that the AppHost's project or a project its project
  file references declares, concatenations of constants included. A
  `static readonly string` field initialized with a constant string counts too,
  read in the order C# initializes them, so one that reads a later field of its
  class is unresolved. An instance field, a field that isn't `readonly` or one
  computed at run time doesn't count. The entity's label is the resource's name,
  its kind comes from the method, and `data.method` keeps the method itself:

  <!-- prettier-ignore -->
  | Kind | Methods |
  | --- | --- |
  | `project` | `AddProject<Projects.X>`, `AddProject(name, path)`, `AddCSharpApp`, `Add*Project` |
  | `container` | `AddContainer` (with `data.image`), `AddDockerfile` (with `data.build`) |
  | `executable` | `AddExecutable`, `AddDotnetTool`, `AddNpmApp`, `AddViteApp`, `AddPythonApp` and other `Add*App` methods |
  | `database-server` | `AddPostgres`, `AddSqlServer`, `AddMySql`, `AddMongoDB`, `AddOracle`, `AddAzureCosmosDB` and similar |
  | `database` | `AddDatabase` and other `Add*Database` methods, and `AddSqlite` |
  | `cache` | `AddRedis`, `AddGarnet`, `AddValkey`, `AddAzureManagedRedis` |
  | `broker` | `AddRabbitMQ`, `AddKafka`, `AddNats`, `AddAzureServiceBus`, `AddAzureEventHubs` |
  | `queue`, `topic`, `subscription` | `AddServiceBusQueue`, `AddServiceBusTopic`, `AddServiceBusSubscription`, `AddHub` and similar |
  | `storage` | `AddAzureStorage`, `AddBlobs`, `AddQueues`, `AddTables`, `AddBlobContainer` |
  | `parameter` | `AddParameter`, `AddParameterFromConfiguration` (with `data.secret`) |
  | `connection-string` | `AddConnectionString` |
  | `environment` | `AddDockerComposeEnvironment`, `AddKubernetesEnvironment`, `AddAzureContainerAppEnvironment` and other `Add*Environment` methods |
  | `external-service` | `AddExternalService` |
  | `resource` | Any other integration |

  A project resource's `data.project` is the project file its `Projects.X` type
  stands for, read from the AppHost's `<ProjectReference>` items (or a
  file-based AppHost's `#:project` directives). A project named by its path is
  that project file too, even when the path names its directory, so switching
  between the two ways of adding it doesn't change `data.project`. An
  executable's or integration's other constant string arguments are listed in
  `data.arguments`.

- **Configuration** from the calls chained on a resource: endpoints
  (`WithHttpEndpoint`, `WithHttpsEndpoint` and `WithEndpoint`, with their
  constant ports) in `data.endpoints`, `WithExternalHttpEndpoints` as
  `data.external`, `WithImage` and `WithImageTag` in `data.image`, and
  `WithReplicas` in `data.replicas`. Every other configuring call
  (`WithDataVolume`, `WithLifetime`, `WithPgAdmin`, …) is listed by name in
  `data.calls`, so a comparison shows that it changed.
- **Relationships** between resources:

  <!-- prettier-ignore -->
  | Kind | From |
  | --- | --- |
  | `references` | `WithReference(x)`, `WithEnvironment("NAME", x)`, a resource passed to an `Add*` call (`AddPostgres("pg", password: password)`) or another configuring call |
  | `waits-for` | `WaitFor(x)`, `WaitForStart(x)`, `WaitForCompletion(x)` |
  | `parent` | A child resource to the resource it was added on, and `WithParentRelationship(x)` |
  | `contains` | The AppHost to each resource it declares, drawn as its boundary |

  Each relationship's `data.via` lists the calls that make it, with the
  endpoint, connection name, environment variable or argument they name
  (`WithReference(endpoint https)`, `WithEnvironment(API_URL)`).

An AppHost's top-level statements and `Main` method are read, and so is any
other method that calls `DistributedApplication.CreateBuilder` without being
called itself, such as a class's instance method. Variables are followed:
`var db = postgres.AddDatabase("db")` and later `.WithReference(db)` connect the
two. So are helper methods the AppHost's project declares, in the same file or
another of its `.cs` files, such as an extension method (including a C# 14
`extension(IDistributedApplicationBuilder builder)` block's) that adds a
resource, or a local function that wires up references (with the locals of the
method it is declared in). A helper in the same file is preferred to one of the
same name elsewhere, and helpers nest at most 16 calls deep. Arguments bind to
parameters as C# binds them, by name or position, and type arguments to type
parameters, so a generic helper's `AddProject<TProject>(name)` is the project
its call names (`AddService<Projects.Api>("api")`). A helper named like an
integration (`AddService`) is followed rather than drawn as one. Objects a
helper returns are followed too: a record or object initializer
(`new Databases { Orders = server.AddDatabase("ordersdb") }`) adds what it
holds, its members are what they were set to, a property it computes (such as
one listing them all) may be any of them, and a `foreach` over it visits each.
Resources added inside an `if`, `else`, `switch` or loop, or after a helper's
conditional `return`, are marked `data.conditional`, as are relationships only
made there. A variable assigned under a condition, a conditional expression
(`a ? b : c`) or a helper that returns different resources on different paths
may be any of them: a reference to it is a conditional relationship to each.
Calls chained with `?.` are read as `.` is. When one of those alternatives is
`null` (a helper that returns `null` when its feature is off), a call on it,
such as `connector?.WithParentRelationship(services)`, is made on the others
only: their relationships are drawn, conditionally, and nothing is listed as
unresolved for the `null`.

Names can come from catalogs the AppHost's project declares, and calls from
lambdas. An enum's members are known (`Service.Api`), and so is
`Enum.GetValues<Service>()`. An extension property in an
`extension(Service service)` block (`service.Name`) is read with its receiver
bound, including a `switch` expression over the members and a tuple whose type
names its elements
(`(string Name, bool SendsMail) Entry => service switch { Service.Api => ("api", true), … }`).
A `switch` on a known constant is the arm it matches; on anything else, each arm
conditionally. A lambda LINQ's `Select`, `ToDictionary` or `ForEach` runs is
read for each element, so
`Enum.GetValues<Service>().ToDictionary(s => s, s => s switch { … })` adds each
service, indexing the dictionary (`services[Service.Api]`) is that entry, and
iterating it gives entries with their `Key` and `Value`. A constant index into a
list (`queues[0]`) is that element, unless the list was filtered or reordered,
when it may be any. An enum whose members have explicit values isn't enumerated,
since `Enum.GetValues` orders them by value. Any other lambda argument (a
callback such as `RunAsContainer(c => …)` or an event subscription) is read
once, with its parameters unknown, and what it adds is conditional. A custom
resource, `AddResource(new GroupResource("tools"))`, is named by its
constructor's `name` argument (or its only constant string), with its type in
`data.type`.

Conditional compilation is read as the compiler would where the project decides
it. `#if`, `#elif` and `#else` are evaluated against the symbols the AppHost's
project defines: `<DefineConstants>` in its project file and the
`Directory.Build.props` and `Directory.Build.targets` MSBuild imports around it
(outside any `Condition`), and the file's own `#define` and `#undef`. A branch
they rule out is skipped and one they select is read as ordinary code. Any other
symbol, such as `DEBUG` or a `dotnet new` template's options (`UsePostgreSQL`),
may be either, so every branch it decides is read as conditional code: what a
branch adds, and the relationships its calls make (including a
`.WithReference(cache)` between `#if` and `#endif` in a chain), are marked
`data.conditional`, and a resource has its branch's condition in
`data.condition` (`!UsePostgreSQL && UseSqlServer` for an `#elif UseSqlServer`
after `#if UsePostgreSQL`), which its card shows as `when …`. A resource a
branch adds is that branch's, labelled and identified by its name and the
branch's own test: `AppDb [UsePostgreSQL]` for `#if UsePostgreSQL`,
`AppDb [UseSqlServer]` for `#elif UseSqlServer`, `AppDb [else]` for `#else`,
with an enclosing branch's test first for a nested `#if`
(`cache [Cloud / UseRedis]`). Branches don't merge: when several add a resource
of the same name, each is its own resource, so a change in any branch shows. A
resource gets its branch's test even when no other branch adds its name, and a
sibling's test is never part of it, so deleting or adding a branch leaves the
others' IDs alone: their full conditions change, so they read as modified.
Wrapping an existing resource in a new `#if` gives it a new ID, since it is now
that branch's. In the diff, a card whose condition changed lists
`condition old → new` instead of `when …`.

Anything the source can't resolve without running it is listed in
`metadata.unresolved` with its file and line, rather than guessed: a resource
whose name is computed (`$"{prefix}-db"`), a call on the builder to a method
that isn't an integration's `Add*` method or a helper the AppHost's project
declares (one a package or another project declares), a reference to a resource
such a helper returns, a `WaitFor` on a value that isn't a resource the AppHost
declares, or an `Add*` call in an expression it doesn't read (a pattern match,
an operator).

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `exclude` | Array of globs to skip, in addition to bin and obj directories. |
| `include` | Array of globs selecting the C# files to read; default every .cs file. A file that calls DistributedApplication.CreateBuilder is an AppHost. |
| `includeTests` | Set true to read AppHosts in test projects too (a project that sets IsTestProject or references a test SDK or framework, or a tests directory); by default they are skipped. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public
[`GitHubNext.Projections.Extractors.Aspire`](../../../packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Aspire/README.md)
C# library. When your AppHosts add resources through integration packages of
your own (`builder.AddAcmeBus("bus")`), name the kind each of your `Add*`
methods adds (a `broker`, a `database-server`), so they are drawn as what they
are rather than as plain resources. You write this in a small C# program, run as
a custom extractor, without forking the built-in; every resource keeps its ID
and what the built-in reads of it. See
[Extending](../../../packages/extractors/aspire-app-model/README.md#extending).

For example, `"include": ["src/Shop.AppHost/**"]` reads one AppHost of a
repository with several, and `"includeTests": true` also draws the AppHosts test
fixtures build.

## What a comparison shows

Resources the pull request adds or removes are added or removed, and a resource
whose configuration changed (an endpoint, an image tag, replicas, a new
`WithDataVolume`) is modified, with the fields that changed. A new or dropped
`WithReference` or `WaitFor` shows as an added or removed arrow, so a change
that makes a service wait for a migration to complete, or stop referencing a
database, reads directly from the graph. Where a resource both references and
waits for another, the two are drawn as one arrow labelled
`references · waits for`, the words the
[`aspire/v0` vocabulary](../../models/aspire-model.md) it declares gives each
kind. The `architecture` presentation draws each AppHost as a boundary around
its resources and, in a large app model, collapses unchanged parts of it.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "aspire-app-model",
  "id": "aspire-app-model",
  "renderer": "architecture",
  "title": "Aspire app model"
}
```

<!-- end generated: definition -->

## Limitations

- It reads source, not the running app model: integrations' default images,
  ports and companion containers (`WithPgAdmin`, `WithRedisInsight`) aren't
  modeled, and their calls are listed in `data.calls`.
- Helper methods are followed only within the AppHost's project. A resource
  added by a helper in a package or another project isn't drawn: the call is
  listed as unresolved, and so are references to what it returns.
- The `execution.scope` explore proposes reads only the AppHost's projects and
  the project files of its resource projects. A `const` name a resource
  project's own code declares is then unresolved; add that file to the scope. So
  is the project file of a project the AppHost adds only by its directory
  (`AddProject("api", "../Api")`) without referencing it, whose directory stands
  for it in `data.project` instead. Of an AppHost that only another revision
  holds, the scope reads only what its globs match: an AppHost project in a
  directory not named `*AppHost` is read without its project file there.
- Conditions and loops aren't evaluated: what they add is drawn and marked
  conditional, and resources whose names a loop computes are unresolved.
  Conditional compilation symbols the project doesn't define are unknown, not
  false: each branch they decide is drawn, with its condition. Within one
  statement, branches are read in order: a fluent chain that `#if` and `#else`
  split into alternative calls (`.AddPostgres(…)` or `.AddSqlServer(…)`, then a
  shared `.AddDatabase(…)`) is read as one chain, and a helper declared once in
  each branch is followed only as the first declaration.
- Kinds come from method names. An integration that isn't in the table above is
  a `resource`, with its method in `data.method`, unless you name its kind (see
  [Extending](#extending-it-with-your-conventions)).
- Parameter and connection-string values are never read; only whether a
  parameter is secret.

## Related

- [`graph`](../renderers/graph.md) — draws this graph with its `architecture`
  presentation.
- [`dotnet-di`](dotnet-di.md) — the services each .NET application registers.
- [`nuget-dependencies`](nuget-dependencies.md) — the packages each project
  resolves.
- [`azure-what-if`](azure-what-if.md) — what deploying the Azure resources an
  AppHost publishes would change, once its Bicep is generated.

## How it works

See the
[package README](../../../packages/extractors/aspire-app-model/README.md) for
details on how the source is read and evaluated.

## Build your own

Consider writing a custom extractor if the source isn't enough:

- **The running app model**, including what integrations add and what helpers in
  other files and packages declare, by running the AppHost to write its
  deployment manifest, with `--trust`. Keep in mind that comparing history then
  needs the .NET SDK and each revision's packages.
- **Deployment targets**, drawing which compute environment each resource is
  published to.
- **Several AppHosts compared side by side**, such as one per environment.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor**, and
pick a language. You can also choose **Ask an agent to write it** and describe
what you want to see.

**With the CLI**:

```sh
projections init <id> --language node --renderer architecture
```

An extractor can be any program that prints an extraction. Test your changes as
you go with `projections show -p <id> --trust`.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the
[`architecture/v0` schema](../../reference/schemas/architecture.md) documents
the fields the `architecture` renderer expects.
