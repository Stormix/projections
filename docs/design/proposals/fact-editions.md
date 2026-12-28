# Fact editions: a fact missing on one side is never ambiguous

Status: accepted as decision [0071](../../../.decisions/0071-fact-editions.md);
nothing here is implemented yet. Its design questions are settled
([Settled](#settled)).

A pull request's base is often extracted by an older release than its head, and
one CLI compares both files. When a fact (a field of an item's `data`) is
missing on one side, today's extraction can't say why. Either its value is the
default, which the extractor leaves out, or the extractor that wrote it didn't
know the fact yet. Every new fact settles this by hand, fact by fact, in the
Engine, the comparator rules and the docs, and contributors keep getting it
wrong in one direction or the other.

This proposal makes the schema say what each fact's default is, and makes each
extraction say which facts its extractor recorded. With both, one rule in the
Engine settles every fact the same way, and comparators classify only what both
sides know, recovering a fact from the declaration itself where they can.

## Settled decisions this touches

- [0043](../../../.decisions/0043-public-api-fidelity.md), _a public API change
  is never silently invisible_. It made `contract.printed` the one fact whose
  one-sided presence is no change, "only `printed`", and set the readers-first
  rollout. This proposal generalizes that exception into a declaration any fact
  can make, and keeps readers first. Its record, 0071, supersedes the "Only
  `printed`" implication of 0043 and nothing else.
- [0012](../../../.decisions/0012-additive-schemas.md), _additive schemas_.
  Everything here is additive within `v0`: optional envelope and item fields,
  and annotations on existing properties. An edition only grows, and a fact is
  never removed from one.
- [0093](../../../.decisions/0093-schema-field-replaced-in-three-steps.md), _a
  schema field is replaced in three steps_. A fact's meaning, `since` and
  default never change within a major; a fact that must change is replaced this
  way, as `database/v0`'s `namespace` will be.
- [0003](../../../.decisions/0003-ci-job-projects-own-commit.md), _a CI job
  projects only its own commit_. It is why the base and head come from different
  releases: the base's artifact was made by whatever release its own CI ran, and
  the consumer never re-extracts it. This proposal makes those artifacts
  comparable as they are, rather than asking anyone to re-extract.
- [0004](../../../.decisions/0004-one-engine.md), _one Engine_. The rule lives
  in the Rust Engine (change detection and integrity) and in the comparator
  runtime that feeds the rules, never in JavaScript. Reading an ecosystem's
  signature syntax to recover a fact stays in that ecosystem's rules.
- [0009](../../../.decisions/0009-public-sdks-for-first-party.md) and
  [0021](../../../.decisions/0021-built-ins-from-public-parts.md). The SDKs
  write the edition for every extractor, first-party or not, from a public
  constant generated from the schema.
- [0018](../../../.decisions/0018-integrations-as-extractors.md),
  [0048](../../../.decisions/0048-deprecation-optional-before-1-0.md) and
  [0045](../../../.decisions/0045-extractions-combine-within-one-extractor.md).
  Extractors are versioned separately, in five ecosystems, and some aren't ours.
  So what an extraction knows has to be stated in the extraction, not looked up
  from a table of our releases.
- [0019](../../../.decisions/0019-extractors-are-stage-pipelines.md),
  _extractors are stage pipelines_. A team can drop a stage, so one release can
  leave out a fact another run of the same release records. The extraction has
  to be able to say so.
- [0017](../../../.decisions/0017-correctness-over-zero-setup.md) and
  [0011](../../../.decisions/0011-debt-only-steps-down.md). An honest `unknown`
  beats a confident wrong answer, and the upgrade test's known failures only
  shrink.

The [subject presence](subject-presence.md) proposal made the same move at the
envelope level: `presence` omitted means "not reported, which is unknown", never
"absent". This proposal does it for facts.

## The problem, in four .NET facts

Each of these adds a `.NET` fact under `contract.native`, which `api/v0` doesn't
type. Each extractor documents its native facts in prose, and
`api-compatibility` reads them with `nativeFact(d, key)`, which returns null for
both "absent" and "unknown".

- [#1821](https://github.com/githubnext/projections/pull/1821) (merged) adds
  `native.placed`, where each generic parameter a member names sits. With an
  older base, every generic member would read as changed, so it adds the path,
  with its `supertypes` and `constraints`, to the Engine's one-sided allowlist,
  `ONE_SIDED`, beside `printed`, and `api-compatibility` drops `native.placed`
  from the facts it lists as changed.
- [#1830](https://github.com/githubnext/projections/pull/1830) (merged) adds
  `native.refLike`, written only when true. When one side lacks it, the rules
  read the struct header in the signature instead (`oneSidedNative` with
  `dotnetStructKind`), and the fact counts only when the header differs.
- [#1929](https://github.com/githubnext/projections/pull/1929) (merged) adds
  `native.scoped`, the names of a member's `scoped` parameters, left out when
  there are none. Without it, the rules read `scoped` from the signature
  (`dotnetSignatureScoped`), so an older extraction beside a newer one with the
  same `scoped` parameters is `compatible`.
- [#1828](https://github.com/githubnext/projections/pull/1828) (open) adds
  `native.fieldRefKind`, written only for byref fields. When it's missing, the
  rules read the leading modifiers in the field's signature.

Each pull request reasoned about mixed-version comparisons on its own, and they
reached three mechanisms: an Engine allowlist, a rule that ignores a one-sided
fact, and a per-fact reading of the signature text. All are correct within their
own fact. But the signature fallbacks work only because Roslyn happens to write
those modifiers in the signature; a fact the signature doesn't spell out has no
fallback. And nobody can tell from the schema which answer a fact gets.

## Where one-sided handling lives today

**Engine.** `packages/engine/src/volatility/assess.rs` has `ONE_SIDED`:
`contract.printed`, .NET's `contract.native.placed` with its `supertypes` and
`constraints`, and TypeScript's `contract.native.privateMembers` and
`staticPrivateMembers`. `NESTED` applies the same paths inside a .NET record's
`contract.native.generated` members. `one_sided` adds a listed path to the skip
set when exactly one side has it. `assess` (change detection) and `same_content`
(the integrity check that stops a comparator from hiding an unchanged item,
`packages/engine/src/comparison/integrity.rs`) both apply it. Every other path
compares strictly: absent and present differ. The Engine's typed `api/v0` record
(`packages/engine/src/data_rules/api.rs`) knows each contract fact's type but no
defaults, and rejects an unknown contract field. So today's readers must learn a
fact before any writer writes it.

**Comparators.**

- `api-compatibility.comparator.yaml`, `facts(d)`: "Absent booleans are false".
  This is a default convention in the rules, matching the schema's prose.
- `printedChanged`: "both sides have it and it differs"; `modified` also removes
  `printed` and `native.placed` from `changedFacts`. This is the comparator half
  of `ONE_SIDED`.
- `oneSidedNative(before, after, key)`: whether only one side has a native fact.
  `modified` drops a one-sided `native.privateMembers` and
  `native.staticPrivateMembers`, and a one-sided `native.refLike` when the
  struct header (`dotnetStructKind`) is the same on both sides.
- Signature fallbacks: `dotnetSignatureScoped` reads `scoped` from the signature
  when `native.scoped` is absent, and `unrecordedTypeParameters` decides that an
  extraction predates `typeParameters` when its signature's header writes `<…>`.
  Each is a reading of an old extraction's text, specific to one fact.
- `nativeFact(d, key)` and `nativeText`: null for absent. Each native rule
  decides what null means.
- The default comparator (`packages/comparators/default`), and the
  `agentic-workflows` and `runtime-policy` rule files, have no one-sided
  handling: any added or removed field is a change.

**Schemas.** `api/v0.json`'s `contract` says "Booleans that are absent are
false". Its `printed` description carries the one-sided rule in prose. `native`
is open: "Each public API extractor documents its own." The extraction envelope
(`extraction/v0.json`) has `protocolVersion: 0` and the domain `schema`
(`api/v0`); no field says which facts the extractor knows. The saved document's
`provenance.extractor` has `version` and `release`, but raw extractor output
doesn't, and neither maps to facts.

**Docs.** `docs/design/public-api-fidelity.md` ("Text on one side only") states
the `printed` rule and that "other facts, such as `readonly`, which is left out
when false, must still count when they appear or disappear".

**Other domain schemas.** `database/v0`'s `namespace` is "null or absent when
the item is in the default one, or it's unknown": two meanings in one absence.
That one is ambiguous within a single version; editions would let it split the
meanings later. `architecture/v0`, `graph/v0`, `metrics/v0`, `treemap/v0` and
`dag/v0` keep most data open, and their typed vocabularies
(`packages/schemas/schemas/vocabularies/*`) have grown fields over time without
a one-sided rule. A field the default comparator reads shows as a modification
the first time a base from before it is compared. `api/v0` is where it hurts
today, because `api-compatibility` turns facts into verdicts (`breaking`,
`unknown`) that reviewers act on. The design is the same for every schema, and
`api/v0` adopts it first.

**Evidence from the upgrade test.** The upgrade test
([#1848](https://github.com/githubnext/projections/pull/1848),
`tools/scripts/upgrade.mjs`) extracts every built-in's fixtures with the release
`tools/scripts/upgrade/release.json` pins and with this checkout, then compares
them with this checkout. When it landed, pinned to v0.12.0, it ran 84 checks
with one known failure, an ID scheme change (`workspace-dependencies`), not a
fact. It is where a new fact without a one-sided answer shows up: as an identity
failure such as `data.contract.native.refLike: absent → false`.

## Proposal

### 1. Facts, and what absence means

A **fact** is a property of an item's `data` whose schema declares `since`, the
edition that added it (section 2). Absence means one of two things, and the
schema says which:

- **With a `default`**: absent means that value, and extractors leave it out.
  `readonly: false`, `refLike: false`, `scoped: []` and `fieldRefKind: "value"`
  are this kind.
- **Without a `default`**: absent means "not recorded for this item", never a
  value. `printed` (emit can fail for one declaration) and `placed` (derived
  from names the extraction already holds) are this kind.

Whether a fact has a default is whether `default` is present; nothing else marks
it. `since` is a plain keyword of our own: JSON Schema ignores keywords it
doesn't know, so it needs no `x-` prefix, and a consumer's validator reads the
schema as before. The repository's own strict schema test, which rejects unknown
keywords, registers it. For a hypothetical fact added at edition 7:

```json
"partial": {
  "type": "boolean",
  "default": false,
  "since": 7,
  "description": "…"
}
```

**Nonexistence is a value.** Where absence means "there is none", the fact's
`default` is the value that says so: `false`, `[]` or `{}`. So there's no third
kind. `access` is one fact with `default: {}`, and inside its value an absent
accessor still means it doesn't exist, so `{read, write}` → `{read}` is a
removed setter, a change, as today. `write` declares no `since`: it's part of
`access`'s value, not a fact of its own.

**Boundaries.** A fact's value compares whole, with three exceptions:

- A property inside a fact's value that declares its own `since` is a nested
  fact: the parent compares without it, and it compares by the same rule.
  `placed.supertypes` and `placed.constraints`, added after `placed`, are nested
  facts without a default.
- A list of declarations, such as a .NET record's compiler-generated members
  (`contract.native.generated`), is matched member by member by `id` and
  position, as the Engine's `NESTED` list does today, and each member's facts
  compare by this rule. The Engine's typed record for the schema or vocabulary
  names these lists, instead of a hand-kept list in `assess.rs`. Any other list
  is a value, compared with its order and multiplicity: parameters by position,
  `privateMembers` as written.
- A container left empty once absent defaults and unknown facts are set aside
  compares as absent, so `{}` → `{native: {scoped: []}}` is no change.

A fact's path is a list of segments under `data`, where a member of a list of
declarations is `{"id": …}`, so a reported path names the member, not just
`contract.native.generated`.

**Fixed meaning.** A fact's meaning, `since` and `default` never change within a
major. A fact whose meaning has to change is replaced in three steps
([0093](../../../.decisions/0093-schema-field-replaced-in-three-steps.md)):
during the overlap, readers read the old form as the new one before comparing,
and an item that writes both with values that disagree is invalid.

Native facts get typed homes: one vocabulary per ecosystem over `api/v0`
(`api-dotnet/v0`, `api-typescript/v0`, …), using the existing `vocabularies`
mechanism, which already types an extraction's `data` per kind and is checked by
the Engine. The extractors' READMEs and the compatibility models document the
native facts today, typed nowhere; each moves into its ecosystem's vocabulary
with its type, `since` and default.

### 2. What an extraction knows

An **edition** is a number per schema and per vocabulary. Edition 1 holds the
facts that every release that wrote the schema has recorded, with their current
meaning. Each later release that added facts gets the next edition. A survey of
release history assigns these once, when the readers land; after that, each fact
addition takes the next edition. An edition only grows.

An extraction declares the edition its extractor writes for each schema and
vocabulary it follows, and the facts it didn't record, for the whole run (a
dropped stage,
[0019](../../../.decisions/0019-extractors-are-stage-pipelines.md)) or for one
item, an entity or a relationship (one declaration whose emit failed, one table
whose namespace couldn't be resolved, one dependency whose `optional` couldn't
be read):

```json
{
  "protocolVersion": 0,
  "schema": "api/v0",
  "vocabularies": ["api-dotnet/v0"],
  "editions": {"api/v0": 4, "api-dotnet/v0": 3},
  "unrecorded": [["contract", "printed"]],
  "entities": [
    {"id": "…", "unrecorded": [["contract", "native", "placed"]], "data": {…}}
  ],
  "relationships": []
}
```

A fact is **known** for an item when its edition is within that side's editions
and neither the run nor the item lists it. A stamped extraction is invalid when
it writes a value for a fact the run or the item lists, writes a value for a
fact beyond its editions, or leaves out an edition for a schema or vocabulary it
follows.

**Writers.** Knowing an edition doesn't mean recording every fact in it. The
SDKs write `editions` from a constant generated from the schema (tools/sdkgen),
and `unrecorded` from the stages that ran: each stage registers the facts it
writes, and every fact of those editions that no stage registered is listed. So
a third-party extractor that has no stage for a fact lists it without trying
([0009](../../../.decisions/0009-public-sdks-for-first-party.md),
[0021](../../../.decisions/0021-built-ins-from-public-parts.md)). A writer
outside the SDKs that writes `editions` claims every fact in them except the
ones it lists.

**Extractions without editions** read as edition 1, never placed by their
provenance release (alternative E). Edition 1 holds only facts every earlier
release recorded, so that claim holds for every old writer. A later fact is
known in such an extraction only for an item that writes a value for it; where
the item doesn't, it's unknown. If the survey finds a fact whose written values
meant something else in an earlier release, the readers don't count an unstamped
value of it as known. That list is part of the survey and never grows, because
every later extraction states its editions.

One case stays open for old artifacts: an unstamped writer that dropped the
stage for an edition 1 fact, in a customized pipeline, can't say so, and its
omission reads as the default. Treating every edition 1 omission in an unstamped
extraction as unknown instead would turn every comparison against an old base
into `unknown`. The case ends as soon as that writer stamps its editions, and
the SDKs stamp them for it.

**Which vocabulary.** The ecosystem vocabulary is resolved once per comparison,
for both sides and for both change detection and compatibility. The comparison's
`ecosystem` option comes first, as it does in `api-compatibility` today.
Otherwise each side names its ecosystem by the ecosystem vocabulary it lists in
`vocabularies`, or, for a side that lists none, such as an old extraction, by
its `metadata.ecosystem`. When the sides name the same one, it resolves; when
they name different ones, none does, and when one names none, the other's
resolves. The Engine resolves it, records it in the comparison and reads it back
from there, so integrity and a saved comparison's replay use the same
vocabulary. Both sides' native facts then follow it, so an untyped base's
`refLike: false` and a typed head that leaves it out are equal. A side that
doesn't declare the resolved vocabulary, stamped or not, reads for it as an
extraction without editions does: edition 1, and a later fact known only where
the item writes it.

Native keys outside any resolved vocabulary, because none resolves or because a
third-party extractor writes keys the vocabulary doesn't declare, stay open
data, and nothing written is dropped. Nothing says what their absence means, so
a key on both sides compares strictly, and a key on one side only is treated
like a non-default fact known to that side: the item is `modified` with the key
listed in `unrecorded`, never an ordinary `old → new` change and never skipped.
That is a change from today, where `ONE_SIDED` skips a one-sided `native.placed`
whatever the ecosystem and every other open key compares strictly; a written
control covers it (section 5).

**Conditional facts.** A vocabulary can require a fact where another one holds.
`api-typescript/v0` requires `privateMembers` on a class whose `nominalBrand` is
true, and `staticPrivateMembers` where `staticNominalBrand` is true, when the
extraction's edition includes the list and neither the run nor the entity lists
it in `unrecorded`. So a stamped branded class's missing list is never read as
its default `[]`, and an unbranded class's is.

### 3. One rule, in the Engine

The rule runs after correspondence: exact IDs, configured claims, then
`previousIds`. It applies to one-to-one pairs. Splits and merges keep today's
handling, and a rename is classified as it is today, with the pair's facts
compared by this rule.

For each fact of each pair:

| Known to   | Values                                   | Result                                                                   |
| ---------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| Both sides | compared with absent read as its default | a change exactly when they differ                                        |
| One side   | its default there, or absent             | no change reported from this fact                                        |
| One side   | a non-default value there                | `modified`, with the fact listed in `unrecorded` with its side and value |
| Neither    | —                                        | ignored                                                                  |

A fact without a default is compared only when both sides have a value.

"No change reported" isn't proof of equality. If the side that doesn't know a
fact held a non-default value and the other side holds the default (a
`ref struct` that became a plain struct, against a base from before `refLike`),
this fact reports nothing. The change still shows where another fact or the
signature records it, and the rules' recovery (section 4) classifies it. That is
the limit beside [0043](../../../.decisions/0043-public-api-fidelity.md): an
older extraction can't report what it never recorded, and nothing here claims it
did.

Facts are compared after the volatile and presentation paths the Engine already
sets aside, such as `data.written`, which stay outside this rule.

The Engine reports `unrecorded` on the change, beside `varied`, as
`[{path, side, value}]`, for the facts above and for open native keys on one
side only (section 2), and marks the change `unrecordedOnly` when those facts
are the pair's only difference: no other content differs and the pair isn't a
rename. The integrity check recomputes both exactly, as it recomputes `varied`
and the status, and rejects a comparison where either differs.

An extraction whose edition is newer than the reader's is refused with a clear
message ("api/v0 edition 6; this CLI knows edition 4: update Projections"). This
replaces today's "unknown contract field". Readers still come first.

### 4. Comparators: known values only

The comparator runtime gives rules each side's facts separately, each as a known
value or as unknown: an unknown fact on one side doesn't hide the other side's
known value. Every read of a fact that can affect a finding goes through these
accessors, on the declaration being classified or on another one, and `holds`
and `is` answer true, false or unknown, never turning an unknown into `false`.
`unrecorded(change)` is only the Engine's report, for display; rules don't need
it to find either operand.

**Recovery.** An ecosystem's rules may recover an unknown fact from fields of
the same declaration that state its value. A .NET `signature` states
`ref struct` and each `scoped` parameter. A TypeScript class whose
`nominalBrand` is known false has no private members, so its `privateMembers` is
`[]`, and the same holds for `staticNominalBrand` and `staticPrivateMembers`,
each side separately; a branded class's missing list recovers nothing. A
recovered value takes part in the rules as a known one. Recovery needs the value
itself: a reading that only shows the fact exists, such as a generic header
without its parameters, recovers nothing. Recovery reads the declaration's facts
and its `signature`, never the presentation in `data.written`. It belongs to the
ecosystem's rules, which know its syntax, not to the Engine
([0004](../../../.decisions/0004-one-engine.md)). It applies however the fact
came to be unknown, an older writer or an unrecorded stage. A signature the
rules can't read recovers nothing, and the fact stays unknown. Each ecosystem's
rules declare the facts they recover and the forms of declaration each recovery
reads.

**Findings.** Each of these names the fact path it's about.

- Recovered, and equal to the other side: a `compatible` finding, rule
  `recovered`, such as "The base's extractor didn't record `native.refLike`; its
  signature shows it was already a `ref struct`".
- Recovered, and different: the ordinary rules classify the transition, so
  `struct` → `ref struct` is still a binary and source break, and the reverse a
  source break.
- Still unknown: every finding whose condition reads it becomes an `unknown`
  finding, rule `unrecorded`, naming the declaration and fact, unless the rule
  decides without it. That covers the declaration itself (a method that stops
  being abstract while its `virtual` is unknown isn't a CP0012 break) and other
  declarations (an added abstract member whose type's `sealed` is unknown isn't
  a CP0005 break). A fact listed in the change's `unrecorded` that no rule reads
  adds one `unknown` finding of its own. The message reads like "The base's
  extractor (api-dotnet edition 2) didn't record `native.refLike`, which the
  head records as `true`; re-extract the base to classify it". Findings that
  don't read the fact are unaffected, and the existing order of levels
  (`compatible`, `additive`, `unknown`, `breaking`) decides the declaration: a
  proven break stays `breaking`, and otherwise the uncertainty outranks a
  compatible or additive change, such as a visibility expansion.

A fact without a default has rules only for when both sides have a value, as
`printedChanged` does today; a `printed` on one side adds no finding.

The default comparator and the `api` renderer show an unrecorded fact as not
recorded in the base (or the head), with the other side's value, never as an
ordinary `old → new` modification. It's an honest unknown: the item may not have
changed at all. A modified item still shows each fact that did change with its
old and new value.

### 5. The upgrade test

The upgrade test ([#1848](https://github.com/githubnext/projections/pull/1848),
`tools/scripts/upgrade.mjs`) compares the pinned release's extractions of every
built-in fixture with this checkout's. It becomes edition-aware without adding
to its known failures, which only shrink
([0011](../../../.decisions/0011-debt-only-steps-down.md)).

**Identity.** A change passes only when the Engine marks it `unrecordedOnly` and
each of its `unrecorded` facts has a finding for that path that is either
`compatible` (rule `recovered`) or `unknown` (rule `unrecorded`), with no other
finding. Any other difference fails, a `compatible` one included. An undeclared
fact fails as before, as `absent → …`. An `unknown` for a fact on a declaration
of a form its recovery reads is a recovery that gave up, and fails too. So a
regression in reading `readonly ref struct` fails identity instead of passing as
`unknown`, while a branded TypeScript class, whose missing list no recovery
reads, passes as `unknown`.

**Pair.** The pair check compares each declaration's level and every finding's
level and rule (`tools/scripts/upgrade/verdicts.mjs`). Its reduced reference,
new → new, uses the new extraction of the before side reduced, item by item
through the same correspondence, to what the released extraction knows: each
fact the released side doesn't know removed (by the knowledge rule, not by
whether the released item happens to write it, so an omitted default stays), its
`editions` lowered to the released ones, or left out for an unstamped release,
and the released `unrecorded` copied. Each fact the released item does know
keeps its value: where an unstamped release wrote a later fact, even as its
default, and the new item omits it, the reduced item writes the default
explicitly, so the fact stays known there as it is in the mixed comparison. That
compares like with like, but it would repeat a recovery bug, since it recovers
the same way. So the check also compares the mixed verdicts with the full new →
new reference, for every declaration whose unknown facts were all recovered,
after setting aside what recovery alone adds: each `recovered` finding is
dropped, and a declaration left with none, an `unrecordedOnly` change whose
facts were all recovered as equal, counts as no change. A recovery that reads
the wrong value then disagrees with the full reference. A recovery that gives up
fails the pair check as it fails identity: an `unknown` (rule `unrecorded`) in
the mixed comparison for a fact on a declaration of a form its recovery reads,
on either side, fails, so a `readonly ref struct S` that only the before fixture
holds is checked too. And the test runs controls whose expected verdicts are
written down.

**Acceptance controls.** Each is a released base without editions against this
checkout's head:

| Base                                                                    | Head                                            | Expected                                                                             |
| ----------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| `public ref struct S`, no `refLike`                                     | `public ref struct S`, `refLike: true`          | `modified`, `refLike` unrecorded; `compatible` (`recovered`); identity passes        |
| `public struct S`                                                       | `public ref struct S`, `refLike: true`          | `breaking`, binary and source                                                        |
| `public ref struct S`, no `refLike`                                     | `public struct S`                               | `breaking`, source                                                                   |
| a signature the rules can't read                                        | `public ref struct S`, `refLike: true`          | `unknown` (`unrecorded`), not a proven break                                         |
| `public struct S`                                                       | `public struct S`, `refLike: false`             | no change                                                                            |
| `M(scoped ref int x)`, no `scoped`                                      | `M(scoped ref int x)`, `scoped: ["x"]`          | `compatible` (`recovered`); identity passes                                          |
| `M(scoped ref int x)`, no `scoped`                                      | `M(ref int x)`                                  | `breaking`, source                                                                   |
| `protected ref struct S` (nested), no `refLike`                         | `public ref struct S` (nested), `refLike: true` | identity fails: the visibility change, though `compatible`, isn't an unrecorded fact |
| TypeScript `class C` with a nominal brand, `privateMembers: ["secret"]` | `class C` without the brand                     | `breaking` (`private-member-removed`), as today                                      |
| TypeScript `class C` with a nominal brand, no `privateMembers`          | the same class, `privateMembers: ["secret"]`    | `unknown` (`unrecorded`); identity passes                                            |
| no ecosystem resolves; no `native.placed`                               | the same declaration with `native.placed`       | `modified`, `placed` unrecorded, `unknown`; never a break                            |

The third row shows the limit in section 3 at work: `refLike` reports nothing
there, since the head holds its default, but the signature changed, and recovery
reads `true` from the base's signature, so the rules classify `true → false`.

**Conformance.** Fixtures only catch the facts they exercise. For the schemas
and vocabularies that have adopted editions, a schema check also fails when a
built-in's fixture output writes a property under `data` that is neither a
declared fact, part of one's value, nor a path the Engine already treats as
presentation or volatile. An SDK conformance case checks `editions` and
`unrecorded` against the stages that ran.

## Alternatives

**A. The status quo: an allowlist plus per-rule handling.** It works when each
author remembers, and four .NET facts got three different mechanisms. It also
hides changes: a path in `ONE_SIDED` is skipped whenever one side lacks it, so
if the head's value is one the base's extractor couldn't have seen, the change
is silently nothing. 0043 forbids exactly that. And the allowlist lives in the
Engine, so third-party extractors can't add their facts to it.

**B. Defaults alone, with no editions.** The schema declares defaults, and an
absent fact always means its default. This fixes `refLike: false` against
missing and an unchanged struct field. But it gives **false breaks** when an old
extractor couldn't see a non-default value. Take an unchanged `ref int F` with a
base extracted before `fieldRefKind`: the base reads as the default `value`, the
head records `ref`, and the comparator reports `value → ref`, CP0002, on an API
nobody changed. A false `breaking` is worse than an honest `unknown`: reviewers
learn to ignore the label (0017). Defaults are half of the answer; editions are
the other half.

**C. The producer's version, plus a minimum extractor version per fact.** The
saved document's `provenance.extractor.version` (or `release`) is compared with
a version on each fact. It needs no new envelope field. But raw extractor output
has no provenance, and saved documents from command extractors have no release.
Extractors are versioned per ecosystem (0018, 0048), and some are third-party,
so each fact would need a version per extractor ID, kept in the schema or the
Engine for extractors we don't own. And it can't express a dropped stage.

**D. The full set of recorded facts in each extraction.** For example a list of
every fact path. It is exact and handles dropped stages. But it costs a list of
paths in every extraction (dozens for `api/v0` with a vocabulary), and the list
can drift from what the extractor writes. Editions plus `unrecorded` say the
same thing compactly, because facts are only ever appended (0012).

**E. Placing an extraction without editions by its provenance release.** For
bundled built-ins, `provenance.extractor.release` could map an old artifact to
the edition its release wrote. But raw extractor output and command extractors
carry no release, so it would be a second path that covers only our extractors.
Edition 1, defined as what every release recorded, needs no placement.

**F. Edition 1 as the facts of the last release before the readers.** It assumes
every older writer recorded every one of those facts. One that didn't would have
its omission read as the default: an old `class C` without `sealed` reads as
unsealed, and a head that records `sealed: true` for the same class reports a
break nobody made.

**G. A marker for "absent means it doesn't exist".** A third kind beside the
two. A value says the same thing: `false`, `[]` or `{}` as the default, with
absence inside a fact's value keeping its plain meaning. So `default` stays the
one marker.

**H. Recovery in the Engine, so recovered equality is no change.** The item
would show as unchanged. But the Engine would have to read every ecosystem's
signature syntax, which its rules already own, and change detection, integrity
and compatibility would all need the same recovery. The CLI already shows these
items as `modified` today, with the fallback's finding (`compatible`, rule
`annotations` or `scoped`); the proposal names that finding `recovered`.

**I. An identity exception for any compatible change.** It would pass the
unchanged `ref struct`, and also every real change the rules call compatible,
which defeats the test.

**Chosen:** editions plus `unrecorded` (this proposal), each fact's `since` and,
where it has one, its `default` declared on its schema property, and recovery in
each ecosystem's rules.

## Contract and schema shape

- `extraction/v0.json`: optional `editions` (an object from schema or vocabulary
  ID to a positive integer) and `unrecorded` (unique fact paths, each a list of
  segments under `data`) on the envelope, and an optional `unrecorded` on each
  entity and each relationship. All are part of the digest. Since the envelope,
  entities and relationships have `additionalProperties: false`, readers must
  ship first.
- Domain schemas and vocabularies: `since` (a positive integer) on each fact's
  property and, when it has one, the standard `default`. A schema's current
  edition is the highest `since` among its facts, which the generator computes
  for the SDKs' constant; no top-level keyword repeats it. The Engine's typed
  record names the lists of declarations (section 1).
- The comparison schema: the vocabulary the Engine resolved for the comparison,
  and on a change, optional `unrecorded`, as `[{path, side, value}]`, present
  exactly when a fact known to one side has a non-default value there or an open
  native key is on one side only, and `unrecordedOnly` when those are the pair's
  only difference.
- The comparator rule language: each side's facts as known values or unknown,
  three-valued `holds` and `is`, `unrecorded(change)`, the `recovered` and
  `unrecorded` findings, each naming its fact path, and each ecosystem's list of
  the facts it recovers and the forms each recovery reads.

## Rollout

1. **Readers.** The Engine and the comparator runtime accept `editions` and
   `unrecorded`, read each fact's `since` and `default`, normalize, mask unknown
   facts and report `unrecorded`. The survey assigns `since` to every current
   fact of `api/v0` and the new ecosystem vocabularies. The readings that
   recover a value become recoveries: `dotnetStructKind` for `refLike`,
   `dotnetSignatureScoped` for `scoped`, and TypeScript's "no brand, no private
   members". `unrecordedTypeParameters` only detects that `typeParameters` is
   missing, which the knowledge rule now says on its own, so it goes away.
   Nothing writes `editions` yet.
2. **Old extractions.** They read as edition 1 (section 2). Recoveries stay for
   the rest of the major: removing one would change how a saved document reads,
   and a moving upgrade pin can't show that no such document is still in use.
   The next major's upgrade step
   ([0093](../../../.decisions/0093-schema-field-replaced-in-three-steps.md)) is
   where they can go.
3. **Writers.** The SDKs (TypeScript, Python, .NET, Java, Go, Rust) write
   `editions` and `unrecorded`, with an SDK conformance case. Built-ins follow
   in the next release.
4. **New facts.** A fact lands as a schema or vocabulary addition with the next
   edition as its `since` and, if it has one, its `default`, and its extractor's
   stage registers it. No Engine or rule edits for absence.
5. **`database/v0` next.** Its `namespace` is "null or absent when the item is
   in the default one, or it's unknown". An edition alone can't split that, so
   `database/v0` replaces it in three steps (0093) with a fact whose `default`
   is the default namespace and whose unknown value an extractor lists in the
   item's `unrecorded`. The old `namespace` reads as the new fact where it names
   a namespace, and as unknown for that item where it's null or absent.

## Effects on the .NET facts

Each becomes a declaration in `api-dotnet/v0`, and none needs the Engine:

- **#1821** (merged): `placed`, no default, with `supertypes` and `constraints`
  as nested facts. Its `ONE_SIDED` entries and the comparator's `native.placed`
  exclusion go away.
- **#1830** (merged): `refLike`, `default: false`, at the edition the survey
  gives the release that added it. Against an older base, its signature recovery
  settles it, as the acceptance controls show. Its `oneSidedNative` exclusion
  goes away.
- **#1929** (merged): `scoped`, `default: []`. The same: its signature reading
  becomes its recovery.
- **#1828** (open): `fieldRefKind`, `default: "value"`. If it lands before the
  readers, the survey gives it an edition and its signature reading becomes its
  recovery. If it lands after, it takes the next edition; `int F` → `ref int F`
  against a base before it is recovered from the field's signature, or is
  `unknown` for that field where the signature doesn't say.

These pull requests land, or have landed, as they are. Moving their special
cases onto editions is part of this work, in rollout step 1, not theirs.

## Migration of today's special cases

| Today                                                                     | After                                                                                       |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `ONE_SIDED`: `printed`, `placed`                                          | facts without a `default` in the schema; `ONE_SIDED` removed                                |
| `ONE_SIDED`: `privateMembers`, `staticPrivateMembers`                     | `default: []`, recovered as `[]` without a brand; a branded class's missing list is unknown |
| `NESTED` (`generated`)                                                    | the typed record names the list of declarations                                             |
| `facts(d)` and `is`: absent booleans are false                            | schema `default: false`; each side's facts known or unknown; `is` three-valued              |
| `printedChanged`: both non-null; `changedFacts` drops `printed`, `placed` | rules for facts without a `default` run only when both sides have a value                   |
| `oneSidedNative` exclusions (`refLike`, `privateMembers`, …)              | removed; unknown, then recovered or `unknown`                                               |
| `nativeFact` null for absent                                              | a known fact has its default; an unknown one is unknown                                     |
| signature fallbacks for `refLike` and `scoped`                            | declared recoveries, kept for the major                                                     |
| `unrecordedTypeParameters`                                                | removed: the knowledge rule says `typeParameters` is unknown                                |
| `public-api-fidelity.md`'s "only `printed`" rule                          | replaced by a link to the schema's declarations                                             |
| READMEs listing native facts                                              | each ecosystem's vocabulary; READMEs link to its reference page                             |

One comparison changes from silence to an honest `unknown`: a TypeScript class
with a nominal brand, from an extraction that predates its private member names,
against one that lists them. Today `ONE_SIDED` skips it.

## Settled

1. **Editions plus `unrecorded`**, not the explicit fact list (alternative D).
   `unrecorded` can be per run or per item.
2. **The envelope names** are `editions` and `unrecorded`. "Revision" means a
   commit here, "version" a schema's major, and "vocabulary" is taken.
3. **The annotation** is a plain `since` keyword on each fact's property, beside
   the standard `default` where the fact has one. There's no `x-projections`
   keyword, no `x-` prefix, no kind marker and no `$defs` table of facts.
   Nonexistence is a default value (alternative G).
4. **An extraction without editions reads as edition 1.** Nothing places it by
   `provenance.extractor.release` (alternative E). Edition 1 holds the facts
   every release recorded, so the reading claims no fact an old writer didn't
   record (alternative F), except where a customized pipeline dropped an edition
   1 fact's stage, which it can't say until it stamps (section 2).
5. **Display.** The default comparator and the `api` renderer show an unrecorded
   fact as not recorded in the base, an honest unknown, distinct from an
   ordinary modification.
6. **Next schema.** `database/v0`, for its `namespace` fact, adopts editions
   after `api/v0`, replacing `namespace` as rollout step 5 says.
