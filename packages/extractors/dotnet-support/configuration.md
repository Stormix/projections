# Configuration

Public API:

```json
{
  "id": "public-api",
  "extractor": "dotnet-public-api",
  "renderer": "api",
  "inputs": {
    "project": "src/Library/Library.csproj",
    "configuration": "Release",
    "framework": "net8.0",
    "dotnet": "/path/to/portable/dotnet"
  },
  "execution": { "timeoutMs": 300000, "reproducibility": "pinned-toolchain" }
}
```

Dependency injection and EF Core usually need only the application project,
found the way `dotnet ef` finds it (see [Conventions](loading.md#conventions)):

```json
{
  "id": "services",
  "extractor": "dotnet-di",
  "renderer": "dependency-injection",
  "inputs": { "project": "src/WebApp/WebApp.csproj" },
  "execution": { "timeoutMs": 300000 }
}
```

```json
{
  "id": "schema",
  "extractor": "efcore-schema",
  "renderer": "schema",
  "inputs": { "project": "src/WebApp/WebApp.csproj", "context": "OrdersContext" },
  "execution": { "timeoutMs": 300000 }
}
```

An explicit adapter overrides the conventions:

```json
{
  "id": "services",
  "extractor": "dotnet-di",
  "renderer": "dependency-injection",
  "inputs": {
    "project": "tools/ProjectionAdapter/ProjectionAdapter.csproj",
    "assembly": "bin/ProjectionAdapter/release/ProjectionAdapter.dll",
    "factoryType": "MyApp.ProjectionAdapter",
    "factoryMethod": "Services"
  },
  "execution": { "timeoutMs": 300000 }
}
```

<!-- prettier-ignore -->
| Input | Meaning |
| --- | --- |
| `project` | The project to build and examine; required for `dotnet-public-api`. Must stay inside the checkout. |
| `assembly` | The application assembly. With `project` it defaults to the build's `$(TargetPath)` and is relative to the build's artifacts directory; without `project` it is a prebuilt assembly relative to the repository root, the extraction's subject: one a prepare step builds is declared in `execution.buildOutputs`, so the revision's listing holds it. |
| `factoryType`, `factoryMethod` | An explicit adapter (both or neither); otherwise the conventions apply. |
| `context` | `efcore-schema`: the `DbContext` (full or simple type name) when the application has several. |
| `environment` | Conventions: the host environment (`DOTNET_ENVIRONMENT`/`ASPNETCORE_ENVIRONMENT`); default the granted variable, else `Development`, as `dotnet ef` uses. `Development` hosts can read your user secrets. |
| `appConfiguration` | `dotnet-di`: placeholder values (configuration key to string) for configuration the application requires just to build its host. Set as `DOTNET_<key>` and `ASPNETCORE_<key>` (`:` as `__`) unless already set: host configuration, read before `appsettings.json`, so the lowest-priority source. Host settings are refused. |
| `configuration` | Build configuration; default `Release`. |
| `framework` | One target framework of a multi-targeted project. A single framework, including one declared in `TargetFrameworks`, is selected automatically. |
| `dotnet` | The `dotnet` executable path (not a shell command); default `dotnet` on PATH. |

The project is always restored/built with
`dotnet build --artifacts-path <external-directory>` and
`CopyLocalLockFileAssemblies=true`, so even class-library adapters carry their
runtime dependencies. An explicit `assembly` is **relative to that artifacts
directory**: the SDK normally uses
`bin/<project-name>/release/<assembly-name>.dll`, and multi-targeted projects
use a pivot such as `release_net8.0`. For prebuilt DI/EF adapters, omit
`project`: `assembly` is then relative to the repository root. Include its
`.deps.json`, `.runtimeconfig.json` and runtime dependencies alongside it.

Every historical revision builds its own checked-out version of the configured
project, with a fresh application artifacts directory. Commit adapter source,
project references, `global.json`, NuGet lock/config files and any
code-generation inputs needed by that version. Environment variables are not
inherited indiscriminately: list required names under `execution.environment`
(for example proxy variables, `DOTNET_ENVIRONMENT`, or an application-specific
configuration selector). Configuration-specific values may also be supplied as
additional `inputs` and read by an explicit factory.

Application build outputs use a fresh temporary directory inside the disposable
revision materialization, removed after collection, failure or abort. There is
no application result cache and no host cache override.

## NuGet packages

The repository's own NuGet configuration decides first, then your existing
cache, with NuGet's own precedence:

1. A project's `RestorePackagesPath` always wins (NuGet applies it over
   everything below).
2. `NUGET_PACKAGES` granted through `execution.environment` applies, as it does
   for NuGet itself.
3. A `globalPackagesFolder` set by a `nuget.config` that applies to the project
   (the project directory or a parent): Projections asks NuGet
   (`dotnet nuget locals global-packages --list`, run from the project directory
   without user-level configuration) and leaves the choice to it.
4. Otherwise application restores **reuse your NuGet global packages folder**,
   the same one your own `dotnet build` uses: `.nuget/packages` under the NuGet
   home (`DOTNET_CLI_HOME`, else `HOME`, or `USERPROFILE` on Windows, when the
   definition grants it, as every extractor sees only granted variables), passed
   to the build as `NUGET_PACKAGES`.

Other user-level state is not forwarded (`HOME` reaches the build only when
granted, and `DOTNET_CLI_HOME` is a private directory), so user-level NuGet
configuration and credentials do not apply; the project's `nuget.config` decides
which feeds, if any, may be contacted. Granting `NUGET_PACKAGES` through
`execution.environment` selects a prepared cache explicitly (for example in
offline CI). Only when no home is granted does the restore fall back to a fresh,
empty folder inside the materialization. `DOTNET_ROOT` likewise reaches the SDK
only when granted.

Because each extraction's CLI home is new, the SDK would run its first-run setup
every time, and some of it outlives the extraction. Every `dotnet` an extraction
runs turns those steps off, whatever the definition grants:
`DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=false` (no `.dotnet/tools` entry in the
persistent user `PATH`), `DOTNET_GENERATE_ASPNET_CERTIFICATE=false` (no HTTPS
development certificate in the user's certificate store) and
`DOTNET_SKIP_WORKLOAD_INTEGRITY_CHECK=true` (no workload repair).

NuGet restores take turns extracting a package into a shared folder through lock
files in NuGet's scratch folder (`NUGET_SCRATCH`), which by default is under the
temporary directory (or, on Linux, the NuGet home), and both are private to each
extraction. So that concurrent extractions (a sweep's, or several projections')
see each other's locks rather than deleting each other's half-extracted
packages, a restore's scratch folder is inside the packages folder it restores
into, `.projections-scratch`, which no package ID can name, unless
`NUGET_SCRATCH` is granted through `execution.environment`. One packages folder
so has one lock folder, whichever extraction uses it, with a home or without,
from this library or the .NET SDK's extractors. Without a home or a granted
`NUGET_PACKAGES`, packages go to a private folder and there is nothing to share.
A project's `RestorePackagesPath` moves its restore without moving the lock
folder: extractions that restore it into the same folder share locks when they
share an environment, as one definition's do, but not when their definitions
grant different `NUGET_PACKAGES`. Grant them one `NUGET_SCRATCH` to share them
then. NuGet's HTTP cache, which the same locks cover, goes with the packages
folder too, `.projections-http-cache` inside it, unless `NUGET_HTTP_CACHE_PATH`
is granted: by default it is the user's own on Windows, where extractions
restoring into different packages folders would share it under different locks.
Definitions that grant one HTTP cache (`NUGET_HTTP_CACHE_PATH`) but restore into
different packages folders should grant one `NUGET_SCRATCH` too, so they share
its locks. A packages folder an extraction can't write, such as a cache prepared
beforehand and mounted read-only, holds neither: NuGet keeps its own defaults
for them.

## Helper location

The helper is embedded in the Projections executable and unpacked, verified, to
`helpers/dotnet/Projections.Dotnet.dll` in its per-user helper cache (or read
from `helpers/dotnet` under `PROJECTIONS_COLLECTOR_ASSETS`). A build made
without a .NET SDK omits it, and these extractors then fail with an explicit
error. In a source checkout, the extractors use `helper/publish/`, produced by
`node packages/extractors/dotnet-support/scripts/publish.mjs` (or the CLI
build); they fail explicitly rather than building it implicitly. Shared compiler
and MSBuild server reuse is disabled to keep per-invocation builds independent.
Custom application MSBuild targets can still have their own side effects.
