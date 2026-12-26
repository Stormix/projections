# Facts

> **Status: the .NET extractors' private format, not a Projections contract.**
> Core has one seam, the extractor protocol, and no facts layer
> ([0018](../../.decisions/0018-integrations-as-extractors.md)). The facts below
> are what the .NET extractors' helper writes for their own C# code to read.
> Core neither reads nor versions them, nothing publishes their schemas, and an
> extension never sees them: it composes an extractor's public stages, which
> read them for it. The helper and the extractors that read its facts ship
> together, so the format changes freely between releases. Projections 0.9.0 and
> 0.10.0 published `facts/v0.json` and `facts/source.location/v0.json`; later
> releases don't.

The .NET extractors run a prebuilt helper that loads the application in its own
process and writes facts about it, so neither the extractor nor a team's code
compiles against the application's EF Core or Roslyn. The helper draws nothing;
the extractor's C# code reads the facts and draws the extraction.

## The document

The envelope and each kind have a JSON Schema in
[`packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/schemas`](../../packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/schemas),
from which `tools/sdkgen` generates the C# types. A document names the gatherer,
around one flat array of facts:

```json
{
  "factsVersion": 0,
  "gatherer": {"name": "dotnet-helper", "version": "0.8.0"},
  "facts": [
    {"kind": "efcore.table", "id": "table:[null,\"invoices\"]", "name": "invoices"},
    {"kind": "efcore.entity", "id": "entity:Billing.Invoice", "clrType": "Billing.Invoice", "name": "Billing.Invoice", "tables": ["table:[null,\"invoices\"]"]},
    {"kind": "source.location", "of": "entity:Billing.Invoice", "path": "src/Billing/Invoice.cs", "line": 12}
  ]
}
```

- Every fact has a `kind`, namespaced by the extractor that reads it
  (`efcore.entity`) or shared by all of them (`source.location`). When other
  facts refer to it, it also has an `id`, unique in the document.
- Facts refer to each other by ID, never by nesting.
- The gatherer writes facts in a stable order: by kind, then ID, then each
  fact's canonical JSON, so the same revision gives the same bytes. That loses
  the order they were gathered in, so a fact whose order matters carries it: a
  `source.location`'s `ordinal` is its place among the locations of its subject,
  such as a partial type's declarations in the compiler's order.
- A reader skips kinds and keeps fields it doesn't know, so facts read and
  written back are unchanged.

## Kinds

| Kind                                                                                                           | What the helper reads                | Read by             |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------- |
| `source.location`                                                                                              | where a fact's subject is written    | every extractor     |
| `di.registration`, `di.type`                                                                                   | the application's service collection | `dotnet-di`         |
| `efcore.table`, `efcore.column`, `efcore.key`, `efcore.index`, `efcore.check-constraint`, `efcore.foreign-key` | EF Core's relational model           | `efcore-schema`     |
| `efcore.entity`, `efcore.property`                                                                             | EF Core's entity model               | `efcore-schema`     |
| `api.assembly`, `api.symbol`                                                                                   | the C# compilation's public API      | `dotnet-public-api` |

The relational model's kinds and the entity model's are linked by ID (an
`efcore.property` names its `efcore.column`s), and an attribute's arguments
(`di.type`) are typed constants, `{"type", "value"}`. `tools/sdkgen` generates
the helper's writer types (`dotnet-support/helper/FactKinds.cs`) from the same
schemas as the extractors' reader, and a test of the .NET SDK holds the two to
the same kinds and fields, which is all the compatibility the format needs: the
helper and its readers ship together.

## Reading facts in .NET

The reader is `internal` source in
`packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts`,
which each .NET extractor compiles in. `Facts.Read` reads a document with the
kinds an extractor types; every other kind is an `UnknownFact`, kept as it was
read. Code looks facts up by kind or by ID, and `Write` gives every fact back as
JSON, unchanged:

```csharp
var facts = Facts.Read(json, EfCoreFacts.Kinds);
foreach (var location in facts.OfKind<SourceLocation>())
{
    var subject = facts.ById(location.Of);
}
```

Reading fails, naming the fact, when two facts have one ID, when a fact has no
kind, or when a fact of a known kind doesn't match its schema.
