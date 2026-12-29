---
description: "An Aspire AppHost's resources, references and waits, read from its C# source (architecture/v0)"
---

# Aspire app model — `architecture/v0`

The app model an [Aspire](https://aspire.dev) AppHost declares, read from its C#
source: each resource its `builder.Add*("name")` calls add, and the
`WithReference`, `WaitFor` and parent links between them. It runs nothing of the
repository's (no .NET SDK, no build, no containers), so any revision of any
repository with an AppHost can be read.

It is drawn by a C# program on the machine's .NET 10 runtime (the runtime alone,
not an SDK): the default composition of the public
[`GitHubNext.Projections.Extractors.Aspire`](../sdk-dotnet/GitHubNext.Projections.Extractors.Aspire/README.md)
library, which ships with Projections. A revision without C# has no AppHost,
which needs no .NET. `projections doctor` says when the runtime is missing.

The user-facing page is
[`docs/builtins/extractors/aspire-app-model.md`](../../../docs/builtins/extractors/aspire-app-model.md).
It is drawn by the `architecture` presentation of the
[graph renderer](../../renderers/graph/README.md), which draws an `app-host`
entity as a boundary around its resources.

## Inputs

| Input          | Meaning                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `include`      | Globs selecting the `.cs` files to read; default every `.cs` file                                  |
| `exclude`      | Globs to skip, for example `["samples/**"]`; `bin` and `obj` directories (build output) always are |
| `includeTests` | `true` to read AppHosts in test projects too; by default they are skipped                          |

No input needs `--trust`. A revision without an AppHost is `absent`.

## How the source is read

Roslyn would need the .NET SDK, so the extractor reads the subset of C# AppHosts
are written in, tolerantly, with no compiler. The parts are the namespaces of
its library,
[`GitHubNext.Projections.Extractors.Aspire`](../sdk-dotnet/GitHubNext.Projections.Extractors.Aspire/README.md),
whose default composition of stages (`aspire-app-model/hosts`,
`aspire-app-model/evaluate`, `aspire-app-model/graph`) the built-in's program
([`cmd/aspire-app-model`](../sdk-dotnet/cmd/aspire-app-model/Program.cs)) runs.
`src/lib.rs` here is the descriptor, and runs the program through
[`dotnet-support`](../dotnet-support/README.md) until the .NET packages publish
to NuGet
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)):

1. **`Lexing`** splits the source into identifiers, strings, numbers and
   punctuation. Comments, preprocessor lines and file-based apps' `#:`
   directives are skipped. A string keeps its value when it is constant:
   regular, verbatim, raw, or interpolated without holes. `Lexing/Directives.cs`
   evaluates `#if`, `#elif` and `#else` against the symbols the AppHost's
   project defines (`<DefineConstants>` in its project file and the
   `Directory.Build.props` and `.targets` imported around it, read by
   `MsBuild.cs`) and the file's `#define` and `#undef`, with three values: a
   branch that is false is skipped unread, one that is true is read, and one a
   symbol nothing defines (a template's `UsePostgreSQL`) decides is read with
   its condition, which each line keeps.
2. **`Parsing`** groups tokens into statements and blocks (a block keeps its
   head: `if (…)`, a method's signature, `class C`), recognizes method
   declarations (block- and expression-bodied, extension or not), and reads
   expressions as fluent call chains (`a.B<T>(args).C()`, with `?.` read as `.`
   is, written together or apart: `Parse.MemberAccess`), constant
   concatenations, `nameof`, conditionals and coalescing, indexers, tuples,
   lambdas (their parameters and body) and `switch` expressions (each arm's
   constant pattern, `_`, or one a guard or type decides). Expression-bodied
   properties in an extension block are read too, with the element names of a
   tuple type they return. Anything else is kept as text and evaluates to
   nothing; an `Add*` call in it is unresolved.
3. **`Model`** evaluates the statements in order. The value of
   `DistributedApplication.CreateBuilder(…)` is the builder; an `Add*` call on
   the builder or on a resource whose name argument is a constant string is a
   resource (`Kinds.cs` names its kind from the method, or the `Kinds` a stage
   defines); variables hold builders, resources, constant strings or a
   resource's endpoint (`api.GetEndpoint("https")`). A name that isn't a
   variable may be a `const` (or `static readonly string`) string field
   (`Services.WebApi`, or `WebApi` in its own file or through `using static`)
   that the AppHost's project, or a project its project file references,
   declares (`Constants/ConstantFields.cs`), concatenations of them included. A
   call to a method the AppHost's project declares (in the same file, else in
   another of its `.cs` files that names `IDistributedApplicationBuilder` or
   `IResourceBuilder`; a C# 14 `extension(… builder)` block's members extend its
   receiver) is followed, read in its own file, with its parameters bound to the
   arguments (and defaults) and its type parameters to the call's type arguments
   (`AddProject<TProject>` in a helper called as `AddService<Projects.Api>`), up
   to 16 calls deep (a local function also sees its declaring method's locals).
   A helper is followed even when named like an integration (`AddService`). A
   call on the builder that is neither an integration's `Add*` nor a helper is
   unresolved. `new T(…) { A = … }`, `new[] { … }` and collection expressions
   are objects of what they hold: a member is what set it (a positional record's
   by the position of its declaration's parameter), a member nothing set (a
   computed property, such as one listing them all) any of them when each is
   named, and a `foreach` over one binds its variable to each element. Enum
   members the project declares are values (`Enum.GetValues<T>()` is each), an
   extension property on one (or on a resource builder) is followed like a
   helper, and a `switch` on a constant is its matching arm
   (`Model/Catalogs.cs`). LINQ's `Select`, `ToDictionary` and `ForEach` run
   their lambdas for each element of a known collection; any other lambda
   argument is read once, conditionally, with its parameters unknown.
   `AddResource(new T("name"))` is named by its constructor's `name`. A resource
   added more than once (in both branches of an `if`) is one entity, unless
   conditional compilation branches the symbols don't decide add it: what a
   statement or call on a line of such a branch adds or relates is conditional,
   a resource has its full condition (`data.condition`), and a resource is keyed
   by its name and its branch's own test, whether or not another branch adds the
   same name: `db [UseSqlServer]` for `#elif UseSqlServer`, `db [else]` for
   `#else` (or an `#elif` the symbols make true), enclosing branches' tests
   first for a nested `#if` (`db [Cloud / UseRedis]`), so the same name in two
   branches is two entities, and adding or deleting a sibling branch leaves the
   others' keys alone (`Model/Resources.cs`). Two branches of different groups
   with one test (two `#else`s) adding the same name are told apart by the later
   one's full condition (`db [else: !Fast]`). Each branch of such a group starts
   from the variables as they were before it, and after the group a variable is
   what any branch (or, without an `#else`, none) left it. Statements under
   `if`, `else`, `switch` or a loop mark what they add as conditional, and so
   does what follows a `return` under a condition in a helper. A value a
   condition chooses (a variable assigned in a branch, `a ? b : c`, a helper's
   different returns) is every alternative, and a reference to it is a
   conditional relationship to each. `null` is an alternative that is no
   resource: a call on it (`connector?.WaitFor(cache)` when a helper may return
   `null`) is made on the other alternatives only, so it is neither drawn nor
   unresolved. A `Main` method runs as the entry point, and so does any other
   method that calls `DistributedApplication.CreateBuilder` and that nothing in
   the file calls (a test fixture's instance method); other methods run only
   when called. A project named by its directory (`AddProject("api", "../Api")`)
   is the one project file there, as its `Projects.*` type would name it.
4. **`AppModelContext.Draw`** writes one `app-host` entity per AppHost directory
   (labelled by its `.csproj`, or its directory for a file-based AppHost) with
   `contains` to each resource, and the `references`, `waits-for` and `parent`
   relationships, each with the calls that make it in `data.via`. Every
   extraction declares the `aspire/v0` vocabulary
   ([model](../../../docs/models/aspire-model.md)), which names each
   relationship kind in plain words for renderers that must tell kinds apart.

An AppHost in a test project is skipped unless `includeTests` is set
(`MsBuild.cs`): a project file that sets `IsTestProject` or references a test
SDK or framework (`Microsoft.NET.Test.Sdk`, xUnit, NUnit, MSTest, TUnit,
`Aspire.Hosting.Testing`), or a directory named `test` or `tests` (or ending
`.Tests`, `.UnitTests` and the like). Their fixtures build throwaway
`DistributedApplication`s that aren't the application's.

What needs the program to run (a computed name, a call whose receiver or
argument isn't traced to a resource) is recorded in `metadata.unresolved` as
`file:line: message`, and counted in a diagnostic.

Resource IDs are `<AppHost directory>:<name>` (just `<name>` for an AppHost at
the repository's root), since Aspire requires names to be unique within an
AppHost.

## Extending

Teams wrap their infrastructure in integration packages of their own:
`builder.AddAcmeBus("bus")` adds the team's message bus, and
`builder.AddAcmeLedger("ledger")` its ledger database. The built-in names a
resource's kind from its `Add*` method, so it draws these as plain `resource`s.
Name your methods' kinds in the `evaluate` stage you make; a stage after it can
change the resources read (`AppHost.Resources`). The extension is a custom
extractor: a small C# program that runs the library's `Run` with the default
composition, its evaluate stage made with your kinds. Every resource keeps its
ID and what the built-in reads of it:

```csharp
using GitHubNext.Projections.Extractors.Aspire;

var integrations = Kinds.Aspire().Define("AddAcmeBus", "broker").Define("AddAcmeLedger", "database-server");
return AspireAppModel.Run(options =>
    AspireAppModel.Defaults(options).Replace(AspireAppModel.StageEvaluate, AspireAppModel.Evaluate(integrations)));
```

Built ahead of extraction by a prepare step, it runs on .NET 10:

```json
{
  "id": "app-model",
  "extractor": {
    "command": ["dotnet", "tools/AppModel/bin/Release/net10.0/AppModel.dll"],
    "sources": ["tools/AppModel"]
  },
  "renderer": "architecture"
}
```

The
[library's README](../sdk-dotnet/GitHubNext.Projections.Extractors.Aspire/README.md)
describes the core (the `AppModelContext`, its `Host`s and their `AppHost`s with
their `Resource`s, `Edge`s and `Unresolved` calls, and `Kinds`), the stages, how
to reference it, and the example its extension conformance test runs.

## Explore

`projections explore` proposes `aspire-app-model` when an `AppHost.cs`,
`apphost.cs` or `Program.cs` outside tests and examples calls
`DistributedApplication.CreateBuilder` (`declares_app_host`, read as the
library's `AspireAppModel.DeclaresAppHost` reads it). The proposal's
`execution.scope` is what those AppHosts read (`scope`): each AppHost project's
directory (a file-based AppHost's file), its resource projects' project files
and the directories of the projects it references for their code, so a sweep
samples only the changes that touch them. Explore reads these before any program
runs, so they are Rust, in [`dotnet-support`](../dotnet-support/README.md)'s
`aspire` module, interim with the bridge. It also names `APP_HOST_GLOBS`
(`**/*AppHost`, `**/AppHost.cs`, `**/apphost.cs`), which each revision resolves
to its own paths, so an AppHost another revision holds at another path is read
there too. An AppHost project at the repository's root, or more than 100 paths,
leaves it unscoped.

## Tests

The library's tests
(`dotnet test --project test/GitHubNext.Projections.Extractors.Aspire.Tests`
from `packages/extractors/sdk-dotnet`) cover the reader on focused snippets, the
conformance test, and every fixture's and input's output, byte for byte, against
the goldens here (`tests/fixtures/goldens`).
`cargo test -p projections-extractor-aspire-app-model` runs the published
program (`node packages/extractors/dotnet-support/scripts/publish.mjs`) on a
.NET 10 runtime, and skips where neither is present unless
`PROJECTIONS_NATIVE_DOTNET=1`. It reads a synthetic shop's AppHost
(`tests/fixtures/shop`) before and after a change that adds ordering through
helper extension methods. Its extractions are goldens
(`PROJECTIONS_UPDATE_GOLDEN=1` rewrites them; `tests/output.rs` pins every
fixture's and input's output byte for byte in `tests/fixtures/goldens`) and the
graph renderer's Aspire scenario. `tests/fixtures/file-based` is a file-based
AppHost with `#:project` directives, `tests/fixtures/shared-names` names its
resources with a shared project's constants beside two test fixtures,
`tests/fixtures/resource-helpers` adds every resource through extension-block
helpers in other files of its project (generic, record-returning and looping
ones), and `tests/fixtures/layered` is a layered solution's AppHost that names
every resource with a referenced Shared project's `const` and `static readonly`
fields. `tests/fixtures/templated` is a template's AppHost before and after a
change that adds a SQLite branch to its database choice: each branch's resources
are their own, and the symbols its `Directory.Build.props` defines decide their
branches. `tests/fixtures/branches` is a template's AppHost before and after a
change that deletes the first branch of its database choice: the surviving
branches keep their IDs and are modified, and their extractions are the graph
renderer's `aspire-branches` scenario. `tests/fixtures/catalogs` is an AppHost
before and after a refactor that moves its resources into helpers: services from
an enum catalog added by a `ToDictionary` lambda, a database named from an
engine catalog and custom resources, each named statically, so nothing is drawn
added or removed.
