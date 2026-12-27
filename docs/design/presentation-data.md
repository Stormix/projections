# Presentation data

Status: accepted, including the owner's sign-off on the new SDK concept
(decision [0035](../../.decisions/0035-sdk-functions-for-built-ins.md)).
Decision: [0074](../../.decisions/0074-presentation-data.md).

## The problem

Ecosystems have semantics and idioms that would be exhausting to represent as
derivations of standardized structured data: a declaration as its language
writes it, a version constraint in its package manager's syntax, a setting in
its tool's notation. Modeling each of them would build every ecosystem's
semantics into extractors and renderers alike. It is simpler to let an extractor
include such a value in its ecosystem's own idiom, on the understanding that it
is there specifically for presentation: renderers show it, and nothing has to
understand it. The item's structured fields stay the semantic source of truth,
and they are what a comparison judges. Factual content belongs there;
presentation is for how the ecosystem says it. The line isn't sharp, since an
idiom can carry nuance the structured fields don't, so when unsure, an extractor
models it as structured data.

The first case is an `api/v0` declaration's `written` (decision 0049, in
[#1360](https://github.com/githubnext/projections/pull/1360)): its text as the
language writes it, each fragment pointing into `contract`. When a printer
changes its spacing, `written` changes and `contract` doesn't. That must never
count as an API change.

[#1360](https://github.com/githubnext/projections/pull/1360) handles this with a
list in Engine code, `PRESENTATION = [["written"]]` for `api/v0` in
`volatility/assess.rs`. That works, but:

- Nobody can read it. Schemas, extractors and renderers can't see which data is
  presentation.
- An extractor can't mark its own data as presentation, for example a formatted
  summary under the default schema.
- Adding a field means an Engine change.

`volatile` and generated values already have their own semantics, declared in
the open. Presentation should too.

## Proposal

### One concept, declared by whoever owns the field

A top-level `data` field is **presentation** if either of these declares it:

1. **The schema**, for fields the schema defines. A data rule's field gains
   `presentation: true`. `api/v0`'s `written` is the first. This is a fact about
   what the field means, so it belongs with the field's type and description in
   `domains.ts`. From there it's published in `data-rules.json` and the
   reference docs. Every `api/v0` extraction gets it without restating it, so no
   extractor can forget it.
2. **The extraction**, for data the extractor owns. A new top-level
   `presentation` list names whole top-level `data` fields:

   ```json
   "presentation": [{"field": "display", "kinds": ["service"], "collection": "entities"}]
   ```

   - `field` is one `data` key. It isn't a pointer: there are no `*` segments
     and no nested paths.
   - `kinds` and `collection` are optional and default as they do for
     `volatile`.
   - The list holds at most 256 entries.

   Presentation is a property of a whole field, in both places. That makes it
   simple to check, and the Engine, the kit and renderers can all apply it the
   same way. They already compare top-level fields as whole values, so they
   never have to decide what a skipped child means for its parent or its
   siblings.

Guardrails on extraction declarations. The Engine enforces each one, and each
gets a failing-input test:

- **Ownership.** An extraction can't declare a field that any data rule of its
  schema defines for that collection and those kinds. The check covers every
  vocabulary, not just the ones the extraction declares, so a matched item can't
  be extractor-owned on one side and vocabulary-owned on the other. The schema
  decides what its fields mean.
- **No overlap with volatile values.** A declared field can't be targeted by a
  `volatile` path (including one whose first segment is `*`), hold a generated
  value's `basis`, or feed a tolerance, for any kind both cover, and a field the
  schema marks can't be either.
- **Both versions must agree.** A field is presentation for a matched pair only
  when it is for both versions, each marked by the schema or declared by its own
  extraction (an intersection). Each side's own checks keep volatile rules off
  its presentation fields, so no volatile rule reaches a field the pair skips.
  - This is stricter than `volatile`, where one side's declaration is enough.
    Here a newer extractor can't reclassify a fact that the older extraction
    still treats as data.
  - A newly declared field still compares normally for one comparison, the one
    that straddles the change. That's a one-time cost of adopting it.

A schema mark applies to both versions too, unless an item's kind changes to one
the mark doesn't cover: then the field compares like data.

### Semantics, next to volatile and generated values

|                                       | volatile                                                  | generated                          | **presentation**                                |
| ------------------------------------- | --------------------------------------------------------- | ---------------------------------- | ----------------------------------------------- |
| What it says                          | may vary between runs at one revision                     | worded freely from a basis         | shows the item in its ecosystem's idiom         |
| Difference in a comparison            | expected variation, within or beyond tolerance (`varied`) | a change only if the basis changed | **never a change, and not listed in `varied`**  |
| On one side only                      | a change                                                  | a change                           | **not a change**                                |
| Rerun check, two runs at one revision | `within` or `beyond` its tolerance                        | `within` if the basis is equal     | **`beyond`**: output must still be reproducible |
| Validated against data rules          | yes                                                       | yes                                | yes                                             |
| In the canonical form and digest      | yes                                                       | yes                                | yes                                             |

Each row, explained:

- **Comparison.** A matched pair whose only differences are presentation is
  judged as identical. The comparison may omit it. If it lists the pair, the
  status is `unchanged`. A pair that changed for another reason is `modified` as
  usual. Comparison integrity checks (omitted items, hidden changes, status)
  skip presentation fields, which is what #1360's `Declarations::same_content`
  already does.
- **Rerun.** Presentation means "not a fact", not "may vary". A printer that
  formats differently on two runs at one revision is still a reproducibility
  bug.
  - The rerun check uses the same assessment code as comparisons, so it gets an
    explicit mode with no presentation skip.
  - The top-level `presentation` declarations must also match between runs, like
    `volatile` (`/presentation` in `beyond`).
  - A changed presentation value and a changed declaration list are tested
    separately.
- **Items, not values.** Presentation covers values on matched items. An item
  added or removed is still a change, whatever its presentation fields hold.
- **Validation.** Presentation is still data. `written`'s structural check
  (0049) is unchanged, and data-rule types still apply.
- **Canonical form and digest.** Presentation stays in, along with the
  declarations. An extraction's digest is its identity. Two extractions that
  render differently aren't the same artifact, and a cache keyed on the digest
  must not serve stale text.

### `printed` stays separate

`ONE_SIDED = [["contract", "printed"]]` is a different rule:

- When both sides have `printed`, it is compared. Decision
  [0043](../../.decisions/0043-public-api-fidelity.md) makes it a compatibility
  fact: a printed change is an API change.
- It's skipped only when one side lacks it, because extractions from before
  `printed` existed don't know it. Missing means "unknown", not "removed".

That's a rollout tolerance, not presentation. Folding it in would make printed
changes vanish. It stays as it is. If more "unknown when absent" fields appear,
they could get their own declared concept later.

The protocol's envelope fields `labelFormat`, `labelParts` and `evidence` also
stay as they are. The protocol defines them as non-semantic (`parse/api.rs`
`semantic`). Presentation covers `data`, which schemas and extractors own.

### How readers and renderers see it

- **The Engine** builds the effective presentation fields once per comparison:
  the fields presentation for both versions of each pair. It skips them wherever
  it compares content today: `Declarations::judged`, `same_content` and the
  integrity checks.
- **Renderers** get the comparison document, which carries both extractions. The
  schemas package and the renderer SDK gain
  `presentationFields({before, after})`. Its `of(collection, before, after)`
  returns the same set the Engine uses for a pair, from the data rules and the
  two `presentation` lists; tests on both sides cover the same cases.
  - The kit's generic data-change rows skip presentation fields. A pair modified
    for some other reason won't list "written changed" as a data change.
  - The graph canvas never marks a presentation field it shows as a badge
    (`CardBadge.field`), a header metric (`CardMetric.path`) or the detail
    (`detailField`) as changed: the diff shows the After value, and each
    revision still shows its own while scrubbing. A folded card has its members'
    presentation fields, by their kind.
  - Renderers still read presentation values freely. That's what they're for:
    the api renderer draws signatures from `written`.
- **Inspector and `projections check`** list a presentation declaration next to
  `volatile` in the extraction summary. No new check is needed: the Engine's
  validation covers it.

### Schema and protocol (0012)

Every change is additive:

- The extraction schema gains an optional top-level `presentation` array, with a
  `$defs/presentation` item of `{field, kinds?, collection?}`, closed.
- A data rule's field gains optional `presentation: true` in `domains.ts`,
  `data-rules.json`, the Engine's `Field` and the reference docs.
- `api/v0` marks `written` as presentation in #1360.

There's no protocol version bump.

**Readers first.** The extraction root is closed, so an older Engine rejects an
extraction that carries `presentation`. The release that adds the concept only
reads the field: the Engine and the renderer SDK. SDKs that emit it ship in that
release too, but no bundled extractor sets it until the next release.

Readers-first is a deployment constraint, not a compatibility guarantee.
Comparisons are saved and rechecked, so an older Engine can reject a newer
comparison that omitted a presentation-only pair. It reads that pair as a hidden
change. That already holds for #1360's `written`. The docs will state the
minimum Engine for reading such comparisons, and a mixed-release test will cover
it. Any cached comparison key includes the Engine version, because a schema flag
changes results without changing the extraction's bytes.

#1360 needs no extraction-level declaration at all. `written` is presentation
through `api/v0`'s data rule, which lives in the Engine and ships with it.
Readers-first holds automatically for #1360.

### SDK surface: the sign-off request

Under 0035, a new SDK concept needs the owner's sign-off. The concept is "a
presentation declaration", added in all six extractor SDKs next to each SDK's
existing `Volatile` type. Like `Volatile`, it's a protocol type plus an
extraction field, generated from the schema, with no builder function.
"Generated" covers the types only. Each SDK's emitter still needs code: Python's
`_extraction.py` rejects unknown fields, and Go has its own wire encoder. Each
SDK gets a round-trip test, and a test that an unset field is omitted. In Rust,
a new public field on `Extraction` breaks struct literals that list every field.
JSON stays compatible, but Rust source doesn't, so the changelog calls that out:

| SDK        | Type                       | Extraction field                          |
| ---------- | -------------------------- | ----------------------------------------- |
| TypeScript | `Presentation`             | `presentation?: Presentation[]`           |
| Python     | `Presentation` (TypedDict) | `"presentation"` in `fields`              |
| Rust       | `Presentation`             | `presentation: Option<Vec<Presentation>>` |
| Go         | `Presentation`             | `Extraction.Presentation []Presentation`  |
| .NET       | `Presentation`             | `Extraction.Presentation`                 |

The `Written` builders (0049) don't declare anything: the schema does. The SDK
concepts table (`sdk-concepts.ts`) gains a "presentation declaration" row.

### The name

"Presentation" is the owner's word. It's already used in three places:

- Invariant 0005 names the layers: collection, acquisition, semantic processing
  and presentation (the renderers).
- A projection definition has a `presentation` object, for kind colors and
  fields.
- The renderer SDK has a `presentation/` module.

The meanings agree: each is about how things look, never what they say. Here the
semantic layer leaves presentation data out of its semantics, which is 0005's
split applied to a single field.

If the owner would rather avoid the overlap, `display` is the alternative. It's
unused in the schemas and reads plainly: "display fields never change".

### What `written` gets, exactly

The guarantee is that `written`'s own changes (its fragments, pointers and
kinds) are never a change. It doesn't make every reformatting free:

- `data.signature` stays a compared field in v0 (0049). A printer that changes
  the joined text still changes `signature`.
- Where a declaration has no `signature`, `written` is skipped entirely, and its
  facts are compared through `contract`, which the fragments point into.

### What #1360 changes

Once this lands, #1360 rebases onto it:

- Delete `const PRESENTATION` and `fn presentation(schema)` from
  `volatility/assess.rs`. `Declarations::of` takes the effective fields from the
  Engine's presentation set.
- Mark `written` `presentation: true` in `api/v0`'s all-kinds rule in
  `domains.ts`, and regenerate `data-rules.json`, the reference docs and the SDK
  schema types.
- Keep the tests
  (`an_api_declarations_written_form_is_never_a_change_of_its_own` and the
  comparator's `a_declarations_written_form_is_presentation_never_a_change`).
  They now exercise the schema flag.
- 0049 and `signature-pieces.md` point to 0074 instead of saying "change
  detection ignores it".
- The api renderer's `drawnByRow` keeps `signature` and `attributes`, which are
  drawn elsewhere and aren't presentation. It gets `written` from
  `presentationFields`.

### Order

1. **The presentation PR, from main.**
   - Schema: the extraction field and the data-rule flag.
   - Engine: parse, validate (overlap, ownership and the cap), the union, and
     skips in comparison, integrity and rerun.
   - SDK types in all six extractor SDKs, and the renderer SDK helper.
   - Kit data rows.
   - Decision 0074, docs and a changelog fragment.
   - A failing-input test for every rule, and for the semantics: a both-sided
     difference, a one-sided difference, a rerun reported as beyond, and the
     digest including presentation.
2. **#1360**, rebased on main and that PR, with the changes above.
3. **The writers**, after the release, as already planned.

## Open question: comparators that never receive presentation

The owner raised whether presentation fields should not be handed to comparators
at all. It would make the philosophy structural: if a comparator can't read an
idiom, it can't depend on one. This PR doesn't do it; this section weighs it.

**What comparators receive today.** There are two kinds, both Projections' own
WebAssembly modules (users never supply one): the default comparator, and the
rules interpreter running a comparator file (anyone's, and built-ins such as
`api-compatibility`). Both receive the two whole extractions, as
`{protocolVersion, before, after, baseline, options}`. Presentation is applied
afterwards, by the Engine: its assessment of each pair skips presentation fields
(`volatility/assess.rs`), and its integrity check holds every one-to-one change
to that assessment (`comparison/integrity.rs`), so no comparator can make a
presentation-only difference a change or hide a real one.

**What stripping would change.** The Engine could remove presentation fields
from the extractions it hands either module, and keep the full extractions for
everything else:

- Validation, digests, the canonical form and rerun checks read the extractions
  themselves, not a comparator's input, so they don't change. Nor does `varied`:
  a presentation field can't overlap a volatile path.
- Renderers build their model from both extractions and the comparison, so they
  still show both values.
- The default comparator's groups of identical changes compare every `data`
  field, so today a presentation difference can keep two otherwise identical
  changes apart. Stripping would fix that.
- A comparator file loses the idiom. A rule that quotes it in a summary (a
  signature as written), matches unmatched items by it in an `identity` pass, or
  classifies by it would stop working, or would type-check against data that no
  longer arrives. None of the built-in rules reads one today:
  `api-compatibility` reads `contract` and its signatures, never `written`.
- Presentation is decided per pair (both versions must declare it), but a
  comparator's input comes before pairing. The Engine could strip only what both
  extractions mark for an item's kind and collection (every schema-marked field,
  and an extraction-declared field both extractions declare), which agrees with
  the pair rule except for an item whose kind changes between them.
- It changes the comparator protocol's input, so the interpreter's documentation
  and any comparator test fixtures that carry presentation fields change with
  it.

**Recommendation.** It is feasible, and cheapest now, while no bundled extractor
writes `presentation` and no built-in rule reads a presentation field, so
nothing depends on the current behavior. Do it as its own decision rather than
in this one: strip at the Engine's boundary for both modules, as above, and
decide separately whether comparator summaries need the idiom (for example, a
read-only view a summary may quote but identity and classification can't use),
since quoting a signature in a sentence is itself a display concern.

## Critique and responses

A rubber-duck review, on a different model family, found these:

1. **An extraction-level declaration could erase real changes in open data.**
   One `/data/*` declaration, or one side reclassifying the other's field, would
   silence every data change. _Adopted:_ whole fields only, no wildcards, and
   extraction declarations apply only when both sides agree.
2. **Ownership must hold on both matched items, across vocabularies.**
   _Adopted:_ the check covers every rule of the schema, whatever vocabularies
   are declared.
3. **Overlap must be resolved on the pair, and reruns must not skip.**
   _Adopted:_ the overlap check runs on the pair too, and the rerun check gets
   an explicit no-skip mode.
4. **The flag doesn't make signature reformatting free.** _Adopted:_ the
   guarantee now reads "`written`'s own changes".
5. **Nested paths need one rule shared by the Engine and renderers.** _Adopted:_
   whole top-level fields, with shared fixtures.
6. **Readers-first doesn't protect saved comparisons.** _Adopted:_ the docs
   state the minimum Engine, a mixed-release test covers it, and cache keys
   include the Engine version.
7. **SDK support is more than generated types.** _Adopted:_ emitter code,
   round-trip tests and the Rust source-compatibility note.

It agreed on two points: the schema flag is the right home for `written`, and
`printed` stays separate.

## Rejected alternative

**Declare it only in the extraction, with the api SDK's `Written` builder adding
the declaration.** This was the first idea. It mirrors `volatile` exactly, but
`volatile` is per-extraction because volatility depends on how an extractor
computes a value. Whether `written` is presentation depends only on what
`api/v0` says the field is. Putting it in the extraction would have every
`api/v0` extractor restate a schema fact. An extractor that writes the JSON
itself, without the SDK, could forget, and then reformatting becomes an API
change. Renderers couldn't know statically. And #1360 would have to wait for a
readers-first release, because older Engines reject the new extraction field.

The hardcoded list is rejected for the reasons above. A schema-only flag is
rejected because extractors would have no way to mark their own open data.
