# Public API fidelity

Status: **accepted** ([0043](../../.decisions/0043-public-api-fidelity.md)), in
the order below: move 2, then move 1 for TypeScript, then move 3. Triggered by
six reports filed on one day, each a real breaking change that our API diff
showed as no change:
[#1448](https://github.com/githubnext/projections/issues/1448),
[#1451](https://github.com/githubnext/projections/issues/1451),
[#1452](https://github.com/githubnext/projections/issues/1452),
[#1453](https://github.com/githubnext/projections/issues/1453),
[#1454](https://github.com/githubnext/projections/issues/1454) and
[#1455](https://github.com/githubnext/projections/issues/1455). Fixes for those
six are under way separately. This note is about the class of bug, not the six
instances.

## The problem

<!-- prettier-ignore -->
| Issue | Extractor | What changed | What the extraction showed |
|---|---|---|---|
| [#1448](https://github.com/githubnext/projections/issues/1448) | `dotnet-public-api` | Overloads differing only in a function pointer's calling convention, nested in an array or pointer | Two members under one ID |
| [#1451](https://github.com/githubnext/projections/issues/1451) | `typescript-public-api` | `export { Widget }` became `export type { Widget }` | Identical entities, constructor included |
| [#1452](https://github.com/githubnext/projections/issues/1452) | `typescript-public-api` | The value side of a merged declaration lost its members | Identical entities |
| [#1453](https://github.com/githubnext/projections/issues/1453) | `typescript-public-api` | A method's `T` shadowing the class's `T` changed which one is returned | Identical signatures |
| [#1454](https://github.com/githubnext/projections/issues/1454) | `python-public-api` | A subclass setter for an inherited property | A method, not a writable property |
| [#1455](https://github.com/githubnext/projections/issues/1455) | `python-public-api` | A conditional `__all__` | The last branch, silently |

Each `*-public-api` extractor builds a hand-picked model of its language's
public surface (kinds, signatures, the `contract` facts in
[API compatibility](../models/api-compatibility.md#declaration-contract)) and
the comparison diffs that model. Whatever the model doesn't represent comes out
as "no change", with nothing to say so. Each fix adds one more thing to the
model, and the languages are large enough that the tail never ends: the
measurements below found two more within an hour, one of them a plain `readonly`
on an array type.

This note proposes three structural moves, each with options, costs and a
recommendation:

1. **Fail visible.** Beside the structured model, record each declaration as the
   language's own tooling prints it. When that text changes and no structured
   fact did, the change shows as "declaration changed", classified `unknown`.
   Coarse, but never invisible.
2. **IDs are unique, or extraction says why not.** Two declarations never share
   an ID silently, and IDs come from the compiler's own canonical forms.
3. **Oracles and differential testing.** Mutate declarations, ask the compiler
   (or the ecosystem's compatibility tool) whether a consumer breaks, and check
   that our comparison says so too.

## Settled decisions this touches

- [0018](../../.decisions/0018-integrations-as-extractors.md), integrations are
  extractors in their ecosystem's language: the declaration text comes from each
  extractor's own toolchain (TypeScript's declaration emit in the Node helper,
  Roslyn in the .NET helper). Nothing here adds a facts layer or a seam to core;
  the text is one more fact in each extraction.
- [0019](../../.decisions/0019-extractors-are-stage-pipelines.md) and
  [0021](../../.decisions/0021-built-ins-from-public-parts.md), stage pipelines
  and built-ins from public parts: move 1 is one named, public stage per
  library, appended to the default pipeline, so a team can `replace` it with its
  own normalization or drop it with `without`. Its options (which normalizations
  apply) are captured by its factory, not read from the context. The TypeScript
  prototype is written exactly as a team's extension would be, using only the
  public library.
- [0009](../../.decisions/0009-public-sdks-for-first-party.md), first-party code
  uses the public SDKs: the prototype needed nothing private.
- [0012](../../.decisions/0012-additive-schemas.md), additive schemas: the text
  is a new optional contract fact.
- [0017](../../.decisions/0017-correctness-over-zero-setup.md), correctness
  first: an `unknown` "declaration changed" is preferred to a confident silence.
- [0014](../../.decisions/0014-failing-check-is-evidence.md) and
  [0015](../../.decisions/0015-synthetic-fixtures.md): a disagreement with an
  oracle is a finding, never a test to loosen, and the mutation corpora stay
  synthetic.
- The adopted [API compatibility](../models/api-compatibility.md) design:
  compiler facts per revision, official rules per comparison, and no
  two-revision component. It rejected hashing declarations into fingerprints
  _for classification_, since a hash can't say whether a change is safe. Move 1
  doesn't classify with the text; it only makes a change visible and leaves its
  level `unknown`. The TypeScript contract already does this for one case:
  `native.members` holds a namespace's members' declaration text "so changing
  one is a contract change no rule explains". Move 3 runs the official tools
  only in our own test suites, as that design's
  [Testing](../models/api-compatibility.md#testing) section already does for one
  fixture per ecosystem.

## Move 1: fail visible

### What each ecosystem records

<!-- prettier-ignore -->
| Ecosystem | The tooling's own print | Notes |
|---|---|---|
| TypeScript | Declaration emit (the `.d.ts` statements) of every declaration merged into the export's symbol, after the re-export hops from the entry point | Prototyped below |
| .NET | Roslyn's `ToDisplayString` with a format that keeps everything (modifiers, ref kinds, `params`, defaults, constraints, nullability, calling conventions), or the reference assembly's member signature | Whether the display format prints a function pointer's calling convention needs checking ([#1448](https://github.com/githubnext/projections/issues/1448)) |
| Python | The stub `stubgen` would write: each `def` and `class` statement unparsed by `ast.unparse` with bodies replaced by `...`, plus each statement that assigns `__all__`, with the `if` or `try` statements around it, conditions and every branch included | The helper already parses with `ast`, so no new dependency. The text keeps what the model misread: [#1454](https://github.com/githubnext/projections/issues/1454)'s `@A.value.setter`, and [#1455](https://github.com/githubnext/projections/issues/1455)'s branches with their guard, so changing `if True` to `if False` changes it too |
| Go | `go/types` `ObjectString` for each exported object and method, qualified relative to the module | `go/printer` of the declaration without bodies is the alternative; both are standard library |
| Rust | No first-party printer: rustdoc JSON is the structured form. The item as rustdoc's HTML would show it, rendered from the JSON | Least gain: the extractor already reads rustdoc's complete model |

### Where the text goes

- **A. A data field beside `signature`.** The comparison marks the entity
  modified, but `api-compatibility`'s fallback then calls an unchanged contract
  "only the presentation of the signature changed", `compatible`. That turns
  today's silent miss into a confident wrong answer.
- **B. A shared contract fact, `contract.printed`.** A change no rule explains
  then reaches the comparator's existing `unclassified` path. Add one rule,
  `printed`, for the case where it is the only fact that changed: `unknown`,
  "Its declaration as the compiler prints it changed, but no fact the rules read
  did". Schema change: one optional string.
- **C. A separate entity per declaration.** Doubles the items and their
  relationships for no gain.

Recommendation: **B**. The `api` renderer shows the old and new text as a diff,
which the standing rule that a modified item shows what changed in it already
requires.

Two cases need rules beyond "the only fact that changed":

- **A text change beside a finding that isn't breaking.** Changing
  `readonly hooks: Hook[]` to `hooks: readonly Hook[]` breaks `hooks.push()`,
  but while the model drops array `readonly`, the rules see only the property
  losing its `readonly` modifier, which is compatible. The comparator can't tell
  which part of the text a finding explains. So when the text changed and no
  finding is `breaking`, `printed` adds an `unknown` finding beside the others,
  and the declaration's level is `unknown`. The cost is that some additive and
  compatible changes become `unknown` too (an optional parameter added changes
  the text as well), so measure how many on the corpora below before the stage
  is on by default. That mixed edit is a required test case.
- **Text on one side only.** An artifact from before the stage, a team that
  dropped the stage, or a declaration whose emit failed has no text. The
  `printed` rule then adds no finding, but the Engine would still mark the
  declaration modified, since its content differs. Options: accept a one-time
  diff with a notice, as an extractor version change already gives
  ([0030](../../.decisions/0030-bundled-extractors.md) for bundled extractors);
  or have the Engine leave `printed` out of change detection when only one side
  has it. Recommendation: the second, so a rollout shows no false modifications.
  Only `printed`: other facts, such as `readonly`, which is left out when false,
  must still count when they appear or disappear. The comparator must ignore a
  one-sided `printed` too, in its `printed` rule and in the generic fallback
  that lists the facts that changed (`changedFacts`), or a declaration modified
  for another reason, such as its signature's formatting, becomes `unknown`
  instead of `compatible`. Tested with old and new artifacts built from the same
  API, modified and not.

The rollout is readers first. Today's Engine rejects a contract field it doesn't
know, so an older CLI or viewer would reject a whole extraction that has
`printed`. One release teaches the Engine and the comparator the fact, and only
a later one has a built-in write it by default, with a test that compares an
artifact from each. The Engine, the comparator and the `api` renderer now read
it; TypeScript's stage, `typescript-public-api/printed`, is outside `defaults()`
until a release after theirs. Before it goes in, the per-entity measurement
below asks for a decision on what the `printed` rule does beside findings that
aren't breaking ([Turning it on](#turning-it-on)).

### The fact's name

`printed`: the declaration as its language's toolchain prints it. The other
candidates each already mean something else here:

- `declaration` is taken: it holds the declaration's kind.
- `signature` is the extractor's own rendering, beside the contract, and is what
  this fact stands apart from.
- `text` is already every type's `{text, union}` field, so `contract.text` would
  read as one more type.
- `canonical` reads as the Engine's canonical form (`canonicalize`, canonical
  bytes), which is about ordering an extraction, not about a declaration.

`printed` says where the value comes from, the toolchain's printer rather than
our model, which is the reason the fact exists. The rule, the stage and the
renderer's label use the same word.

### Granularity

- **Per export** (the prototype): a class's text holds its members. When a
  member changes, the class's text changes too, so the class would be reported
  as well. The harness suppresses that by checking members, which a comparator
  rule, judging one entity at a time, can't do.
- **Per entity**: each member gets its own text, and a container's text is its
  declaration without the members drawn as entities of their own. A member the
  model doesn't draw stays in its container's text, so it can't go missing
  silently, and nothing is reported twice.

Recommendation: **per entity**.

### Normalization

What changes the text without changing the API, and what the prototype does
about it:

- Comments and JSDoc: stripped by the printer.
- Module specifiers in re-export hops (a declaration moving between internal
  files): the prototype replaces every one with `"<module>"`. That hides a
  re-export switching to another package's `Widget`, which can be incompatible
  even when it prints the same (a class with private members compares
  nominally). The stage should keep another package's specifier and a public
  subpath, and elide only hops to the package's own private files. Even those
  matter for a class with private or protected members: pointing one of two
  re-exports at another, identically declared class breaks
  `const w: Widget = new Alias()`. For such a class the stage keeps the module
  that declares it, so a file move shows as changed text, which a person can
  dismiss; a test covers it beside the file-move control.
- Union order, which the checker prints in type-creation order: sorted.
- Member order: sorted by name, keeping overloads of one name in their order,
  which overload resolution depends on. The name is the one the compiler
  resolves (`m` and `'m'` are one member), not its spelling; the prototype sorts
  by spelling, so swapping overloads spelled differently would go unseen. Where
  a name can't be resolved (a computed key), the members stay in their order.
- Formatting: the compiler's printer re-prints every node.

On the real history below, union and member sorting never made a difference: raw
and normalized text changed on exactly the same pairs. A synthetic control
(reformatting, comments, reordered members and union literals, a file move) did
need it: three changed texts raw, none normalized.

### Measurements

The prototype is a stage composed after `typescript-public-api/members`, on the
branch
[`agorischek/public-api-fidelity-prototype`](https://github.com/githubnext/projections/tree/agorischek/public-api-fidelity-prototype/packages/sdk/test/typescript-public-api/fidelity).
A harness extracts two trees with the built-in's default composition plus that
stage, and reports the **residue**: exports whose text changed while no
structured field on them, or on any member below them, did. TypeScript 5.9.3.

The reproductions, taken from the issue bodies:

<!-- prettier-ignore -->
| Case | Structured changes | Text changed | What the text shows |
|---|---|---|---|
| [#1451](https://github.com/githubnext/projections/issues/1451), `export type { Widget }` | 0 | Yes | `export { Widget } from "<module>";` becomes `export type { Widget } from "<module>";` |
| [#1451](https://github.com/githubnext/projections/issues/1451), `export type *` | 0 | Yes | The hop becomes `export type * from "<module>";` |
| [#1452](https://github.com/githubnext/projections/issues/1452), `Companion` | 0 | Yes | `export declare const Companion: { create(host: string): Companion; };` becomes `export declare const Companion: {};` |
| [#1452](https://github.com/githubnext/projections/issues/1452), `run` | 0 | Yes | `export declare namespace run { const version = 1; }` becomes an empty namespace |
| [#1453](https://github.com/githubnext/projections/issues/1453) | 0 | Yes | `outer: T_1` becomes `outer: T` |
| Control (no API change) | 0 | No | — |

All three TypeScript reports would have shown as changed. In
[#1453](https://github.com/githubnext/projections/issues/1453), TypeScript's own
declaration emit is wrong: it prints
`shadow<T>(inner: T): { outer: T_1; inner: T }`, and the emitted `.d.ts` fails
to compile (TS2304, `T_1` isn't declared). The text still changes, so the change
still shows. A printer can have bugs of its own, but it seldom shares the
model's blind spots.

Noise, on the history of two open-source TypeScript libraries,
[hono](https://github.com/honojs/hono) (`tsconfig.build.json`, 552 to 607
exports, no dependencies installed) and [ky](https://github.com/sindresorhus/ky)
(40 exports; its tsconfig extends a preset that isn't installed, so an
equivalent standalone tsconfig stood in). Each run compares consecutive commits
touching the sources, either every one or every fifth or tenth, so a pair spans
more change:

<!-- prettier-ignore -->
| Corpus | Pairs compared | With a structured change | Text changed | Residue |
|---|---|---|---|---|
| hono, 20 consecutive | 20 | 1 | 2 | 1 |
| hono, every 10th of 200 | 20 | 16 | 114 | 5 |
| ky, 20 consecutive | 20 | 3 | 3 | 0 |
| ky, every 5th of 100 | 18 (2 commits needed dependencies) | 9 | 27 | 1 |

The seven residues are four different edits:

- **A missed change, found twice.** hono's
  [#5747](https://github.com/honojs/hono/pull/5747) adds
  `declare module '../..' { interface ContextVariableMap extends JwtVariables<unknown> {} }`
  to the `jwk` middleware, so importing `hono/jwk` types `c.get('jwtPayload')`.
  The structured model reads one program with every entry point loaded, where
  `jwt` already adds the same interface, so the merged type doesn't change; the
  augmentation's text does.
- **A missed change.** ky's
  [`f4886ca`](https://github.com/sindresorhus/ky/commit/f4886ca8f58c) made each
  `Hooks` array `readonly`. The structured `signature` and `contract.type` print
  `Array<AfterResponseHook>` on both sides: the extractor's type printer drops
  `readonly` from array types, a seventh bug of this class.
- **Noise, once.** hono's `TrieRouter` dropped an explicit `constructor() {}`.
  The text loses `constructor();`, though a class without a base class gets the
  same constructor implicitly. A normalization can drop a public parameterless
  constructor from a class that extends nothing.
- **Arguable, three times** (one edit, seen again across two branch merges):
  `export const jsxTemplate = html` became `export { html as jsxTemplate }`. The
  type is the same, but the export is now the same function object rather than a
  separate binding, which `===` can tell apart.

So across 78 pairs: 3 residues worth reporting, 1 that a normalization removes,
and 3 that are arguably noise. No pair produced a burst of false changes.

These numbers are per export. The harness sets aside every export that has a
structured change on it or on any member, so a text change on one member beside
a structured change on another isn't counted, noise or not. The per-entity text
recommended above needs its own measurement on the same corpora before it is on
by default.

Cost: on hono (574 exports), extraction took 3.4 s without the stage and 4.2 s
with it (the stages themselves, 1.9 s and 2.9 s). The stage builds a
declaration-emitting twin of each program, reusing its parsed files, and emits
only the files that declare exports.

### Turning it on

The per-entity measurement asked for above, of `typescript-public-api` with and
without the `printed` stage (TypeScript 5.9.3), each pair of extractions
compared by `api-compatibility`. The harness materializes each commit's package
at one fixed path inside the checkout, so the paths a class with private members
prints are the same on both sides, and uses the checkout's installed
dependencies for every commit.

- **This repository's own packages**: 121 pairs of consecutive commits touching
  `src`, over `packages/machine`, `packages/renderers/kit` (every commit, and
  every sixth), `packages/renderers/sdk`,
  `packages/extractors/typescript-support` and
  `packages/comparators/runtime/js`. `packages/sdk`, `packages/schemas` and
  older `typescript-support` commits need explicit entry points and weren't
  read.
- **Synthetic edits**: the oracle catalogue's five compatible controls and 15
  more additive and compatible edits to its package.

<!-- prettier-ignore -->
| Corpus | Additive or compatible changes | Of them modified declarations | Become `unknown` | Newly visible |
|---|---|---|---|---|
| This repository, 121 pairs | 1,008 | 54 | 14 (1.4% of all, 26% of modified) | 5 |
| Synthetic, 20 edits | 13 | 7 | 6 (46% of all) | 1 |

Added declarations never change level: the `printed` rule ignores a fact on one
side. What changes is a modified declaration whose own text changes beside a
finding that isn't breaking, which the rule reports as `unknown` with no reason
but "its declaration as its toolchain prints it changed". In the history, the
findings that turned `unknown` were `parameter-added` (most of them),
`overloads`, `alias-widened` and once `presentation`. In the synthetic edits,
every edit to an existing declaration's own signature did: an optional parameter
added, a parameter widened, a required parameter made optional, an overload
added, a union alias widened and a parameter renamed. New exports, members,
statics and properties stayed `additive`. Breaking changes stayed `breaking`.

Of the changes only the text shows, four were noise and one was real:

- **A declaration moved to another of the package's modules**, four times
  (`followEndpoints` and `stopGlide` in the kit, each seen in both samplings),
  and once in the synthetic controls: the export now goes through one more
  re-export hop, and each hop is a line of its text. Noise.
- **Private members added to a class that already has some**
  (`typescript-support`'s `MemberNodes`): declaration emit lists a class's
  private members by name (`private valueSide;`). The class was already nominal,
  but a consumer's subclass that declares a member of the same name no longer
  compiles, so the names are part of the API and the text should keep them. The
  model misses this: `nominalBrand` records only that there are private members.

The rollout itself is safe: on every pair, an extraction without `printed`
compared with one that has it, in either direction, gives exactly the changes
and levels the two extractions without it give, and every commit's two
extractions compare as no change.

One more thing must hold before the stage is on by default: a stage that removes
a drawn member (a team's `@internal` or release-tag convention, say) runs before
`printed`, and a container's text leaves out only the members still drawn, so
the removed member comes back in its container's text, and removing it later
still reads as a change. `printed` has to leave out the members a stage removed
too.

#### The decision

- **(a) As designed.** `printed` goes into `defaults()`, and an additive or
  compatible edit to an existing declaration's own signature reads `unknown`.
  Simple and never silent, but the commonest additive edit, an optional
  parameter added, is no longer called additive.
- **(b) Narrow the rule beside findings that aren't breaking.** `printed` adds
  its `unknown` unless the findings provably explain the text's change. A
  sketch, to be measured on the same corpora: compare the tokens the printed
  text gained and lost with those the extractor's own `signature` gained and
  lost, after the normalizations both already apply, and require every one of
  them to belong to a contract fact a finding classified. When both hold, the
  findings stand; otherwise the `unknown` is added. The readonly-array case
  stays `unknown`: the signature only loses the property's `readonly` modifier
  (`readonly hooks: Array<Hook>` to `hooks: Array<Hook>`), while the printed
  text also gains `readonly` before `Hook[]`, a token the signature never
  gained. An optional parameter added is explained: both gain `force?: boolean`,
  which the `parameter-added` finding classifies. Matching the signature alone
  isn't enough, since the signature writes things the contract doesn't record:
  an explicit `this` parameter is in the signature but not among the parameter
  facts, so `f(this: void): void` becoming
  `f(this: string, force?: boolean): void` matches token for token while the
  only finding, `parameter-added`, calls it additive, and an existing `f()` call
  breaks. Hence the second condition. A signature printed differently from the
  declaration (`Array<T>` beside `T[]`, an unexported type expanded beside its
  name) makes the test fail, as `unknown`. Whether a token belongs to a
  classified fact has to be checked per rule, and the mixed-edit test case and a
  `this`-parameter case belong in its tests.
- **(c) Not yet.** Keep the stage out of `defaults()` until (a) or (b) is
  chosen, as now.

Until then the stage stays where it is: a team can add it with
`defaults().after(TYPESCRIPT_PUBLIC_API.MEMBERS, printed())`. The branch
`ts-api-printed-default` holds the change to `defaults()` with its tests.

### Limits

- **Named types are referenced, not expanded.** Declaration emit writes `Child`,
  where the structured model resolves it. On hono, one commit changed a union
  alias and 17 signatures with it: the structured model showed all 17 and the
  text none of them. That's fine when the alias is exported (its own text
  changes), and a blind spot when it isn't. An option: append the text of every
  non-exported declaration an export's text names, transitively.
- **The printer can be wrong** (#1453's `T_1`). An emitted `.d.ts` that fails to
  re-check could add a warning to the extraction; this is cheap, since the twin
  program exists.
- **Declaration emit can refuse** (TS4094, a private member in an exported class
  expression's type; TS2742, an inferred type that can't be named). The
  prototype then records `/* no emitted declaration */`; per entity, a missing
  text should be stated in `metadata.limitations`, not hidden.
- **Several variants can share one export's ID**: format conditions (`import`,
  `require`) are combined under one subpath, and different `tsconfig` options
  can emit differently. Text from only the program that reports the export would
  miss a change confined to another variant, such as only the `require` entry
  making `Widget` a type-only re-export. The text holds every distinct variant,
  in a fixed order of their conditions, and a test changes one format alone.

### Recommendation

Adopt move 1 as `contract.printed`, per entity, with the `printed` comparator
rule and the renderer's text diff. TypeScript first, from the prototype; then
Python and .NET, where the misses reported so far are; then Go; Rust last. Each
library exposes it as a stage (for example `typescript-public-api/printed`) in
its default pipeline, with the normalizations as options of its factory.

## Move 2: IDs are unique, or extraction says why not

Today the Engine rejects an extraction in which two items share an ID
(`duplicate-id`, "IDs must be globally unique"), and the TypeScript SDK's result
builder throws on one. So through the CLI a collision should fail the extraction
rather than merge two members; the .NET case wasn't run end to end for this
note. But it fails the whole extraction, with a message that names neither
declaration, and only after the helper has built its output. And the IDs
themselves are where the ambiguity comes from: .NET's are Roslyn documentation
IDs, which by design don't distinguish some overloads, patched with suffixes one
case at a time (identity version 2 added direct function pointer parameters;
#1448 found four more places).

Options:

- **A. Keep the Engine check alone.** Loud, but late and unexplained.
- **B. Check where IDs are made.** Each library's result builder refuses a
  second item with an ID, naming both declarations, their evidence and the ID.
  Cheap; the TypeScript SDK already does half of it.
- **C. Derive IDs from the compiler's canonical forms.** For .NET, the
  documentation ID plus the details it leaves out that tell members apart: every
  parameter's type in full, calling conventions at any depth (inside arrays and
  pointers too) and, for conversion operators, the target type, since #1448's
  two conversions take the same `Cases` and differ only in the target's calling
  convention. Only details that are part of the member's identity go in: not a
  type parameter's name, which a rename would change, and never whether a
  sibling overload exists, which adding one would change. For TypeScript, the
  export path as now (names are unique per module) with members keyed as now. An
  ID scheme change re-keys existing items, so a comparison across it shows
  removals and additions; it needs an identity version bump and a notice, as
  version 2 had.
- **D. Hash the move-1 text into the ID.** Rejected: any change to a declaration
  would change its identity, so every modification would show as a removal and
  an addition.
- **E. Disambiguate collisions by declaration order** (`#2`). Rejected: an
  overload added above another would rename it.

Recommendation: **B now and C for .NET**, with property tests that generate
overload families (calling conventions, ref kinds, `params`, nested function
pointers, conversion operators, indexers) and assert distinct IDs that stay
stable when declarations are reordered, an overload is added or a type parameter
is renamed.

## Move 3: oracles and differential testing

The question each extractor's tests should answer is not "does the extraction
match a golden" but "whenever a consumer breaks, does our comparison say so".
The ecosystem can answer the first half.

### TypeScript: the compiler as the oracle

A harness in our test suite, per mutation:

1. Take a small synthetic package and apply one mutation from a catalogue:
   `export` to `export type`, a merged declaration losing its value side, a type
   parameter rebound, `readonly` added, a member made optional, overloads
   reordered, a member removed, a default type argument changed.
2. Generate a consumer from the **compiler's** view of the before side, not from
   our model (whose blind spots it would inherit): for each export from
   `getExportsOfModule`, use each meaning it has (construct it, call it, read
   each property `getPropertiesOfType` lists, assign to the writable ones,
   implement the interfaces, extend the classes). Each result is assigned to a
   variable annotated with the type the before side gives it, so a changed
   result type fails too: #1453's `.outer` compiles on both sides unless the
   consumer requires it to be the class's `T`.
3. Type-check the consumer against before and after with the same `tsc`, one
   program per public entry point: a program importing both `hono/jwk` and
   `hono/jwt` sees `jwtPayload` either way, which hides what a consumer of
   `hono/jwk` alone loses. A diagnostic only after (TS1362, TS2339, TS2322 in
   the reports) means the mutation breaks a consumer.
4. Extract both sides and compare with `api-compatibility`. The check has two
   strengths, both assertions the oracle can fail: **visible** (the entity is at
   least modified) and **classified** (it is `breaking`, or `unknown` where the
   rules say they can't decide). Move 1 makes most changes visible but doesn't
   guarantee it: [Limits](#limits) names changes its text misses, such as one
   inside a non-exported named type, and emit that fails.

Each mutation meant to break carries a targeted probe, a consumer line that
compiles before and fails after, so the suite knows the generated consumer
exercised it; one whose probe still compiles is a broken test, not a pass. The
catalogue includes a subpath's module augmentation removed, which only a
per-entry program sees.

Mutations where the consumer breaks but the comparison is unchanged are the bugs
this note is about; they fail the suite. A `breaking` verdict with no consumer
diagnostic is inconclusive, since the generated consumer may not have exercised
the change. False alarms are measured with compatible controls defined per
fixture, not per kind of mutation: no kind is safe in general (adding an
optional `timeout?: number` breaks a caller that passed a variable with an extra
`timeout: "soon"`). Each control lists the existing usages that must keep
compiling, the oracle checks that they do, and a `breaking` verdict on a control
whose usages compile is a finding.

Cost: a catalogue of a few dozen mutations, a consumer generator of a few
hundred lines, and one extra `tsc` run per mutation in CI.

Built:
[`typescript-public-api-oracle.test.ts`](../../packages/sdk/test/typescript-public-api-oracle.test.ts)
runs 16 breaking mutations and 5 compatible controls in about 20 seconds,
extracting with the `printed` stage. Without that stage, 5 of the breaking
mutations fail:

- #1451, #1452 and #1453's shapes, and a namespace that loses a member, show as
  no change;
- a type parameter's default changing is classified `compatible`.

### The official tools as oracles and as sources of rules

<!-- prettier-ignore -->
| Tool | As an oracle | As a source of rules or mutations |
|---|---|---|
| .NET ApiCompat (`Microsoft.DotNet.ApiCompat.Tool`) | Compares two compiled assemblies. Already run on one fixture pair (`PROJECTIONS_APICOMPAT=1`); the harness would run it on every mutation's pair | Its diagnostic IDs (CP0001 to CP0021) are what `api-compatibility` reproduces; each is a mutation. Out of its scope: a constant's value |
| Go `apidiff` (`golang.org/x/exp/apidiff`) | Compares two packages' export data. Already run on one pair (`PROJECTIONS_APIDIFF=1`), agreeing on all 12 changes | Its README's rules are what the comparator reproduces; each is a mutation |
| Rust `cargo-semver-checks` | Compares two rustdoc JSON documents, the format `rust-public-api` already reads. Already run on one fixture when installed | Its lint catalogue, each lint with test crates, is the most complete mutation source of the three; it doesn't cover every rule in the Cargo SemVer reference, so it bounds what we can check |
| Python | No official tool. A consumer type-checked with a type checker, or imported and probed in a sandbox (running code in our own tests is fine, [0016](../../.decisions/0016-like-a-test-runner.md)) | Griffe's API breakage checks are a source of rules |

These run only in our CI, on synthetic pairs. Users' extractions still never
install or invoke a two-revision tool, as the API compatibility design decided
and [0018](../../.decisions/0018-integrations-as-extractors.md)'s rejection of
installing on demand requires.

### Recommendation

Build the TypeScript compiler harness first: TypeScript has no official tool,
and three of the six reports are TypeScript. Then turn the existing one-pair
ApiCompat, apidiff and cargo-semver-checks cross-checks into mutation suites,
reusing each tool's rule list as the catalogue, Rust's first since its catalogue
is the largest. Run the harnesses in the opt-in native suites that already
install those toolchains.

## Order

1. **Move 2, option B** (small): a loud, explained failure everywhere an ID is
   made, and the .NET overload property tests. Then option C for .NET.
2. **Move 1 for TypeScript**, from the prototype, as `contract.printed` per
   entity, with the comparator rule and the renderer diff. Then Python and .NET.
3. **Move 3 for TypeScript**, so the next blind spot is found by a test rather
   than a report, then the mutation suites for the official tools.

Moves 1 and 3 are complementary: move 1 makes a miss visible to the reviewer the
day it happens, and move 3 finds misses before a reviewer meets one.

## Open questions

- Which of (a), (b) or (c) in [The decision](#the-decision) puts `printed` in
  `defaults()`?

- Should a container's text include the non-exported declarations it names (see
  [Limits](#limits)), at the price of reporting one change on every export that
  names the type?
- Should a `.d.ts` that fails to re-check be a warning on the extraction?
- Is `ast.unparse` the right print for Python, or should the helper match
  `stubgen`'s output, which more readers recognize?
- For the arguable residue (a separate binding becoming a re-export of the same
  object), should normalization hide it?
