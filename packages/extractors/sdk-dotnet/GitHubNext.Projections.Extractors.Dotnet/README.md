# The .NET built-ins' shared orchestration

The source in this folder is for the .NET built-ins' libraries to compile in,
each with
`<Compile Include="../GitHubNext.Projections.Extractors.Dotnet/**/*.cs" LinkBase="Dotnet" />`.
It isn't a project of its own, and its types are `internal` (namespace
`GitHubNext.Projections.Extractors.Dotnet`). Like any extractor, it uses only
the SDK's public API: it checks the build's results with
`RepositoryPaths.RegularFileLength`, which never follows a symlink.

It is what each built-in runs around the prebuilt .NET helper
(`Projections.Dotnet.dll`, `packages/extractors/dotnet-support/helper`): it
checks the definition's inputs, reads a snapshot or reports a revision without
the project, builds the project with the repository's own `dotnet` (its own CLI
home, the user's NuGet packages folder, MSBuild reporting what the helper
needs), retries a Windows-only project with `EnableWindowsTargeting`, runs the
helper on that `dotnet` with the extractor request on stdin, and reports a
failed build by its errors first and a failed helper by its summary first.
`DotnetHelper.Read` is the entry: it returns an extraction to emit as it is, or
what the helper wrote. The helper reads the request as the runner sent it, so
the extractor reads it keeping its JSON
(`Extractor.Run(extract, keepReceivedJson: true)`).

Its tests are in
[`test/GitHubNext.Projections.Extractors.Dotnet.Tests`](../test/GitHubNext.Projections.Extractors.Dotnet.Tests),
which compiles this folder in the same way.
