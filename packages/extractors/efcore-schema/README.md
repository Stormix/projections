---
description: "A DbContext's EF Core model as a schema (efcore-schema)"
---

# EF Core schema — `efcore-schema`

Effective EF Core model. Usually it needs only `inputs.project` (and
`inputs.context` when there are several contexts): the `DbContext` is found the
way `dotnet ef` finds it, from an `IDesignTimeDbContextFactory<T>` first, else
from the application's built but never started host, else from a parameterless
constructor. This runs application startup code (in the `Development`
environment by default, where hosts can read your user secrets), so it requires
`--trust`; an explicit factory overrides the convention. EF Core itself is the
application's own version, read by reflection. This extractor shares the .NET
helper, configuration, application adapter contract and validation described in
[.NET support](../dotnet-support/README.md).

It requires the **.NET 10 runtime** beside the repository's SDK: its program,
which composes the library's `EfCoreSchema.Defaults()`, runs on it, while the
helper and the application still run on the .NET the repository selects (8 or
newer). Without it, it fails with a report that names the requirement. A
pre-exported `inputs.snapshot` needs neither.

## Extending

The built-in is a thin composition of
[`GitHubNext.Projections.Extractors.EfCore`](../sdk-dotnet/GitHubNext.Projections.Extractors.EfCore/README.md):
`EfCoreSchema.ReadModel` reads the application's EF Core model with the .NET
helper, and `EfCoreSchema.Defaults()` draw the extraction from it. A team's
conventions are stages composed on top, in a program of their own that calls
`EfCoreSchema.Main(stages)`; that README has an example.

Before this library, the helper drew the built-in itself, and no library was
published for it (a Rust one was proposed and held, never shipped). The
extraction is the same.

## Tests

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte, and the facts the `EfCore` library's tests draw the application fixture's
database from. It builds and runs the fixtures' applications, so it runs only
with the native .NET suites selected, the .NET SDK that
`../sdk-dotnet/global.json` pins (10.0), which publishes the built-in's program,
and the .NET 8 runtime beside it, as CI installs them. It runs the helper on the
oldest installed runtime it supports (`DOTNET_ROLL_FORWARD=Major`), so how the
runtime words a failure is .NET 8's whichever later runtimes are installed:

```sh
PROJECTIONS_NATIVE_DOTNET=1 cargo test -p projections-extractor-efcore-schema --test output
```

The fixtures' packages are restored once from `PROJECTIONS_NUGET_SOURCE`
(default the package feed proxy CI uses); extraction then restores only from
that cache. `PROJECTIONS_UPDATE_GOLDEN=1` rewrites the goldens, for example when
a .NET release changes what an SDK's build reports.
