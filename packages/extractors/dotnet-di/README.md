---
description: .NET service registrations and their graph (dotnet-di)
---

# .NET dependency injection — `dotnet-di`

Executed .NET service registrations and the constructor graph they compose.
Usually it needs only `inputs.project`: the application's host is found the way
`dotnet ef` finds it (`CreateHostBuilder`, `CreateWebHostBuilder` or minimal
hosting, including an isolated-worker Azure Functions app's
`FunctionsApplication.CreateBuilder`) and its complete service collection is
captured while the host is built, without starting it. This runs application
startup code (in the `Development` environment by default, where hosts can read
your user secrets), so it requires `--trust`; an explicit factory overrides the
convention. Dependency injection itself is the application's own version, read
by reflection. This extractor shares the .NET helper, configuration, application
adapter contract and validation described in
[.NET support](../dotnet-support/README.md).

It requires the **.NET 10 runtime** beside the repository's SDK: its program,
which composes the library's `DotnetDi.Defaults()`, runs on it, while the helper
and the application still run on the .NET the repository selects (8 or newer).
Without it, it fails with a report that names the requirement. A pre-exported
`inputs.snapshot` needs neither.

## Extending

The built-in draws what the container holds. A convention of your own, such as
the modules your assembly scanning reads from an attribute, or the services a
factory your `AddAcme…()` extension method registers resolves, is a stage of
your own composed on top of the built-in. The built-in is a thin composition of
[`GitHubNext.Projections.Extractors.DotnetServices`](../sdk-dotnet/GitHubNext.Projections.Extractors.DotnetServices/README.md):
`DotnetDi.ReadModel` reads the application's service collection with the .NET
helper (each registration, and each type's interfaces, attributes and
constructors), and `DotnetDi.Defaults()` (`dotnet-di/registrations`,
`dotnet-di/implementations`, `dotnet-di/dependencies`, `dotnet-di/limitations`)
draw the extraction from it. A team's conventions are stages composed on top, in
a program of their own that calls `DotnetDi.Run(stages)`; it draws every item
the built-in draws, under the same IDs, plus its own. That README has the
complete example its extension conformance test runs.

Before this library, `dotnet-di` was composed from a Rust library,
`projections-extractor-dotnet-services`, which is removed: an extension written
against it moves to the C# library, whose stages and items are the same. The
extraction is the same.

## Tests

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte, and the facts the `DotnetServices` library's tests read. It builds and
runs the fixtures' applications, so it runs only with the native .NET suites
selected, and with the .NET 8 runtime, which CI installs, beside any .NET SDK.
It runs the helper on the oldest installed runtime it supports
(`DOTNET_ROLL_FORWARD=Major`), so what the hosts' frameworks register is .NET
8's whichever later runtimes are installed:

```sh
PROJECTIONS_NATIVE_DOTNET=1 cargo test -p projections-extractor-dotnet-di --test output
```

The fixtures' packages are restored once from `PROJECTIONS_NUGET_SOURCE`
(default the package feed proxy CI uses); extraction then restores only from
that cache. `PROJECTIONS_UPDATE_GOLDEN=1` rewrites the goldens, for example when
a .NET release changes what its frameworks register.
