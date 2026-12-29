# Generated values, declared apart from volatile values

Status: **proposed.** It applies proposed decision
[0083](../../../.decisions/0083-special-values-are-peers.md) (volatile,
generated, propagated and presentation values are peers, each in its own list)
to generated values, through
[0093](../../../.decisions/0093-schema-field-replaced-in-three-steps.md)'s
procedure for replacing a field. Nothing here is implemented. The definitions it
relies on are drafted on one page,
[special values](../../concepts/special-values.md).

## Settled decisions this touches

- [0012](../../../.decisions/0012-additive-schemas.md): schemas evolve strictly
  additively within a major version. This proposal adds fields to
  `extraction/v0` and `comparison/v0`, deprecates the old ones, and removes them
  only in `extraction/v1` and `comparison/v1`.
- [0048](../../../.decisions/0048-deprecation-optional-before-1-0.md): before
  1.0, deprecation is optional, and a shipped deprecation needs an open removal
  issue. The old form is deprecated, not removed, because 0012 requires it; the
  implementing pull request opens the issue.
- [0041](../../../.decisions/0041-ci-flag-becomes-remote.md): `--ci` stayed for
  one minor version. That window isn't available here, since a schema field
  can't go within v0 (0012). 0041 is a precedent only, not a rule this follows.
- [0093](../../../.decisions/0093-schema-field-replaced-in-three-steps.md)
  (proposed): a schema field is replaced in three steps. This proposal is its
  first application.
- [0003](../../../.decisions/0003-ci-job-projects-own-commit.md): a pull
  request's comparison reads the base commit's published artifact. An artifact
  written by an older release must keep comparing, so the Engine keeps reading
  the old form and normalization never rewrites it.
- [0004](../../../.decisions/0004-one-engine.md) and
  [0005](../../../.decisions/0005-separate-layers.md): the Engine alone judges
  generated values, native and Wasm alike; extractors declare them, and
  renderers and hosts draw the judgment.
- [0009](../../../.decisions/0009-public-sdks-for-first-party.md),
  [0035](../../../.decisions/0035-sdk-functions-for-built-ins.md) and
  [0111](../../../.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md):
  every SDK gets the new declaration from the published schemas through
  `tools/sdkgen`.
- [0040](../../../.decisions/0040-no-surprise-network-use.md): unchanged. An
  extractor that calls a model is trusted repository code that declares
  `network` and its credentials, as the
  [generated values design](../generated-values.md#6-trust-provenance-and-agents)
  says.
- [0074](../../../.decisions/0074-presentation-data.md), presentation data,
  accepted from [#1616](https://github.com/githubnext/projections/pull/1616),
  and 0077, propagated values, proposed in
  [#1660](https://github.com/githubnext/projections/pull/1660): both already
  treat volatile, generated, presentation and propagated as separate
  declarations that may not overlap. This proposal makes the shipped contract
  match them. [Where the documents disagree](#where-the-documents-disagree)
  lists what differs.

## The problem

The shipped contract declares a generated value as a kind of volatile value:

```json
"volatile": [
  {"kinds": ["class"], "path": "/data/summary", "generated": true, "basis": "/data/summaryBasis"}
]
```

and defines it broadly, as "something an extractor produced from an identifiable
input, such as an LLM-written summary"
([extractions contract](../../contracts/extractions.md#generated-values)). The
[design](../generated-values.md#why) chose the name because "the mechanism
depends only on having an identifiable input, not on how the value was
produced", and rejected a separate list because "a generated value _is_ a
volatile value; only its tolerance rule is new"
([alternatives rejected](../generated-values.md#alternatives-rejected)).

Both readings are wrong about what the two things mean:

- **Volatile** is a statement about the inspected system. Its own nature makes
  the output differ between runs at one revision (performance data is the
  typical case), and people define the tolerance that separates a substantial
  difference from one that isn't.
- **Generated** is a statement about where a value came from. Something outside
  the system, semantic compute such as a language model, summarized information
  about the system. The value is judged by what it was generated from, its
  basis, not by its wording.

They're peers. Neither is a subset of the other. They share a mechanism (a
declared path whose difference the Engine judges specially), and that's all. The
confusion reaches every layer that reads the declaration: the schema calls
volatile "values that may vary between runs" and then puts a model's summary in
it (`packages/schemas/schemas/extraction/v0.json:319`), the Engine reports
generated judgments as `varied` with `within`
(`packages/engine/src/parse/encode.rs:308`), rules read `Varied.generated`
(`packages/comparators/rules/language.json:378`), and the "identifiable input"
definition admits a deterministic value computed by a fixed rule, which is
[propagated](../../concepts/special-values.md#propagated), not generated.

## Proposal

### 1. Declaration

An extraction gets a top-level `generated` list beside `volatile`:

```json
"generated": [
  {"kinds": ["class"], "path": "/data/summary", "basis": "/data/summaryBasis"},
  {"kinds": ["class"], "path": "/data/methods/*/summary", "basis": "/data/methods/*/summaryBasis"}
]
```

- `path` and `basis` are required, each a `/data/` pointer with the same RFC
  6901 escapes and `*` matching as `volatile`. `basis` may use only the `*`
  segments `path` has, matched in order, as today.
- `collection` (`entities` by default, or `relationships`) and `kinds` work as
  on `volatile`.
- There's no `generated: true` (the list says it) and no `tolerance` (the basis
  is the judgment). An unknown field is rejected.
- At most 256 declarations, counted apart from `volatile`'s 256.
- The basis value on each item is unchanged: an object of 1 to 16 named parts,
  each a nonempty string of at most 256 UTF-8 bytes, present exactly when the
  value is.
- Normalization works as for `volatile`: explicit collection, sorted kinds,
  sorted declarations, and an empty list dropped. The normalized list is part of
  the canonical bytes, so extractions without it keep their bytes and digests.

Validation, with the codes the Engine reports:

<!-- prettier-ignore -->
| Code | When |
|---|---|
| `invalid-generated-path` | `path` or `basis` isn't a pointer under `/data/`, or `basis` uses a `*` its `path` lacks |
| `duplicate-generated` | Two declarations share collection, kinds and path |
| `generated-limit` | More than 256 declarations |
| `generated-volatile` (new) | A `generated` path overlaps a `volatile` path for a collection and kinds both cover (a `*` overlaps any segment). No value is both. Only a declaration in the new list is checked; see below |
| `generated-basis` (new) | A `generated` path, its own or another's, is a basis path, inside one or contains one |
| `volatile-basis` | A `volatile` path overlaps a basis, as today |
| `invalid-basis`, `missing-basis`, `orphan-basis` | Unchanged |

`invalid-generated` and `invalid-type` on `generated` stay for the deprecated
form only.

The new checks apply only to declarations in the new `generated` list. A
deprecated `volatile[].generated` declaration keeps today's rules until
`extraction/v1`: today a generated `/data/summary` for `class` may sit beside a
plain volatile declaration of the same path for every kind, the generated one
winning, and rejecting that now would invalidate saved extractions and a pull
request's base artifact. An extraction that uses both forms is checked across
them: a new-form declaration may not overlap an old-form one.

### 2. No value is two kinds

Each kind of special value covers its own values, and identity is never special.
Within one extraction the Engine rejects every overlap:

<!-- prettier-ignore -->
| | volatile | generated | a generated basis or a propagated cause | presentation (0074) | propagated (0077) |
|---|---|---|---|---|---|
| **volatile** | allowed (tighter bound wins) | `generated-volatile` | `volatile-basis` | rejected by 0074 | rejected by 0077 |
| **generated** | `generated-volatile` | `duplicate-generated` when identical | `generated-basis` | rejected by 0074 once it names generated paths (see [disagreements](#where-the-documents-disagree)) | rejected by 0077 |
| **identity** (IDs, kinds, labels, endpoints, anything matching reads) | outside `/data/` | outside `/data/` | outside `/data/` | top-level `data` fields only | rejected by 0077 |

A basis stays ordinary data. It isn't volatile, generated, presentation or
propagated, and the Engine judges it only through its value, never as a data
difference of its own. #1660 gives propagated values a required `cause`, which
explains a difference and lets it go uncounted only when a cause part changed
too; the same rule covers it.

Across the two sides of a pair, declarations from both apply, as today. When one
side declares a path generated and the other declares it volatile (an extractor
that changed its mind between revisions), the generated judgment applies, as "a
generated declaration is tighter than any non-generated one" does today, and a
basis on one side only puts the value beyond its basis.

### 3. Comparison

A change gets a `generated` list beside `varied`. `varied` keeps volatile values
only.

```json
{"id": "class:OrderService", "status": "unchanged", "correspondence": "exact",
 "before": ["class:OrderService"], "after": ["class:OrderService"], "collection": "entities",
 "generated": [{"path": "/data/summary", "basis": "equal"}]},
{"id": "class:Cart", "status": "modified", "correspondence": "exact",
 "before": ["class:Cart"], "after": ["class:Cart"], "collection": "entities",
 "generated": [{"path": "/data/summary", "basis": "changed", "because": ["input"]}]}
```

<!-- prettier-ignore -->
| Before and after | Entry | Effect on the pair |
|---|---|---|
| Neither side has the value, or equal values and equal bases | none | none |
| Different values, equal bases | `{path, basis: "equal"}` | `unchanged` if nothing else differs |
| Different bases, values equal or not | `{path, basis: "changed", because}` | `modified` |
| The value on one side only | `{path, basis: "before-only"}` or `"after-only"` | `modified` |

These are today's judgments
([judging one generated value](../generated-values.md#judging-one-generated-value)),
reported in their own place. `because` keeps its meaning: the basis parts that
differ, in UTF-16 order, including parts on one side only. The comparison gets a
`generation` summary, `{equal, changed}`, present exactly when a change has
`generated`, beside `variation`, which then counts volatile values only.

Comparison validation (`inconsistent-variation` today) checks `generated`
entries as it checks `varied`, so no comparator can drop a changed basis or
report it as equal.

### 4. Reruns

`vary` reports generated values in their own `generated` list, beside `within`
and `beyond`. A rerun compares items by ID across the whole extraction, so each
entry carries the item's `collection` and `id`, as `within` and `beyond` entries
do today, then the judgment fields it shares with a comparison's entry:
`{collection, id, path, basis, because?}`. `projections check` passes on
`basis: "equal"`, fails on `"changed"`, and keeps its tip about reusing values
through the generation store. Its warning for a `pure` definition that writes
generated values is unchanged.

### 5. Rules

`Change` gains `generated: list<Generated>`, with `path`, `basis` and `because`.
`Varied` loses `generated` and `because`. `generated.because(change)` and
`generated.only(change, parts)` keep their names, signatures and meaning,
reading the new list. A rule that reads `varied.generated` or `varied.because`
fails the rules check, with a message that names `change.generated`.

### 6. Everything else keeps its meaning

- **Generation store.** Keyed by the declared path and basis digest, harvested
  from `generated` (and from the deprecated form). The keys don't change, so a
  store from an older release keeps serving.
- **Extractor SDKs.** Every extractor SDK gains the `Generated` type and the
  extraction's `generated` field from the schemas (`tools/sdkgen`). `basis()`,
  `basisDigest()`, `generations()` and `generate()` don't change. The `Volatile`
  type's `generated` and `basis` stay, marked deprecated in each language's way
  (`tools/sdkgen` learns the schema's `deprecated`).
- **Renderer SDK and kit.** `generatedPaths(extraction, item)` reads both forms.
  A new `generatedEntries(change)` returns the change's generated entries from
  either comparison form, so renderers built on the new SDK draw old saved
  comparisons. `generatedWords(entry)` and `GeneratedText` take the new entry.
  What they draw doesn't change.
- **Hosts and agent tools.** The summary bar's "N regenerated", the detail
  card's Generated mark and Basis disclosure, and the `compare` and
  `current_view` wording don't change; they read the new list.
- **Provenance.** `provenance.generated` (`{values, reused, sources}`) doesn't
  change.

### 7. Rollout

Three steps, the first two in consecutive releases (0012, as 0074 does for
`presentation`). Readers first is a deployment requirement, not forward
compatibility: an Engine from before the Read release still rejects the new
fields, so anything that reads artifacts from the Write release on needs at
least the Read release. Keeping the old form is what lets newer readers read the
artifacts older releases wrote.

1. **Read.** The next release's Engine, rules, renderer SDK, hosts and CLI read
   `extraction.generated` and `change.generated`, and keep reading the old form.
   Writers still write only the old form. The schemas mark the old fields
   `deprecated`.
2. **Write.** The release after that, the Engine writes `change.generated` and
   stops writing generated entries in `varied`. The SDKs, examples
   (`class-summaries`, `model-upgrades`) and fixtures write
   `extraction.generated`. Readers still accept the old form. The CLI warns when
   an extraction uses `volatile[].generated`, naming the replacement, as it
   warns about the flat layout (`packages/cli/src/layout.rs:185`). The pull
   request opens the removal issue (0048).
3. **v1.** `extraction/v1` and `comparison/v1`, at or before 1.0, leave the old
   fields out entirely. v1 code reads a v0 artifact through one upgrade step at
   its edge, which moves each old-form declaration and entry to the new lists,
   so nothing past that step knows the old form. That closes the issue.

   The upgrade preserves what v0 judged. In v0 an old-form generated declaration
   may overlap a plain volatile one, the generated one winning, which v1 rejects
   (`generated-volatile`). Where kinds separate them (a generated
   `/data/summary` for `class` beside a volatile `/data/summary` for every
   kind), the upgrade narrows the volatile declaration to the document's other
   kinds, or drops it if none remain. Where they can't (both cover `class`, the
   volatile path a `*` that includes the generated one), the upgrade fails and
   names both declarations. From step 2 the CLI warns about that case, so an
   extractor can fix it before v1.

### The "removed in v1" ledger

[`packages/schemas/removed-in-v1.json`](../../../packages/schemas/removed-in-v1.json)
lists every field a v0 schema keeps only for compatibility: its schema, its JSON
pointer, what replaces it, how the v1 upgrade step handles it, and the decision
behind it. It starts with this proposal's four fields and the four conventions
hooks [0100](../../../.decisions/0100-how-a-built-in-is-customized.md) removes,
which `conventions/v0` already marks `deprecated`. An entry may come before the
release that marks its field.

The `removed-in-v1` gate (`npm run check:removed-in-v1`, part of
`tools check --fast`) fails when a schema marks a node `deprecated` without an
entry, or when an entry names a node its v0 schema doesn't have. When a v1
schema is written, the ledger is its list of what to leave out and what its
upgrade step must handle. Once v1 ships without a field, its entry moves by hand
from `removals` to `removed`; the check never infers that from where v1 puts its
nodes.

No built-in extractor writes generated values today
([design](../generated-values.md#hashing-a-basis)), so only custom extractors
and the examples move.

## Breaking changes and release notes

Nothing breaks at step 1. At step 2:

1. Comparisons report generated values in `change.generated`, not in `varied`;
   `variation` counts volatile values only. Tools that read `varied[].generated`
   from comparison JSON see no generated values.
2. Rules lose `Varied.generated` and `Varied.because`. A comparator that reads
   them fails its check until it reads `change.generated`.
3. A custom renderer built on an older renderer SDK draws no regenerated or
   changed-basis note until it's rebuilt on the new one.
4. An extractor that moves to the new form gets new extraction digests once.
5. An extractor that stays on the old form gets a deprecation warning; the
   `Volatile` type's `generated` and `basis` are deprecated in every SDK, which
   fails builds that treat warnings as errors.

Drafted fragments for the step 2 pull request (`behaviour-changes` and
`renderer-authors` are the sections' keys):

```md
---
section: behaviour-changes
---

- **Generated values have their own declaration, apart from volatile values** (#NNNN). A generated value, text a language model wrote about the system, is declared in the extraction's new top-level `generated` list (`{"kinds": ["class"], "path": "/data/summary", "basis": "/data/summaryBasis"}`) instead of with `"generated": true` on a `volatile` declaration. The old form still works in `extraction/v0` and is judged exactly as before, but it's deprecated: the CLI warns, and every SDK marks `Volatile`'s `generated` and `basis` deprecated, which fails a build that treats warnings as errors (removal: #MMMM). Moving to the new form changes an extraction's digest once. A declaration in the new list can't cover a value a `volatile` declaration also covers (`generated-volatile`). See [special values](docs/concepts/special-values.md).
- **Comparisons report generated values in `generated`, not `varied`** (#NNNN). Each change lists its generated values as `{path, basis: "equal" | "changed" | "before-only" | "after-only", because?}`, and the comparison's new `generation` summary counts them; `varied` and `variation` now cover volatile values only. In rules comparators, read `change.generated` instead of `Varied.generated` and `Varied.because`, which are gone; `generated.because` and `generated.only` are unchanged.
```

```md
---
section: renderer-authors
---

- **Read generated values with `generatedEntries(change)`** (#NNNN). Comparisons now report generated values in `change.generated` rather than in `varied`. `generatedEntries(change)` returns them from either form, so saved comparisons from older releases still draw; `generatedWords` and the kit's `GeneratedText` take the new entry. Rebuild a custom renderer on this release's SDK, or it shows no "Regenerated" note.
```

## Documentation the implementation changes

- [Extractions contract](../../contracts/extractions.md#generated-values):
  "Generated values" becomes its own section after "Volatile data", with the
  owner's definition, and "Volatile data" loses every generated case.
- [Comparisons contract](../../contracts/comparisons.md) and
  [contracts overview](../../contracts.md): `generated` on a change, the
  `generation` summary, `varied` for volatile only.
- [Generated values design](../generated-values.md): its "Why", "Decisions at a
  glance" items 1 and 3, the declaration and comparison sections, and the
  rejected "separate list" alternative point here; it keeps the store,
  presentation, trust and example sections.
- The SDK references (TypeScript, Rust, Go, Python, Java, .NET), the renderer
  SDK and kit references, the schema references (generated by `tools fix`), the
  [contribute a built-in extractor](../../guides/contribute-a-built-in-extractor.md)
  and [create a projection](../../agents/create-projection.md) guidance, and the
  projections skill (`packages/cli/templates/SKILL.md`): the new declaration,
  and the definition from [special values](../../concepts/special-values.md).

## Where the documents disagree

Read on December 27, 2026, from `main` for presentation
([0074](../../../.decisions/0074-presentation-data.md), merged from
[#1616](https://github.com/githubnext/projections/pull/1616)) and from the
branch of [#1660](https://github.com/githubnext/projections/pull/1660)
(propagated, 0077, last pushed at 9:41 PM). This list is for their authors and
the owner to settle, not settled here.

1. **Generated's definition.** The shipped contract and design say "produced
   from an identifiable input", whatever produced it. The owner's definition,
   used here and in #1660 ("an external semantic computer, a large language
   model"), is narrower. The presentation design's comparison table says "worded
   freely from a basis", which fits either.
2. **Presentation's guard after the split.** 0074 forbids a presentation field
   that a `volatile` path targets or that holds a generated value's basis. Today
   a generated path is a volatile path, so that also covers generated values.
   Once generated has its own list, 0074 needs to say "a `volatile` or
   `generated` path", or a field could be both generated and presentation. #1660
   already says "a volatile path, a generated value or its basis".
3. **Which side's declaration applies.** Volatile and generated apply from
   either side, the stricter judgment winning; presentation (0074) and
   propagated (0077) apply only where both versions declare them. This proposal
   keeps generated on either side: a declaration on one side can't hide a
   change, since a basis on one side only is already a change. No conflict,
   recorded because the rules differ.
4. **Two drafts of one page.** #1660's "Special values" section says it's
   written to become a docs page, and this proposal drafts
   [special values](../../concepts/special-values.md). They agree on substance,
   including the decision test's order. One should link to the other rather than
   both landing.
5. **How many SDKs.** 0074 says "all six extractor SDKs", but the PHP SDK
   ([its README](../../../packages/extractors/sdk-php/README.md)) has since made
   seven. This proposal says "every extractor SDK".
6. **Where generated values are listed.** #1660's side-by-side table lists them
   in `varied`, with `generated` and `because`, which is the shipped wire
   format; it leaves the split to this decision. If 0083 is accepted, that cell
   reads `generated`.

Settled since the first draft: #1660 renamed derived values to **propagated**
and named their pointer `cause`, so "basis" keeps one meaning, the inputs that
judge a generated value. #1660's presentation step now uses the owner's approved
0074 wording, as the page does. Its earlier "another field" source became "facts
outside its item". Both drafts agree that only volatile and generated values
(with an equal basis) are excused in a rerun.

## Open questions

1. The entry's field and values:
   `basis: "equal" | "changed" | "before-only" | "after-only"` reads well in
   JSON; `judged` or reusing `within` would keep it closer to `varied`. And the
   summary's name, `generation`.
2. Whether `vary`'s generated list and the comparison's should share one schema
   definition, as `varied` does today.
3. Whether the CLI's deprecation warning appears on every run or once per
   projection per run, as the flat-layout warning does.

## Alternatives rejected

[0083](../../../.decisions/0083-special-values-are-peers.md#rejected-alternatives)
records why the kinds are peers. For this replacement in particular:

- Moving the fields at once in v0, accepting the old form for one minor version
  as `--ci` was ([0041](../../../.decisions/0041-ci-flag-becomes-remote.md)):
  removing a field within a major version breaks 0012, and a pull request's base
  artifact written by the previous release would stop comparing.
- Keeping the old form in v1, deprecated: v1 would carry every v0 form forward,
  and each reader would handle two forms for as long as v1 lasts.
- Rewriting the old form into the new list during normalization: every existing
  extraction that uses it would change digest, and cached and CI artifacts would
  disagree with what they recorded.
- Requiring a basis part that names the model: the existing guidance leaves
  `model` out when an upgrade shouldn't regenerate, and the Engine can't verify
  what wrote a value anyway.

## Appendix: inventory

Every place that models or describes generated values, on `main` at `8de16c3a4`:
191 files. **Changes** marks a file the split changes; **unchanged** one that
only uses the basis, the store or the words, which keep their meaning. Each cite
is the first relevant line.

### Schemas (changes)

- `packages/schemas/schemas/extraction/v0.json:319` (volatile's description),
  `:342` (`generated`), and `basis` after it
- `packages/schemas/schemas/comparison/v0.json:62` (`varied[].generated`,
  `because`)
- `packages/schemas/src/typebox/extraction.ts:229`,
  `packages/schemas/src/typebox/comparison.ts:32`
- `packages/schemas/fixtures/sdk/round-trip.json:75`
- `packages/schemas/src/sdk-concepts.ts:200`, `tools/sdkgen/concepts.mjs:65`
- Unchanged: `packages/schemas/schemas/extraction-document/v0.json:62`
  (`provenance.generated`), `packages/schemas/src/typebox/documents.ts:229`,
  `packages/schemas/schemas/extractor-request/v0.json:128` and
  `packages/schemas/src/typebox/extractor-run.ts:5` (`generations`),
  `packages/schemas/fixtures/sdk/contract.json:30`,
  `packages/schemas/src/sdk.ts:85` and
  `packages/schemas/src/sdk-conformance.ts:28` (basis limits)

### Engine (changes)

- Parsing and normalization: `packages/engine/src/parse/volatile.rs:104`
  (`generated_basis`), `packages/engine/src/parse/comparison.rs:272`,
  `packages/engine/src/parse/encode.rs:154` (declaration), `:210` (`varied`),
  `:308` (`vary`), `packages/engine/src/parse/api.rs:105` (`generated_values`,
  `basis_digest`), `packages/engine/src/parse/mod.rs:21`
- Judgment: `packages/engine/src/volatility/declaration.rs:30`,
  `packages/engine/src/volatility/assess.rs:18`,
  `packages/engine/src/volatility/generated.rs:7`,
  `packages/engine/src/volatility/basis.rs:19`,
  `packages/engine/src/volatility/tolerance.rs:7`,
  `packages/engine/src/volatility/rerun.rs:2`,
  `packages/engine/src/volatility/mod.rs:25`
- Verified core: `packages/engine/verified/src/generated.rs:6`,
  `packages/engine/verified/src/tolerance.rs:354`,
  `packages/engine/verified/src/datum.rs:31`,
  `packages/engine/verified/src/lib.rs:24`,
  `packages/engine/verified/README.md:10`, `packages/engine/VERIFICATION.md:141`
- Tests: `packages/engine/tests/generated.rs:8`

### Comparators (changes)

- `packages/comparators/rules/language.json:138` (helpers), `:378`
  (`Varied.generated`, `because`)
- `packages/comparators/rules/src/library/generated.rs:23`,
  `packages/comparators/rules/src/library/mod.rs:164`,
  `packages/comparators/rules/src/interpret/mod.rs:24`,
  `packages/comparators/rules/editor/src/docs/inputs.rs:18`,
  `packages/comparators/rules/TESTING.md:20`
- `packages/comparators/default/src/matching.rs:43`
- Tests: `packages/comparators/rules/tests/generated.rs:2`,
  `packages/comparators/rules/tests/generated_only.rs:1`,
  `packages/comparators/rules/tests/library.rs:312`,
  `packages/comparators/default/tests/properties.rs:84`
- Examples:
  `examples/comparators/model-upgrades/model-upgrades.comparator.yaml:3`
  (unchanged: it uses only the helpers),
  `examples/comparators/model-upgrades/model-upgrades.comparator.test.yaml:15`,
  `examples/comparators/model-upgrades/README.md:4`

### Extractor SDKs

The declaration type changes in each SDK's generated schema; the basis and
generation helpers don't.

- TypeScript: `packages/sdk/src/extractor.ts:4`,
  `packages/sdk/src/extractor/request.ts:113`,
  `packages/sdk/src/extractor/constants/contract.generated.ts:9`,
  `packages/sdk/test/extractor.test.ts:10`, `packages/sdk/README.md:40`,
  `packages/cli/node/extractor.mjs:20` (the embedded bundle, regenerated)
- Python: `packages/cli/python/projections/schema.py:339` (`generated`, `basis`
  on `Volatile`), `packages/cli/python/projections/_generations.py:2`,
  `packages/cli/python/projections/__init__.py:33`,
  `packages/cli/python/projections/_contract.py:10`,
  `packages/cli/python/tests/test_pipeline.py:1`,
  `packages/cli/python/README.md:147`,
  `tools/scripts/reference-docs/python-sdk.mjs:90`
- Go: `packages/extractors/sdk-go/extractor/protocol.go:220` (`Volatile`),
  `packages/extractors/sdk-go/extractor/basis.go:17`,
  `packages/extractors/sdk-go/extractor/contract.go:14`,
  `packages/extractors/sdk-go/extractor/doc.go:4`,
  `packages/extractors/sdk-go/README.md:157`
- Java (`...` is
  `packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections`):
  `.../extractor/schema/Volatile.java:11`, `.../extractor/Basis.java:23`,
  `.../extractor/Generations.java:21`, `.../extractor/Contract.java:15`,
  `.../extractor/schema/GenerationSnapshot.java:8`,
  `.../extractor/schema/Request.java:82`,
  `packages/extractors/sdk-java/extractor/src/test/java/com/githubnext/projections/extractor/GenerationsTest.java:21`,
  `packages/extractors/sdk-java/extractor/pom.xml:15`,
  `packages/extractors/sdk-java/README.md:109`
- .NET (`...` is
  `packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor`):
  `.../Schema/Protocol.cs:635` (`Volatile`), `.../Generations/Basis.cs:11`,
  `.../Generations/Generations.cs:8`, `.../Contract/Contract.cs:17`,
  `packages/extractors/sdk-dotnet/conformance/Families/Generations.cs:11`,
  `packages/extractors/sdk-dotnet/test/GitHubNext.Projections.Extractor.Tests/SchemaTests.cs:28`,
  `packages/extractors/sdk-dotnet/README.md:58`
- Rust: `packages/extractors/sdk/src/schema.rs:361` (`Volatile`),
  `packages/extractors/sdk/src/generation.rs:23`,
  `packages/extractors/sdk/src/context.rs:492`,
  `packages/extractors/sdk/src/contract.rs:11`,
  `packages/extractors/sdk/src/lib.rs:36`,
  `packages/extractors/sdk/tests/generation.rs:1`
- Example: `examples/extractors/class-summaries/extract.mjs:2`,
  `examples/extractors/class-summaries/test/class-summaries.test.mjs:7`,
  `examples/extractors/class-summaries/README.md:6`,
  `examples/extractors/README.md:24`

### CLI and agent tools

- Changes: `packages/cli/src/tools/read/steps.rs:82` (reads
  `varied[].generated`), `packages/cli/src/tools/read/compare.rs:149`,
  `packages/cli/src/check/reproducibility.rs:43`,
  `packages/cli/src/determinism.rs:25`,
  `packages/cli/src/view/surface/page.rs:56`,
  `packages/cli/tests/generated.rs:1`, `packages/cli/templates/SKILL.md:716`
- Unchanged: `packages/cli/src/generation_store.rs:1`,
  `packages/cli/src/runtime/mod.rs:223` and
  `packages/cli/src/commands/mod.rs:117` (`--regenerate`),
  `packages/cli/src/runtime/extract.rs:219`,
  `packages/cli/src/runtime/container.rs:164`,
  `packages/cli/src/artifact/extraction.rs:202` (`provenance.generated`)

### Renderer SDK, kit and built-in renderers (changes)

- `packages/renderers/sdk/src/generated.ts:1` (`generatedPaths` reads
  `volatile`, `:85`), `packages/renderers/sdk/src/presentation/varied.ts:24`,
  `packages/renderers/sdk/test/generated.test.mjs:4`
- `packages/renderers/kit/src/react/generated.tsx:7`,
  `packages/renderers/kit/test/generated.test.mjs:5`; unchanged:
  `packages/renderers/kit/styles/generated.css:2`,
  `packages/renderers/kit/react.css:4`, `packages/renderers/sdk/icons.css:368`
- `packages/renderers/graph/src/facts/changes.ts:4`,
  `packages/renderers/graph/test/facts.test.mjs:337`,
  `packages/renderers/graph/fixtures/class-summaries-before.json:10`,
  `packages/renderers/graph/fixtures/class-summaries-after.json:10`,
  `packages/renderers/graph/scenarios.json:117`,
  `packages/renderers/graph/README.md:353`

### Hosts and integrations (changes where they read `varied`)

- Host core: `packages/host/core/src/model.ts:3`,
  `packages/host/core/src/details.ts:24`,
  `packages/host/core/src/details/generated.ts:3`,
  `packages/host/core/src/projection/derive.ts:353`,
  `packages/host/core/src/projection/filtering.ts:4`,
  `packages/host/core/src/projection/types.ts:192`,
  `packages/host/core/src/view-model.ts:156`,
  `packages/host/core/src/ui/summary-bar.tsx:374`,
  `packages/host/core/src/ui/detail-card/generated.tsx:41`; settings and toolbar
  wording unchanged: `packages/host/core/src/projection/settings-store.ts:48`,
  `packages/host/core/src/settings.ts:194`,
  `packages/host/core/src/ui/view-controls.tsx:330`,
  `packages/host/core/src/ui/view/toolbar.tsx:14`,
  `packages/host/core/src/ui/view/toolbar-more.tsx:8`,
  `packages/host/core/src/ui/blocks.tsx:13`,
  `packages/host/core/src/ui/index.ts:42`
- Host tests: `packages/host/core/test/generated.test.mjs:7`,
  `packages/host/core/test/varied.test.mjs:35`,
  `packages/host/core/test/store-selectors.test.mjs:27`,
  `packages/host/core/test/view-model.test.mjs:61`,
  `packages/host/core/browser/generated.spec.ts:6`
- VS Code UI: `packages/host/vscode-ui/src/varied.tsx:85`,
  `packages/host/vscode-ui/src/summary-bar.tsx:28`,
  `packages/host/vscode-ui/src/view-controls.tsx:256`,
  `packages/host/vscode-ui/src/toolbar.tsx:13`,
  `packages/host/vscode-ui/src/view/toolbar.tsx:12`,
  `packages/host/vscode-ui/src/blocks.tsx:15`,
  `packages/host/vscode-ui/src/index.ts:52`,
  `packages/host/vscode-ui/browser/generated.spec.ts:5`
- Integrations: `packages/integrations/vscode/src/current-view/page-text.ts:80`,
  `packages/integrations/vscode/src/current-view/types.ts:71`,
  `packages/integrations/vscode/src/webview/page-view.ts:52`,
  `packages/host/inspector/src/viewer/page-view.ts:37`
- Storybook (unchanged unless its fixtures carry the old form):
  `tools/storybook/stories/default/view.stories.tsx:135`,
  `tools/storybook/stories/vscode/view.stories.tsx:169`,
  `tools/storybook/src/icon-gallery.tsx:45`,
  `tools/storybook/stories/icon-uses.ts:25`

### Documentation

- Contracts (changes): `docs/contracts/extractions.md:327`,
  `docs/contracts/comparisons.md:42`, `docs/contracts.md:351`,
  `docs/contracts/renderer-frames.md:339`; unchanged:
  `docs/contracts/extractors.md:28`, `docs/contracts/saved-documents.md:100`
- Design (changes): `docs/design/generated-values.md:27`,
  `docs/design/declarative-comparators.md:170`,
  `docs/design/proposals/extractor-sdks.md:718`,
  `docs/design/proposals/changes-and-context.md:24`
- Guides and agent docs (changes, for the definition):
  `docs/guides/contribute-a-built-in-extractor.md:128` ("produced from
  identifiable inputs"), `docs/agents/create-projection.md:743`,
  `docs/guides/how-it-works.md:361`, `docs/guides/host-core.md:29`,
  `docs/guides/host-ui.md:218`, `docs/guides/renderer-kit-components.md:36`,
  `docs/builtins/renderers/graph/options.md:96`
- References (changes, most generated by `tools fix`):
  `docs/reference/schemas/extraction.md:150`,
  `docs/reference/schemas/comparison.md:46`,
  `docs/reference/renderer-sdk.md:889`, `docs/reference/renderer-kit.md:7311`,
  `docs/reference/renderer-messages.md:556`,
  `docs/reference/typescript-extractor-sdk.md:31`,
  `docs/reference/extractor-sdk.md:60`, `docs/reference/go-extractor-sdk.md:9`,
  `docs/reference/python-extractor-sdk.md:6`; unchanged:
  `docs/reference/schemas/extraction-document.md:32`,
  `docs/reference/schemas/extractor-request.md:33`,
  `docs/reference/theme-tokens.md:326`, `docs/reference/cli.md:157`
- Runner (unchanged): `docs/runner.md:46`, `docs/runner/caches.md:263`,
  `docs/runner/commands.md:161`, `docs/runner/execution.md:76`,
  `docs/runner/agent-tools.md:25`
- The icon's definition, "a value an extractor generated from a recorded basis"
  (`packages/renderers/sdk/src/icons.ts:80`), takes the new definition.
