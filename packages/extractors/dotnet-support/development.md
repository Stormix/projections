# Building and testing the helper

## Building the helper

`npm run build` (`packages/cli/scripts/build.mjs`) runs `scripts/publish.mjs`,
which uses `dotnet publish -c Release` with the .NET 8 SDK or newer (`dotnet` on
PATH or `PROJECTIONS_DOTNET_EXECUTABLE`) in locked mode against
`packages.lock.json`, then embeds `helper/publish/` in
`packages/cli/dist/projections`. The only package references are Roslyn's
reference assemblies with `ExcludeAssets="runtime"`, so publishing fails if any
NuGet package would be redistributed or any file other than the four helper
files appears; the helper therefore adds nothing to `THIRD_PARTY_NOTICES.txt`.
Restoring those reference packages needs NuGet access (or a populated package
cache) at build time only. Without a usable SDK, the build prints a warning and
omits the helper; set `PROJECTIONS_REQUIRE_HELPERS=1` to fail instead (CI does
when `native` is enabled). SDK failures such as restore or compile errors always
fail the build. After changing package references, regenerate the lock files
with `dotnet restore helper/Projections.Dotnet.csproj --force-evaluate` and
`dotnet restore helper/PublicApi/Projections.Dotnet.PublicApi.csproj --force-evaluate`.

## Validation and CI

Ordinary tests exercise validated pre-exported imports, trust checks, the bridge
to the built-ins' C# programs and the `dotnet` the extractors share with
`nuget-dependencies`:

```sh
cargo test -p projections-cli --test extractors
cargo test -p projections-extractor-dotnet-support
```

The build orchestration around the helper (the project's build, its compiler
arguments, the helper's run and their failures) is C#, in
`../sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet`, which each built-in's
library compiles in; its tests are that solution's
`GitHubNext.Projections.Extractors.Dotnet.Tests`. `dotnet-di` and
`dotnet-public-api` pin their programs' output natively (`tests/output.rs`;
`dotnet-public-api`'s includes a project whose one target framework is declared
in `TargetFrameworks`), and the facts their libraries' tests read, which they
gather with this crate's `testing` feature: `testing::facts` runs the test-only
`GitHubNext.Projections.Extractors.Dotnet.Facts` tool (`../sdk-dotnet/test`),
which writes the facts that orchestration reads.

Native tests publish the helper, prime a package cache with only the fixture
projects' packages, and then extract with no NuGet sources at all, proving the
helper is never restored at extraction time. They compile real C# fixture
projects (`tests/fixtures/application`), run the SDK's Roslyn with its source
generators and `.editorconfig` severities, execute real service composition and
build a SQLite EF relational model without connecting to a database. A
repository `nuget.config` that names its own `globalPackagesFolder` is restored
from that folder, not from the user's. They verify file/body/private-state API
nonchanges, overloads, generic constraints and generated members, changed public
defaults, all registration forms, lifetime changes, keys/indexes/relations and
schema changes. The host fixtures (`tests/fixtures/hosts`) cover
`CreateHostBuilder` (with the `Development` default, an explicit environment and
context selection), `CreateWebHostBuilder` with a `Startup` class and an
`IDesignTimeDbContextFactory<T>` that takes precedence, and minimal hosting
behind a catch-all handler, with ASP.NET Core loaded from the installed shared
framework, and a minimal host that requires configuration `appConfiguration`
supplies below its own `appsettings.json`; none of their hosts may start:

```sh
PROJECTIONS_NATIVE_DOTNET=1 \
PROJECTIONS_DOTNET_EXECUTABLE=/path/to/dotnet \
cargo test -p projections-cli --test native_tools native_dotnet
```

`PROJECTIONS_NODE` selects the Node used to run the publish script.
`PROJECTIONS_DOTNET_SDK_VERSION=8.0.100` writes a `global.json` that selects
another installed SDK for the fixtures; add `DOTNET_ROLL_FORWARD=Major` to also
run the helper on the oldest compatible runtime instead of the newest.

The shared CI switch `PROJECTIONS_NATIVE_TESTS=1` also enables this suite;
`PROJECTIONS_NATIVE_DOTNET=1` remains available for .NET-only runs. The
installed proofs (`npm run test:installed`, and `npm run test:binary` on every
release platform) check that the unpacked helper contains only its four files
and run `dotnet-public-api` from the standalone executable.

An enabled native switch **fails**, rather than skips, when SDKs, NuGet
packages, provider native dependencies or builds are missing/broken. CI should
provision Rust and .NET 8 with `actions/setup-dotnet` (`dotnet-version: 8.0.x`),
then execute the command above with `dotnet` on PATH. Cache NuGet packages, not
historical application binaries. The Projections build needs HTTPS to the
configured NuGet feed (this repository's `nuget.config` selects
packagefeedproxy.microsoft.io; or a prepopulated cache) to publish the helper;
extraction needs feeds only for the inspected project's own restore.
Restore/build failures include stdout and stderr, including `NU1301`/TLS/proxy
diagnostics; do not replace failed execution with pre-exported output. Check
DNS, proxy allowlisting and CA trust before retrying NuGet failures; do not
disable TLS validation.

Local verification used macOS arm64 with SDKs 8.0.425 and 9.0.318 (runtimes
8.0.31 and 9.0.20): SDK 9 with the helper on runtime 9.0.20 (the default), SDK 8
(Roslyn from `sdk/8.0.425`) on runtime 9.0.20, and SDK 8 with
`DOTNET_ROLL_FORWARD=Major` (runtime 8.0.31). Shared compiler and build-server
reuse are disabled so independent runs do not inherit another SDK's Roslyn
assemblies.
