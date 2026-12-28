---
description: "A .NET project's public API, via Roslyn (dotnet-public-api)"
---

# .NET public API — `dotnet-public-api`

Roslyn/.NET effective public API. The project's own build reports its exact
compiler arguments, and the helper replays them with the Roslyn of the SDK that
ran the build (selected by the repository's `global.json` or the default SDK),
including the project's source generators. This extractor shares the .NET
helper, configuration, application adapter contract and validation described in
[.NET support](../dotnet-support/README.md).

Each declaration also carries `data.contract`, the facts ApiCompat's rules
inspect (visibility, modifiers, the full base-type chain and implemented
interfaces as `supertypes`, member types without nullable annotations,
signatures with their parameters, accessors as `access`, generic constraints,
constant values and attributes) as
[language-neutral contract facts](../../../docs/reference/schemas/api.md#contract),
with C#'s word for each kind of declaration as `term` (such as `record class`);
only the `virtual`, `override` and `sealed` modifiers, the parameters declared
`scoped`, the members the compiler generated for a record, and the generic
parameters each member's or type's types name, by place (`placed`), are .NET's
own, in `contract.native`. A record's compiler-generated members (`Equals`,
`ToString`, `Deconstruct`, `<Clone>$` and the like) aren't listed as
declarations; its type's `native.generated` names them, so compatibility still
judges them. The extraction declares `metadata.ecosystem: "dotnet"`. The
built-in [`api-compatibility` comparator](../../comparators/api-compatibility),
which explore proposes it with, classifies changes from them; see
[API compatibility](../../../docs/models/api-compatibility/dotnet.md).
`tests/fixtures/compatibility` holds a before and after library whose every
change the native test classifies.

It requires the **.NET 10 runtime** beside the repository's SDK: its program,
which composes the library's `DotnetPublicApi.Defaults()`, runs on it, while the
helper still runs on the .NET the repository selects (8 or newer), with that
SDK's Roslyn. Without it, it fails with a report that names the requirement. A
pre-exported `inputs.snapshot` needs neither.

## Extending

The built-in draws the public API as the compiler sees it. A convention of your
own, such as the declarations your team hides with
`[EditorBrowsable(EditorBrowsableState.Never)]` or marks `[Experimental]`, is a
stage of your own composed on top of the built-in. The built-in is a thin
composition of
[`GitHubNext.Projections.Extractors.PublicApi`](../sdk-dotnet/GitHubNext.Projections.Extractors.PublicApi/README.md):
`DotnetPublicApi.ReadModel` reads the project's public API with the .NET helper
(the assembly, and each declaration's signature, contract and source sites), and
`DotnetPublicApi.Defaults()` (`dotnet-public-api/assembly`,
`dotnet-public-api/declarations`) draw the extraction from it. A team's
conventions are stages composed on top, in a program of their own that calls
`DotnetPublicApi.Run(stages)`; it draws every item the built-in draws, under the
same IDs, plus its own. That README has the complete example its extension
conformance test runs. The extraction is the same as when the helper drew it.

## Tests

`tests/output.rs` pins the extraction (or failure) the built-in writes for each
fixture and input in `tests/fixtures/goldens`, byte for byte, and the facts the
`PublicApi` library's tests read. It builds the fixtures' projects, so it runs
only with the native .NET suites selected, beside any .NET SDK and the .NET 10
runtime:

```sh
PROJECTIONS_NATIVE_DOTNET=1 cargo test -p projections-extractor-dotnet-public-api --test output
```
