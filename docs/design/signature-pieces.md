# How an API declaration is written

Status: **accepted** ([0049](../../.decisions/0049-written-declarations.md));
readers first, then a release, then the extractors.

## What we want to draw

The `api` renderer diffs a signature parameter by parameter: an added or removed
parameter is marked whole, a changed one only where it changed, a moved one as
moved, and the separators between them never on their own. Later renderings need
more:

- **Syntax highlighting** per language: keywords, names, types and literals.
- **A parameter table**: one row per parameter, its written form beside its
  facts, in written order.
- **A compact one-line view**, `charge(…) → Promise<string>`: where the
  parameter list starts and ends, and where the return type is.
- **Plain text and screen readers**: the declaration as one string, or announced
  by part ("parameter signal added, optional, AbortSignal").
- **Links** from a type written in a signature to its own declaration.
- **Member-level diffs beyond parameters**: a union member, a generic
  parameter's constraint, a return type, each marked on the item that changed.

Each needs the declaration as its language writes it, plus, for each part of
that text, which normalized fact it writes and what structure it belongs to.
Today `data.signature` is one string and `contract` holds facts with no idea
where they are written, so the renderer recovered the link by parsing every
language. That is what this design removes.

## From scratch

An API declaration has two parts, each with one job:

- **`contract`: the normalized facts.** Language-neutral, what compatibility
  rules read. No presentation in it.
- **`written`: the declaration as its language writes it.** An ordered list of
  fragments. Joined, their texts are the declaration as a reader of the language
  sees it. Each fragment says what structure it belongs to (a pointer into
  `contract`) and, optionally, what kind of text it is.

If we started today, `written` would be the only stored text and the plain
string would be derived from it. In api/v0 we can't get there by removing
`data.signature`: schemas evolve strictly additively within a major version
([0012](../../.decisions/0012-additive-schemas.md), an invariant; 0030's "no
deprecation windows" is about bundled extractors' versions, not schemas). So:

- **api/v0, now**: `written` is added, optional, shaped exactly as it would be
  from scratch. `data.signature` stays required and must equal `written` joined.
  The Engine checks it; the SDK builders write both from one call, so no one
  keeps them in step by hand.
- **api/v1, whenever there is a major version**: `signature` is dropped and
  `written` required. Nothing about `written` changes then. That is the only
  concession to the old structure, and it is in what is stored, not in the
  shape.

## The shape

```jsonc
"signature": "def post(self, amount: Amount, *, memo: str = ...) -> None",
"written": [
  {"text": "def", "kind": "keyword", "of": "/signatures/0"},
  {"text": " ", "of": "/signatures/0"},
  {"text": "post", "kind": "name", "of": "/signatures/0"},
  {"text": "(", "of": "/signatures/0/parameters"},
  {"text": "self", "kind": "receiver", "of": "/signatures/0/parameters"},
  {"text": ", ", "kind": "separator", "of": "/signatures/0/parameters"},
  {"text": "amount: ", "of": "/signatures/0/parameters/0"},
  {"text": "Amount", "kind": "type", "of": "/signatures/0/parameters/0/type"},
  {"text": ", ", "kind": "separator", "of": "/signatures/0/parameters"},
  {"text": "*", "kind": "operator", "of": "/signatures/0/parameters"},
  {"text": ", ", "kind": "separator", "of": "/signatures/0/parameters"},
  {"text": "memo: str = ...", "of": "/signatures/0/parameters/1"},
  {"text": ")", "of": "/signatures/0/parameters"},
  {"text": " -> ", "of": "/signatures/0"},
  {"text": "None", "kind": "type", "of": "/signatures/0/returns"}
]
```

A fragment:

| Field  | Type             | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `text` | string, required | Its text, nonempty.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `of`   | string           | The innermost structure it belongs to: a JSON Pointer (RFC 6901) into `contract`. It belongs to every structure whose pointer is a prefix of this one. Absent: it belongs to none (a declaration without contract structure, such as a route).                                                                                                                                                                           |
| `kind` | enum             | Lexical, for highlighting and for the diff's separator rule: `keyword`, `name` (the declaration's own name), `parameter` (a parameter's name), `label` (an argument label, Swift's `from`), `receiver` (a receiver the contract has no fact for: Python's `self`, TypeScript's `this:`), `type`, `literal`, `operator`, `separator` (punctuation that only separates two siblings of its structure). Absent: other text. |

**Structures** a pointer may name, a closed list that grows additively:

| Pointer                                               | Structure                                                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `/signatures`                                         | The overloads together: only the separators that join them.                                     |
| `/signatures/N`                                       | One overload, all of its text.                                                                  |
| `/signatures/N/parameters`                            | Its parameter list, brackets included, so `()` is a list with no parameters.                    |
| `/signatures/N/parameters/M`                          | One parameter as written: a destructured pattern, Rust's `&mut self`, a default holding commas. |
| `/signatures/N/parameters/M/type`                     | That parameter's type.                                                                          |
| `/signatures/N/returns`                               | What it returns.                                                                                |
| `/signatures/N/typeParameters/M`, `/typeParameters/M` | A generic parameter.                                                                            |
| `/type`, `/type/union/M`                              | A declaration's type, and its union members.                                                    |
| `/supertypes/M`                                       | A base type or implemented interface.                                                           |

**The rules**, which the SDK builders make hold and the Engine checks:

1. Each `of` is one of the structures above and resolves in this declaration's
   `contract` (after the extractor's own ordering, since the builder writes the
   fragments from the same items as the facts).
2. **Runs**: for every structure, the fragments that belong to it are
   contiguous, so runs nest and `written` is a tree over the text.
3. **Coverage**: an overload with a parameter-list run has a nonempty run for
   each of its parameters. Other structures are covered as far as the extractor
   chooses, which can grow without any change to the schema.
4. Joined, the texts equal `data.signature`, byte for byte. A declaration with a
   nonempty `written` has a `signature`, even where `signature` is optional, so
   a change to the text is always compared there.

A declaration either has valid `written` or none: a reader never guesses from a
partial one.

### Where things live

- **Separators** belong to the structure whose siblings they separate (the list,
  the union, `/signatures`), never to either sibling, so they come and go with
  the list, and a renderer that keeps them plain needs no rule about text.
- **Markers** (`*`, `/`) are `operator` fragments in the list: syntax between
  parameters, marked when they change.
- **Brackets**: a list's opening and closing are its own fragments without a
  kind at its start and end. A receiver, a marker or a separator in the list
  carries its kind, so a reader tells it apart from a bracket and compares it
  with the items.
- **Receivers** keep today's facts: Rust's `self` is `parameters/0` (its run is
  `&mut self`), Python's and TypeScript's have no fact, so they are `receiver`
  fragments in the list. A `receiver` fact of the contract would make the
  languages agree, but it changes how Rust's rules count parameters and needs
  its own migration and fixtures; it is a separate decision.
- **Destructured parameters**: the pattern is the run of the parameter the
  extractor names `__0`.
- **Generics, return types, unions and supertypes**: runs of their own pointers,
  when the extractor writes them.

## Comparison and compatibility

- **Change detection** compares `signature` as today and ignores `written` on
  both sides: any real change shows in `signature` or in `contract`, so a change
  only `written` shows (an extractor that starts writing it, or tags `self`
  differently) is never a change. `api/v0`'s data rules mark `written` as
  [presentation data](../contracts/extractions.md#presentation-data)
  ([0074](../../.decisions/0074-presentation-data.md)), which the Engine skips
  on matched pairs, the omitted-item checks included, and which renderers leave
  out of their changed fields (`presentationFields`).
- **`api-compatibility`** is unchanged: it reads facts from `contract`, and its
  two text rules (`presentation` and `unrecordedTypeParameters`) read
  `signature`.
- **`printed`** is unchanged: the toolchain's own print, a compatibility fact
  ([0043](../../.decisions/0043-public-api-fidelity.md)). A change only
  `printed` shows stays `unknown` even when `signature` also changes. Where a
  toolchain prints structured parts (Roslyn's `ToDisplayParts`, Swift's
  declaration fragments), the extractor builds `written` from them, so it is as
  faithful without being the same fact.
- **Readers first**: `data` is open, so an Engine released before this accepts
  `written` but would count it arriving as a change. A release that ignores it
  goes out before any built-in writes it.

## The renderer

- Where both revisions have `written`, it matches parameters by their facts (by
  name, a rename in place by position and type), never by pointer index, so a
  parameter inserted early doesn't make later ones look moved. A parameter only
  one side has is added or removed with its run; one out of order is moved;
  inside a kept one, its run is diffed as text. Separators stay plain. Overloads
  pair as today, each by its `/signatures/N` run.
- Where either side has none (Go, OpenAPI, routes, an artifact from before), it
  diffs `signature` as text with the separator rule, and never splits it into
  parameters.
- `parameters.ts`, `parameter-groups.ts` and the parameter part of
  `single-quotes.ts` are deleted.

## Size

The example above is about 1 KB against 74 bytes for the string. The required
structure is what the diff needs (overload, list, parameters, separators); kinds
and finer runs are optional, so an extractor can stop at structure. The first
extractor batch measures the compressed artifact and parsed memory on a large
API before making kinds a default.

## Which extractors can write it

| Extractor                                         | Today                                                  | `written`                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `python-public-api` (helper in `python-api`)      | Assembled per parameter, overloads by line             | Easy.                                                                                                            |
| `php-public-api` (`php-api`)                      | Assembled per parameter                                | Easy.                                                                                                            |
| `mcp-server` (`mcp`)                              | Built from the contract's parameter vector             | Easy.                                                                                                            |
| `graphql-schema` (`graphql`)                      | Source order; contract sorted by name                  | Easy: pointers find each argument. Union members and directive locations as runs too.                            |
| `rust-public-api` (`rust-api`)                    | Assembled per input from rustdoc JSON                  | Easy to medium.                                                                                                  |
| `typescript-public-api`                           | Assembled per parameter (`text.ts`), overloads by `; ` | Medium: align the text and contract loops.                                                                       |
| `swift-public-api` (`swift-api`)                  | Symbol-graph `declarationFragments`                    | Medium: the fragments' kinds map to ours; runs from `internalParam`/`externalParam` and the extractor's scanner. |
| `dotnet-public-api` (`dotnet-support`)            | Roslyn `ToDisplayString`                               | Medium: `ToDisplayParts` gives kinded parts with symbols to group into runs.                                     |
| `go-public-api`, `openapi-spec`, route extractors | Assembled or printed; no `contract.signatures`         | Nothing to point at yet; `written` optional, so no change.                                                       |

## Compared with the earlier drafts

- **Per-item `rendered`** (text on `contract.signatures[]` and `parameters[]`
  with `head`, `receiver`, `tail`, `lead` and a `position` to undo GraphQL's
  sorting) put presentation inside the closed fact records, so every place that
  compares facts had to strip it, and its `head`/`tail`/`lead` taxonomy fit one
  way of drawing a parameter list and nothing else. `written` keeps `contract`
  pure, is one ordered stream with no reassembly rule, covers unions, generics,
  returns and non-callables, and carries kinds for highlighting.
- **A separate pieces list linked by index** was closest to this, but had no
  structure above or below a parameter, so compact views, member diffs and
  highlighting had nothing to stand on.

## Order of work

1. **Readers**: the schema (`written`, its rules), the Engine (validation,
   ignoring `written` in change detection), the SDK builders and the
   `writtenText(entity, pointer)` helpers, and the `api` renderer reading it
   (#1360's matching, fed by runs) with the text fallback. Released.
2. **Writers**, each batch regenerating its fixtures and goldens and measuring
   size: GraphQL and Python first (sorted facts; receivers and markers), then
   MCP, Rust and PHP; Swift and .NET; TypeScript after the open TypeScript pull
   requests that touch `text.ts`, `declaration.ts` and `members.ts`. Python
   checks `git merge-tree` against the open Python pull requests first.
