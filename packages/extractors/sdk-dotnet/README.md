---
description: The .NET extractor SDK (net10.0, the base class library alone), its tests and, as they land, its libraries
---

# The .NET extractor SDK

`GitHubNext.Projections.Extractor`, the extractor SDK for .NET, is being built
in phases
([the plan](../../../docs/design/proposals/extractor-sdks.md#phase-1-the-net-sdk-and-its-libraries)).
It targets `net10.0` and depends on the base class library alone, and it passes
every tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/dotnet.yaml`; the cases its types rule out are declared in
[`gaps.json`](../../schemas/fixtures/sdk/gaps.json)). Its packages aren't on
NuGet.org yet: each release attaches them, for a local folder source
([installing](#installing)).

```csharp
using GitHubNext.Projections.Extractor;

return Extractor.Run(request =>
{
    var entities = request.Files()
        .Where(path => path.EndsWith(".csproj", StringComparison.Ordinal))
        .Select(path => new Entity { Id = $"project:{path}", Kind = "project", Label = path })
        .ToList();
    return new Extraction { ProtocolVersion = 0, Schema = "graph/v0", Entities = entities, Relationships = [] };
});
```

An exception the extractor doesn't catch is reported in the SDK's words alone: a
pull request or CI artifact shows which stage failed, how a tool `Request.Run`
ran ended, or the exception's type
(`The extractor failed with System.InvalidOperationException`), and where the
whole error is, never its message, which can hold a tool's output or a secret.
**To share why, throw `Extractor.Fail` with a reason in your own words**,
keeping tool output and secrets out of it:
`throw Extractor.Fail("No App.csproj in the project: set inputs.project");`.
`Extractor.Run(extract, summaries: Summaries.Messages)` designates your
exceptions' messages for output instead: you are then responsible for none of
them holding a tool's output or a secret, and a tool's error still says only the
SDK's words. Either way, a tool run with a `ToolCommand.Purpose`, what the
extractor was doing in your words, leads the summary with it
(`Building the application failed: dotnet exited with exit code 1`); you are
responsible for it holding no tool output and no secret.

On Windows, a tool resolved to a `.cmd` or `.bat` file (including a bare name
found through `PATHEXT`) refuses arguments containing `" % & | < > ^ !` or a
line break. The error identifies the argument's position, not its contents:
those characters cannot be passed literally to a batch file. Use a program
rather than a batch file, or explicitly run `cmd.exe` with an authored command
line.

`Request.Write` writes a number past JavaScript's safe-integer range in an
item's `data` or the `metadata` as an
[exact number](../../../docs/contracts/extractions.md#exact-numbers), telling an
integer from a double by its type: a `long`, `ulong`, `Int128` or `BigInteger`
is an integer and a `double` or `float` a double. A number in a `JsonNode` that
holds only JSON text (one `JsonNode.Parse` or `JsonSerializer.SerializeToNode`
made) has lost its type, so it is read by its text: digits alone are an integer.
The domain factories serialize their records so that a double stays one, but
`JsonSerializer.SerializeToNode` with its default options writes a `double` from
2^53 to 1e17 without an exponent (`1e16` as `10000000000000000`), which is then
written as the integer `{"exactNumber": "10000000000000000"}` rather than the
double `"1e+16"`. To keep such a double one, put it in the data as a value
(`new JsonObject { ["max"] = 1e16 }`, or `JsonValue.Create(1e16)`).

- `GitHubNext.Projections.Extractor`: the entry point (`Extractor.Run`,
  `Extractor.Fail`, which [publish](../../../docs/contracts/extractor-result.md)
  the extraction or failure report to the file the request names, so stdout is
  free for any output, and `Extractor.Log`, which writes diagnostics to stderr);
  the request, its accessors, the revision's files and the subject's anchors;
  warnings and failures; paths read inside the revision and tools run with
  bounded output (`Request.ReadText`, `Request.Run`); canonical JSON, generated
  values and token estimates; pipelines of stages (`Pipeline<TContext>`,
  `Stage<TContext>`, `Graph`).
- `GitHubNext.Projections.Extractor.Testing`: the extension conformance harness
  (`Preservation.Compose`).
- `GitHubNext.Projections.Extractors.DotnetServices`, `.EfCore` and
  `.PublicApi`: the libraries of the .NET built-ins (`dotnet-di`,
  `efcore-schema` and `dotnet-public-api`). Each holds the
  [fact kinds](../../../docs/contracts/facts.md#kinds) the .NET helper gathers
  for it, typed (`EfCoreFacts.Kinds`), the built-in's named stages and
  `Defaults` (the READMEs of
  [`.DotnetServices`](GitHubNext.Projections.Extractors.DotnetServices/README.md),
  [`.EfCore`](GitHubNext.Projections.Extractors.EfCore/README.md) and
  [`.PublicApi`](GitHubNext.Projections.Extractors.PublicApi/README.md)).
- [`GitHubNext.Projections.Extractors.Aspire`](GitHubNext.Projections.Extractors.Aspire/README.md):
  the library of `aspire-app-model`, which reads an Aspire AppHost's C# and
  project files itself, with no helper or SDK, its named stages and `Defaults`.
- [`GitHubNext.Projections.Extractors.Dotnet/`](GitHubNext.Projections.Extractors.Dotnet/README.md):
  the orchestration the .NET built-ins' libraries will share around the prebuilt
  helper (the project's build, the helper in its own process and failure
  reporting), ported from `dotnet-support`. It is internal source, compiled into
  each library that uses it, and into its tests.

`GitHubNext.Projections.Extractors.Dotnet/Facts/` isn't a package: it is the
.NET extractors' private [facts](../../../docs/contracts/facts.md) format, the
helper's JSON, read by `internal` source each of them compiles in.

`tools/sdkgen` generates `GitHubNext.Projections.Extractor/Contract/` (the
contract's constants, shared messages and token weights) and
`GitHubNext.Projections.Extractor/Schema/` (the protocol's and domain schemas'
types) from the SDK contract
([`contract.json`](../../schemas/fixtures/sdk/contract.json)) and the published
schemas, and the facts types from their schemas in `Facts/schemas`; don't edit
them, `tools fix --only sdkgen` regenerates them. Everything else is written by
hand. `conformance/` is the suite's driver, and `test/` the SDK's own tests.

## Installing

The packages aren't on NuGet.org yet, and the CLI still bundles `dotnet-di`,
`efcore-schema`, `dotnet-public-api` and `aspire-app-model`, so a definition
names them as it always has
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
To build on a library now, for a local extractor or a stage of your own, take
its packages from a release. Each release attaches every package as
`GitHubNext.Projections.<name>.<version>.nupkg`, at the CLI's version, with a
`.sha256` and the attestation the release's approval made. Keep them in a
directory of their own in your repository, such as `nuget/`, holding one
release's packages and nothing else. This script downloads a release's into a
fresh directory, checks that the release approval at that version's tag attested
each one, and only then replaces `nuget/` with them, so upgrading leaves no
older release's packages behind; at the first package that fails, it stops and
leaves `nuget/` as it was:

```sh
#!/usr/bin/env bash
set -euo pipefail
version=0.12.0 # for example: the version of the CLI that runs your extractor
repository=githubnext/projections
signer="https://github.com/$repository/.github/workflows/release-approval.yml@refs/tags/v$version"
download=$(mktemp -d)
trap 'rm -rf "$download"' EXIT
gh release download "v$version" --repo "$repository" --dir "$download" \
  --pattern "GitHubNext.Projections.*.$version.nupkg"
for package in "$download"/*.nupkg; do
  # gh's --signer-workflow matches a prefix (up to gh 2.101.0), so the certificate's exact identity is checked too.
  if ! gh attestation verify "$package" --repo "$repository" \
    --signer-workflow "$repository/.github/workflows/release-approval.yml" --source-ref "refs/tags/v$version" \
    --format json | jq -e --arg signer "$signer" --arg ref "refs/tags/v$version" \
    'length > 0 and all(.[]; .verificationResult.signature.certificate
      | .subjectAlternativeName == $signer and .sourceRepositoryRef == $ref)' > /dev/null; then
    echo "$(basename "$package") isn't attested by the v$version release's approval; nuget/ is unchanged" >&2
    exit 1
  fi
done
rm -rf nuget
mkdir nuget
cp "$download"/*.nupkg nuget/
```

Add the directory as a local folder source for `GitHubNext.Projections.*` beside
your usual source, in your `nuget.config`:

```xml
<configuration>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="projections" value="nuget" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="projections">
      <package pattern="GitHubNext.Projections.*" />
    </packageSource>
    <packageSource key="nuget.org">
      <package pattern="*" />
    </packageSource>
  </packageSourceMapping>
</configuration>
```

Then reference a package at the release's version, the version of the CLI that
runs your extractor:

```xml
<PackageReference Include="GitHubNext.Projections.Extractors.EfCore" Version="0.12.0" />
```

`GitHubNext.Projections.Extractors.DotnetServices`, `.EfCore` and `.PublicApi`
carry the prebuilt .NET helper, which your build and `dotnet publish` copy
beside your program as `projections-dotnet-helper/`, once however many of them
you reference; each depends on `GitHubNext.Projections.Extractor` at the same
version, so you reference only the libraries you use.

Once the packages publish to NuGet.org, drop the local source and the downloads:
`dotnet add package GitHubNext.Projections.Extractors.EfCore --version <version>`
restores from your usual source. Then the CLI stops bundling the .NET
extractors, and a definition names the extractor whose package your project
references. Maintainers:
[NuGet publishing](../../../docs/maintainers/nuget-publishing.md) says how the
packages are packed, checked and published.

## Building and testing

`global.json` pins the .NET SDK this directory builds with; packages restore
through the repository's `nuget.config`.

```sh
tools test packages/extractors/sdk-dotnet       # dotnet test of GitHubNext.Projections.slnx
tools check --only dotnet                       # dotnet format --verify-no-changes, and a build with warnings as errors
tools test sdk-conformance                      # every SDK's conformance driver, this one's included
tools fix --only dotnet-format                  # dotnet format
```

Every project builds with warnings as errors and enforces the code style in
`.editorconfig`, so a build fails on what `dotnet format` would change. Restores
are locked: after changing a package version in `Directory.Packages.props`, run
`dotnet restore --force-evaluate` to update each `packages.lock.json`.

`cmd/<built-in>` is each .NET built-in's program, its library's `Defaults` as an
extractor process. `node packages/extractors/dotnet-support/scripts/publish.mjs`
publishes them, framework-dependent on .NET 10, into `cmd/publish/` beside the
prebuilt helper, and the CLI embeds them (`helpers/dotnet-programs`),
first-party assemblies only. Without this SDK at build time the CLI is built
without them, and the built-ins they draw say so.
