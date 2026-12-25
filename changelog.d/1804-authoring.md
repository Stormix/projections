---
section: authoring
---

- **Add your team's public API conventions to `dotnet-public-api` in C#** (#1804). It's built from its public C# library, `GitHubNext.Projections.Extractors.PublicApi`: `ReadModel` reads the project's public API with your SDK's Roslyn (the assembly, and each public or protected declaration's signature, contract and where it's declared), and `DotnetPublicApi.Defaults()` are named stages that draw it. A convention, such as marking the declarations you hide with `[EditorBrowsable(EditorBrowsableState.Never)]`, is a stage of your own, composed on top in a small C# program; see [Extending](packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.PublicApi/README.md#extending).
