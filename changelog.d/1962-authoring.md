---
section: authoring
---

- **Add your team's Aspire integrations to `aspire-app-model` in C#** (#1962). It's built from its public C# library, `GitHubNext.Projections.Extractors.Aspire`, which reads an AppHost's source itself: `AspireAppModel.Defaults(options)` are named stages (`aspire-app-model/hosts`, `/evaluate`, `/graph`), each made by a factory. Name the kind of resource each of your own `Add*` methods adds (`AddAcmeBus` is a `broker`) with `Kinds.Aspire().Define(...)` and the evaluate stage made with it, in a small C# program; see [Extending](packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Aspire/README.md#extending).
- **The .NET extractor SDK reads the files of a revision given as Git objects** (#1962). In `git-objects` mode, `ReadText` and `ReadBytes` read the examined tree's files from Git's objects, as the other SDKs do; before, `request.Files()` listed them but reading one failed.
