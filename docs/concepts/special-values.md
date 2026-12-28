# Special values

Status: **draft.** Proposed decision
[0083](../../.decisions/0083-special-values-are-peers.md) makes the four kinds
peers, each declared in its own list. Volatile, generated and presentation
values ship today ([0074](../../.decisions/0074-presentation-data.md)), with
generated values still declared on `volatile` until they move to their own list
([proposal](../design/proposals/generated-declarations.md)). Propagated values
are proposed in [#1660](https://github.com/githubnext/projections/pull/1660)
(decision 0077). This page defines all four side by side; the
[extractions contract](../contracts/extractions.md) and each design hold the
exact rules.

Most of an item's `data` is plain data: any difference between two revisions is
a change. A few values differ for reasons that aren't a change to the system, or
aren't one by themselves. A **special value** is one an extraction or a schema
declares so the Engine judges its differences by its own rule. There are four
kinds, and they're peers: no kind is a subset of another, and no value is two
kinds.

|                                            | Volatile                                                                      | Generated                                                                             | Presentation                                                                                                              | Propagated                                            |
| ------------------------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| What it is                                 | A value the inspected system itself makes differ between runs at one revision | A value semantic compute outside the system, a language model, wrote about it         | How the ecosystem says it, in its own idiom; the facts belong in the structured fields, which are all a comparison judges | A fixed-rule consequence of facts outside the item    |
| Who declares it                            | The extraction, in `volatile`                                                 | The extraction, in `generated` (today `volatile` with `"generated": true`)            | The schema, for fields it defines; the extraction, for whole fields it owns, in `presentation`                            | The extraction, in `propagated`                       |
| Which side's declaration applies to a pair | Either side's                                                                 | Either side's                                                                         | Both versions must agree                                                                                                  | Both versions must agree                              |
| A difference on a matched item             | Not a change within tolerance; a change beyond it                             | Not a change when the basis is equal; a change when it moved                          | Never a change, and not listed                                                                                            | A change unless part of its cause changed too         |
| On one side only                           | Not a change without a tolerance; a change with one                           | A change                                                                              | Not a change                                                                                                              | A change unless part of its cause changed too         |
| Reported in a comparison                   | `varied`                                                                      | `generated` (today `varied` with `generated: true`), with `because`                   | Nowhere                                                                                                                   | `propagated`, with `because`                          |
| Two runs at one revision (`check`)         | Excused within tolerance                                                      | Excused with an equal basis                                                           | Must reproduce                                                                                                            | Must reproduce                                        |
| In the canonical form and digest           | Yes                                                                           | Yes                                                                                   | Yes                                                                                                                       | Yes                                                   |
| How views show it                          | "Varied within tolerance", or old and new with the reason                     | A Generated mark; "Regenerated from the same inputs", or both passages and what moved | As written, with no change mark of its own                                                                                | Quietly, folded in changes-only views, with its cause |

An added or removed item is always a change, whatever its values. Identity (IDs,
kinds, labels, relationship endpoints, previous IDs and anything matching uses)
is never special.

## Volatile

**What it is.** A value whose difference comes from the nature of the inspected
system: run it twice at the same revision and it can come out different. The
typical case is performance data.

**Why.** Volatile is a statement about how the system behaves, and a statement
that people can tell a substantial difference from one that isn't. They say
where the line is with a tolerance.

**Who declares it.** The extraction, in its `volatile` list: a `/data/` path,
optional `collection` and `kinds`, and an optional `tolerance` (`absolute`,
`relative`, or `spread` with `factor`). Without a tolerance, any difference is
expected.

**In a comparison.** A difference within tolerance leaves the item `unchanged`
and lists the path in `varied` with `within: true`. Beyond it, the item is
`modified`. Where both sides declare the path, the tighter bound wins.

**In views.** An item that only varied within tolerance isn't a change: hosts
count it as "N varied within tolerance" with the `varied` icon, and a toggle
shows it. Beyond tolerance, the field shows old and new values like any change.

**Examples.**

- A test's `durationMs`, within 50 ms or 20%.
- A benchmark's `meanMs`, within twice the combined standard deviation.
- A profiler's sample counts, which may differ by any amount.

## Generated

**What it is.** A value that semantic compute outside the inspected system, a
language model, wrote about it: a summary of what a class does, say. A
deterministic value computed from an identifiable input isn't generated; it's
data, or propagated.

**Why.** Generated values bring context that's easier to write than to parse.
Asked twice, a model words its answer differently, so the wording can't be
compared. The value is judged by what it was generated from, its **basis**: a
small object of named parts (`input`, `prompt`, `model`) the extractor records
beside it. Generated is a statement about where a value came from, not about how
the system behaves, so it isn't volatile.

**Who declares it.** The extraction, in its `generated` list: a `/data/` path,
the `basis` pointer, and optional `collection` and `kinds`. Today it's a
`volatile` declaration with `"generated": true` and `basis`, which moves to the
`generated` list as
[0093](../../.decisions/0093-schema-field-replaced-in-three-steps.md) says a
field is replaced. A basis is ordinary data that no declaration may cover.

**In a comparison.** Equal bases leave the item `unchanged`, however the wording
moved. A basis that moved, or a value on one side only, makes it `modified`, and
the entry says which parts moved (`because`). The extractor decides what counts
by what it puts in the basis.

**In views.** Every generated field carries a quiet Generated mark. With equal
bases it shows After's text, "Regenerated from the same inputs", and a toggle
for Before's wording; hosts count "N regenerated". With a moved basis it shows
both passages and why: "Regenerated because the input changed". See
[generated values](../design/generated-values.md#5-presentation).

**Examples.**

- A class's one-line summary, with the class's source, the prompt and the model
  as its basis.
- Each method's summary, each with its own basis.
- A plain-English description of an HTTP route.

## Presentation

**What it is.** A top-level `data` field that holds how the ecosystem says
something, in its own idiom: a declaration as its language writes it, a version
constraint in its package manager's syntax. Factual content belongs in the
structured fields; presentation is for how the ecosystem says it. The line
between the two isn't sharp, since rendering something in its idiom can itself
carry nuance the structured fields don't capture.

**Why.** Ecosystems have semantics and idioms that would be exhausting to
represent as derivations of standardized, structured data. It's simpler to let
the extractor include text that follows the local idiom, on the understanding
that it's there only to be shown, than to build a great deal of
ecosystem-specific semantics into extractors and renderers.

**Who declares it.** Whoever owns the field: a schema, with `presentation: true`
on the field's data rule, or the extraction, for whole fields it owns, in a
`presentation` list of `{field, kinds?, collection?}`. A field is presentation
for a pair only when it is for both versions.

**In a comparison.** Whatever a presentation value carries, the comparison
judges only the structured fields, so an extractor that wants a fact judged
models it as structured data. A difference in a presentation field is never a
change on its own and isn't listed, even when only one side has the value. It
can't hide a change or make one. Its value is still shown.

**In views.** Renderers draw it as written. The kit's generic data rows leave it
out, so a reformatting never shows up as "changed".

**Examples.**

- An `api/v0` declaration's `written`: its signature as the language writes it,
  each fragment pointing into the structured `contract`.
- A dependency's version constraint in its package manager's syntax (`^1.2.0`,
  `~> 2.1`), beside the structured range it stands for.

## Propagated

"Propagated" is the term of art for change propagation in spreadsheets, reactive
programming and build systems: a change in one place flows to what is computed
from it.

**What it is.** A value fully and deterministically computed, by a fixed rule,
from facts outside the item.

**Why.** Its difference carries no information of its own: the fact it comes
from changed, and that change is judged where it appears. Showing the old and
new values still helps explain a change.

**Who declares it.** The extraction, in a `propagated` list of
`{path, cause, kinds?, collection?}`, with no tolerance. The required `cause`
points to named parts in the same item (another item, or a fact outside the
extraction) that the value is computed from. It explains a difference ("changed
because ConfigMap `shop-config` changed"), and it guards one: a difference
counts as an ordinary change unless some part of its cause changed too, so a
cause can never excuse a difference nothing visible explains. On an item that
doesn't carry the cause, the path is ordinary data.

**In a comparison.** A propagated difference whose cause also changed leaves the
item `unchanged`, and the comparison lists the path in the change's `propagated`
field, with `because` naming the cause's parts that changed. A propagated
difference with no changed cause part is an ordinary change, and a real
difference elsewhere still makes the item `modified`.

**In views.** Shown quietly, with its cause. Changes-only views fold
propagated-only items into a line such as "5 resources: chart 2.5.2 → 2.5.3";
text and agent views list them under their own heading. The exact visuals are
still with the owner.

**Examples.**

- A Helm-rendered object's `helm.sh/chart` label.
- A pod template's `checksum/config` annotation, from a rendered ConfigMap.

## Which kind a field is

Ask in this order, and stop at the first yes:

1. **Is it identity?** An ID, kind, label, relationship endpoint, previous ID,
   or anything matching uses. Then it's data, never special.
2. **Does the inspected system itself make it differ between runs at one
   revision, with a tolerance people can state?** Volatile. A model's output
   differs too, but the model isn't the inspected system.
3. **Did semantic compute outside the system, a language model, write it, from
   inputs the extractor can record as a basis?** Generated.
4. **Is it how the ecosystem says something, in its own idiom, while the facts
   that should be judged are in the structured fields?** Presentation. If it
   carries a fact that should be judged, model that fact as structured data too.
   A useful check: a renderer couldn't write the text from the structured data
   without knowing the ecosystem.
5. **Is it a fixed-rule consequence of facts outside the item, so that a change
   while those facts stay the same would be a tool's bug, not news?**
   Propagated. A value whose purpose is to catch an unexpected change in its
   inputs, such as an integrity hash or a signature, is never propagated: its
   change is the news.
6. **Otherwise** it's data, and any difference is a change.

Anything that needs a judgment call to answer is data. Declaring a value special
makes some of its differences invisible as changes, so the burden is on the
declaration.

## No value is two kinds

Within one extraction the Engine rejects a value declared two ways: volatile and
generated (in the new `generated` list; the deprecated form keeps today's rules
until `extraction/v1`), a generated value's basis or a propagated value's cause
under any declaration, presentation over a volatile or generated value or a
tolerance input, and propagated over a volatile, generated or presentation value
or a tolerance input. Across the two sides of a pair, volatile and generated
declarations apply from either side, the stricter judgment winning, while
presentation and propagated apply only where both versions declare them. See
[the proposal](../design/proposals/generated-declarations.md#2-no-value-is-two-kinds).
