---
description: "Shared support for the .NET extractors: their helper"
---

# .NET support

`dotnet-public-api`, `dotnet-di`, and `efcore-schema` use the slim
`Projections.Dotnet` helper (`helper/`), not source-text patterns or an
extractor executable found in the inspected repository. The helper ships
**prebuilt** with Projections as four files (about 180 KB): a
framework-dependent `Projections.Dotnet.dll`, its `.deps.json` and its
`.runtimeconfig.json`, and `Projections.Dotnet.PublicApi.dll` (its only Roslyn
code, which only `dotnet-public-api` loads). It contains **only first-party
code**. Everything else it uses already belongs to the examined project:

- **Roslyn** comes from the .NET SDK that builds the project, the one the
  repository's `global.json` (or the default SDK) selects:
  `$(RoslynTargetsPath)/bincore`, normally `sdk/<version>/Roslyn/bincore`.
- **MSBuild** is never loaded into the helper. The project's own `dotnet build`
  reports its exact compiler invocation (MSBuild's `CscCommandLineArgs`, through
  `-getItem`), and the helper replays it with that SDK's Roslyn. SDKs whose
  MSBuild supports `-getResultOutputFile` (17.10+, .NET SDK 8.0.300+) write
  these results to a scratch file, read with a 256 MiB bound; older SDKs report
  them on stdout.
- **Microsoft.Extensions.DependencyInjection** and **EF Core** come from the
  examined application's build output and dependency graph (its `.deps.json` and
  the shared frameworks its `.runtimeconfig.json` names, such as
  `Microsoft.AspNetCore.App`). The helper reads them by reflection, so it pins
  no version and works with the application's own.

Each of those three extractors runs its C# program, which this crate starts with
the repository's own `dotnet` (an interim bridge, until the .NET extractors
publish to NuGet:
[0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
The program builds the project and runs the helper as
`dotnet Projections.Dotnet.dll`, with the orchestration its library compiles in
([`GitHubNext.Projections.Extractors.Dotnet`](../sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/README.md));
extraction never restores, builds or downloads anything for the helper. The
helper consumes one complete protocol-v0 `ExtractorRequest` JSON document on
stdin, and writes a facts document on stdout
([facts](../../../docs/contracts/facts.md), the .NET extractors' private
format): the public API's, which the public
[`PublicApi`](../sdk-dotnet/GitHubNext.Projections.Extractors.PublicApi/README.md)
library draws the extraction from, the service collection's, which
[`DotnetServices`](../sdk-dotnet/GitHubNext.Projections.Extractors.DotnetServices/README.md)
draws, or the EF Core model's, which
[`EfCore`](../sdk-dotnet/GitHubNext.Projections.Extractors.EfCore/README.md)
draws, so a team composes its own conventions on top. The extractor names what
the helper reads in `PROJECTIONS_DOTNET_EXTRACTOR`, since an extension that
composes the library is a custom extractor with an ID of its own. Application
console output and diagnostics go to stderr. Failures exit nonzero; failed
builds, failed source generators or incomplete Roslyn compilations never produce
partial graphs.

`aspire-app-model` runs a C# program too, but one that only reads files: the
public
[`Aspire`](../sdk-dotnet/GitHubNext.Projections.Extractors.Aspire/README.md)
library reads the AppHost's C# and project files itself, with no SDK, build or
helper. This crate starts that program with the machine's `dotnet` (found as the
Python built-ins' interpreter is, never one the examined repository holds),
outside the repository and without `--trust`, on the .NET 10 runtime alone, and
gives it the revision's files (or Git objects) as the CLI lists them. Explore
proposes `aspire-app-model` before any program runs, so the `aspire` module here
reads AppHosts as the library does: whether C# declares one and what a
projection of one reads. Both are interim, with the bridge.

The rest of this documentation is in topic pages:

- [Loading and running the application](loading.md): how the application's
  assemblies load, the conventions that find its host and the explicit adapter
  contract.
- [Configuration](configuration.md): the definition's inputs, NuGet packages and
  where the helper is.
- [Semantic contracts](contracts.md): what `api/v0`, `architecture/v0` and
  `database/v0` extractions contain.
- [When extraction fails](failures.md): what a failed helper, build or
  Windows-only project reports.
- [Building and testing the helper](development.md): publishing the helper and
  its native test suites.

## Requirements and trust

Extraction needs only the Projections CLI and the repository's own .NET SDK,
**8.0.100 or newer** (the SDK the CI already uses to build the project; a
runtime is enough for prebuilt DI/EF adapters without `project`). Node and NuGet
access for the helper are not required. The helper targets .NET 8 with
`RollForward=LatestMajor`: it runs on the newest installed .NET runtime, because
the selected SDK's Roslyn targets that SDK's runtime. Grant
`DOTNET_ROLL_FORWARD` through `execution.environment` to override this.

The helper is compiled against the Roslyn 4.8 reference assemblies of .NET SDK
8.0.100; a newer SDK's compiler satisfies that reference. A repository that
replaces the compiler (for example with `Microsoft.Net.Compilers.Toolset`)
changes `$(RoslynTargetsPath)`, and the helper then uses that compiler, which
must also be Roslyn 4.8 or newer. The Roslyn extractor supports C# projects and
their referenced projects; select one target framework explicitly for
multi-targeted projects. A single entry in `TargetFrameworks` needs no
selection.

**All native collection requires `--trust`.** MSBuild targets, source
generators, module initializers, application startup code and factories are
executable repository code. **Extractors are not network or filesystem
sandboxed:** they run with your user's privileges, can read and write files,
reach the network, and use whatever credentials the granted environment and the
application's own configuration provide. Trust is the control. Review the
repository before trusting it, and do not run unreviewed application composition
in privileged CI jobs. The helper independently checks `capabilities.trusted`,
even when invoked directly rather than by the CLI.
