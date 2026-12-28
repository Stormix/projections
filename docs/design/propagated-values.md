# Propagated values

Status: **accepted; not implemented.** It records
[decision 0077](../../.decisions/0077-propagated-values.md), and builds on
presentation data, [decision 0074](../../.decisions/0074-presentation-data.md).

Some values change only because something else changed. A Helm pod template's
`checksum/config` annotation changes when its ConfigMap does. A chart label
changes on every resource when the chart's version does. This design keeps those
differences visible and says what caused them, without counting them as changes
of their own.

## Settled decisions this touches

- [0004](../../.decisions/0004-one-engine.md): the Engine supplies the same
  semantics to native and Wasm hosts. Propagated values are judged there.
- [0005](../../.decisions/0005-separate-layers.md): extractors declare facts,
  the Engine judges them, and renderers and hosts show the result. The Engine
  attributes a propagated difference; renderers only word it.
- [0012](../../.decisions/0012-additive-schemas.md): the new extraction and
  comparison fields are optional and additive.
- [0021](../../.decisions/0021-built-ins-from-public-parts.md): the Helm
  built-in stays a composition of public parts.
- [0043](../../.decisions/0043-public-api-fidelity.md): `contract.printed` is a
  compatibility fact, so it is never presentation or propagated.
- [0045](../../.decisions/0045-extractions-combine-within-one-extractor.md): a
  cause names items in the same extraction, never another extractor's output.
- [0046](../../.decisions/0046-layout-from-meaning.md): layout follows
  extraction meaning, not saved positions.
- [0074](../../.decisions/0074-presentation-data.md), presentation data:
  propagated values share its Engine path and stay a separate concept.
- Proposed 0083, volatile, generated, propagated and presentation values are
  peers ([#1873](https://github.com/githubnext/projections/pull/1873)): it
  records how the four kinds relate, and #1873 adds the canonical special values
  page, `docs/concepts/special-values.md`. This design doesn't restate or add a
  second one.

## The problem

In a 60-day sweep of five dependency-free Helm charts, every revision that
touched a chart made every resource appear changed. A documentation-only change
drew five Modified cards that held only chart-label bumps. In another chart, one
real ClusterRole change sat among ten other Modified cards, including a
Deployment whose checksum moved. The stamps are deterministic, so the Kubernetes
extractor's `(differs on every render)` replacement doesn't catch them.

Hiding them is wrong too. A changed checksum restarts pods. A reviewer should
see it, and see why it changed.

## Special values

Most `data` is ordinary: a difference is a change. Four kinds of value are
special. Each is a different reason a difference isn't news on its own. The
record that they are peers is decision 0083,
`.decisions/0083-special-values-are-peers.md`, and the canonical page is
`docs/concepts/special-values.md`, both proposed in
[#1873](https://github.com/githubnext/projections/pull/1873). This section and
the table below are this design's own summary of them. Whichever of #1660 and
#1873 merges second turns these into links.

**Volatile.** By the nature of the system under inspection, the value can simply
differ between runs at one revision. Performance data is the typical case: a
test's duration or a benchmark's mean. People set a tolerance for which
differences are meaningful. A difference inside it is the system's normal
variation, so it isn't news. The extraction declares it.

**Generated.** An external semantic computer, a large language model, wrote the
value about the system, such as a one-line summary of a class. The wording
drifts every time. So the value is judged by its basis, the inputs it was
written from (the source, the prompt, the model), never by its words. If the
basis is the same, a new wording isn't news. The extraction declares it.

**Presentation.** An escape hatch for text in an ecosystem's own idiom. Some
ecosystems have semantics that would be exhausting to model as standardized
structured data, such as a signature as the language writes it. An extractor may
supply that text for display only, so extractors and renderers don't need deep
ecosystem-specific semantics. Factual content belongs in the structured fields;
presentation is for how the ecosystem says it. The line between the two isn't
sharp, since rendering something in its idiom can itself carry nuance the
structured fields don't capture. Whatever a presentation value carries, the
comparison judges only the structured fields, so an extractor that wants a fact
judged models it as structured data. That's why a difference in the text alone
isn't news. The value is still shown. Only its change signal is dropped. The
schema declares it for fields it defines, or the extraction for fields it owns.

**Propagated.** A value computed by a fixed rule from facts outside its item,
such as a checksum of another resource. Its difference means something it
depends on changed. The cause carries the news, so the difference doesn't count
on its own. It stays visible, under its own heading, and where possible names
its cause. The extraction declares it.

Volatile and generated are peers. Neither is a kind of the other: one is about
the system's own behavior, the other about a model's writing.

### A known mismatch in the shipped contract

The shipped contract doesn't match the concepts above for generated values. In
[`extractions.md`](../contracts/extractions.md#generated-values), a generated
value is a `volatile` declaration with `"generated": true`. It is defined as
"something an extractor produced from an identifiable input, such as an
LLM-written summary", which is broader than a language model's output.
[`generated-values.md`](generated-values.md) also describes it as volatile with
"a different kind of tolerance". This design doesn't change that wire format.
[#1873](https://github.com/githubnext/projections/pull/1873) would split it:
proposed 0083 has each kind declared in its own list. The table below describes
the concepts, not how the wire format nests them. If 0083 is accepted, a
comparison lists generated values under `generated` rather than `varied`.

## Side by side

|                             | Volatile                                                  | Generated                                             | Presentation                                                                     | Propagated                                                                       |
| --------------------------- | --------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| What it is                  | A value the system varies by its nature, such as a timing | A model's writing about the system, such as a summary | Ecosystem-idiomatic text the extractor supplies for display, such as a signature | A value computed by a fixed rule from facts outside its item, such as a checksum |
| Why a difference isn't news | Inside a human-set tolerance, it's normal variation       | Wording drifts; only a changed basis is news          | Facts belong in the structured fields, and only those are judged                 | The facts it's computed from carry the news                                      |
| Who declares it             | The extraction                                            | The extraction                                        | The schema for its fields, or the extraction for fields it owns                  | The extraction                                                                   |
| Granularity                 | A `/data/` path; `*` segments allowed                     | A `/data/` path, plus a basis pointer                 | A whole top-level `data` field                                                   | A `/data/` path, no `*` for now, plus a required cause pointer                   |
| Which side's declaration    | Either side's                                             | Either side's                                         | Both versions must agree                                                         | Both versions must agree                                                         |
| Does a difference count?    | Only beyond its tolerance                                 | Only if the basis changed                             | Never                                                                            | Never on its own                                                                 |
| Value on one side only      | Expected variation with no tolerance; beyond with one     | A change                                              | Not a change                                                                     | Listed as propagated; not a change on its own                                    |
| Where a comparison lists it | `varied`                                                  | `varied`, with `generated` and `because`              | Nowhere                                                                          | `propagated`, with `because`                                                     |
| Two runs at one revision    | Within or beyond its tolerance                            | Within if the basis is equal                          | Must agree                                                                       | Must agree                                                                       |
| How views show it           | The value, marked as varied                               | A Generated label; Before's wording on request        | Drawn as content, with no change marks or rows                                   | Folded into a summary line, or under its own heading, with its cause             |
| Identity and matching       | Never IDs, kinds, labels or endpoints                     | Same as volatile                                      | Never IDs, kinds, labels or endpoints; 0074 doesn't restrict matching further    | Never IDs, kinds, labels or endpoints, and matching must not read it             |
| Canonical form and digest   | Included                                                  | Included                                              | Included                                                                         | Included                                                                         |

## Which one is it?

Ask these in order. Stop at the first yes. When unsure at any step, answer no.

0. Is it an ID, kind, label or relationship endpoint? Then it's ordinary data.
   It can't be special.
1. Does the system under inspection, by its nature, give a different value on
   two runs at one revision, where people set a tolerance for what matters?
   **Volatile.**
2. Did an external semantic computer, a language model, write it about the
   system? **Generated.**
3. Is it about how the ecosystem says something about the item, supplied by the
   extractor in that ecosystem's idiom for display, such as a declaration as its
   language writes it or a version constraint in its package manager's syntax?
   **Presentation.** Facts belong in the structured fields, which are all a
   comparison judges. If a fact in the value should count when it changes, model
   it as structured data. When unsure whether something is a fact or how it's
   said, it's structured data. A useful check: a renderer couldn't write the
   value from the structured data without knowing the ecosystem.
4. Is it computed by a fixed rule from facts outside this item, so that a change
   with those facts unchanged would be a bug in a tool, not news, and does
   matching not read it? **Propagated.** One exclusion: a value whose purpose is
   to catch an unexpected change in its inputs, such as an integrity hash, a
   signature or a migration checksum, is never propagated. Its inputs are meant
   to stay fixed, so its change is the news. One condition: a change in those
   facts must be visible somewhere else, either as another item in the same
   extraction or as an outside fact the value's cause records by value, such as
   a chart version. If the value is the only sign its inputs changed, such as a
   bundle hash whose chunk isn't extracted, it's ordinary data.
5. Otherwise, it's ordinary data.

If two careful readers answer step 3 or 4 differently for a field, that's the
red flag. Treat the field as ordinary data until its meaning is settled.

### Examples

| Example                                                                                        | Verdict                   | Why                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An API declaration's printed signature, `written` (0049), beside its structured `contract`     | Presentation              | Step 3. It's the language's own idiom, supplied for display. `contract` carries the meaning, and a real change shows there.                                                                                                                                        |
| Helm `checksum/config` on a Deployment's pod template                                          | Propagated                | Step 4. Helm computes it from the ConfigMap, another item. The cause names that ConfigMap once the extractor recomputes the checksum. A literal rollout token matches nothing and stays data.                                                                      |
| Helm `helm.sh/chart` label, such as `shop-2.5.3`                                               | Propagated                | Step 4. Helm writes it from the chart's name and version, a fact outside the item. The cause records the chart.                                                                                                                                                    |
| Helm `checksum/secret` for a Secret the extraction doesn't read                                | Ordinary data, settled    | Step 4 would fit, since Helm computes it from the Secret. But it stays `(sensitive value)` and is never propagated: copying it through would let anyone holding two extractions test guesses against a weak secret offline.                                        |
| A migration timestamp, such as Rails' `20261226120000` or Django's "Generated … on 2026-12-26" | Ordinary data             | Step 5. It was written once and committed. No other fact produces it, and Rails orders migrations by it. If an extractor made one while running, it should replace it with a fixed marker, as the Kubernetes extractor does.                                       |
| A lockfile integrity hash, such as `sha512-…` for `left-pad@1.3.0`                             | Ordinary data, close call | Step 4's exclusion. It's computed from the package's bytes, but its purpose is to catch those bytes changing at a fixed name and version. That change is news.                                                                                                     |
| A computed display name                                                                        | Depends; see below        | Step 3 when it's an idiom, such as Java's `List<String> get(int)`. Step 4 when it uses another item's facts. A plain join of the item's own fields is ordinary data.                                                                                               |
| A resolved version, `^1.2.0` locked to `1.4.3`                                                 | Ordinary data             | Step 4 fails. The resolution depends on what the registry held at install time. A new resolution ships different code.                                                                                                                                             |
| A count of the item's own list, such as a table's column count                                 | Ordinary data             | Steps 3 and 4 fail. It isn't idiomatic text, and its facts are in the item. Better left out: a renderer can count the list.                                                                                                                                        |
| A count of other items, such as a package's number of dependents                               | Propagated, or data       | Step 4 when its cause can name every input, up to 16 items. A change with the same relationships would be a bug. A count over more items stays ordinary data until a cause part can name a group ([#1899](https://github.com/githubnext/projections/issues/1899)). |
| An OpenAPI `example` value on a schema property                                                | Ordinary data, close call | Step 3 fails. It isn't the item said in its ecosystem's idiom. It's separate content an author wrote. Changing it changes the docs and the mocks built from them.                                                                                                  |
| A Kustomize hashed ConfigMap name, such as `config-7b8m2`                                      | Ordinary data             | Step 0. The suffix is part of the resource's name, so it's identity.                                                                                                                                                                                               |
| A bundle's content hash, such as `app.8d31.js`                                                 | Propagated, or data       | Step 4 when the chunk's content is extracted as its own item. Otherwise the hash is the only sign the content changed, so it's ordinary data.                                                                                                                      |
| `app.kubernetes.io/version`                                                                    | Ordinary data             | Step 5. A person sets the application's version. A new one is news.                                                                                                                                                                                                |
| A language model's one-line summary of a class                                                 | Generated                 | Step 2.                                                                                                                                                                                                                                                            |
| A benchmark's mean time                                                                        | Volatile                  | Step 1. The system varies by its nature, and a tolerance says what matters.                                                                                                                                                                                        |

### Close calls

None of the examples is left without an answer, but five needed care:

- **A checksum of a Secret the extraction doesn't read.** Settled by the owner.
  The test alone would say propagated: Helm computes it by a fixed rule, and it
  changes only when the Secret does. But the Kubernetes extractor replaces any
  value under a secret-sounding name with `(sensitive value)`, and it keeps
  doing so here. Copying the checksum through would let anyone holding two
  extractions test guesses against a weak secret offline. So `checksum/secret`
  never differs and is never propagated.
- **A lockfile integrity hash.** It is computed from the package's bytes, so it
  looks propagated. It isn't: a published version is meant never to change, and
  the hash exists to catch it if it does. Step 4's exclusion covers it. The
  earlier survey called it borderline.
- **A computed display name.** The line between "an ecosystem idiom" and "just
  formatted" is the softest in the test. The check in step 3 settles it: if a
  renderer could build the text from the structured data alone, it isn't
  presentation, and it's better left for the renderer to build.
- **A migration timestamp.** It looks like volatile because it's a time. It
  isn't: it doesn't vary between runs at one revision, and it isn't the system's
  own variation.
- **An OpenAPI `example` value.** Renderers show an example as it is, so it
  reads like presentation. It isn't how the ecosystem says something about the
  item, though. It's a fact in its own right, which docs and mock servers use,
  so it belongs in the structured fields and its change counts.

## Precision over fewer concepts

The owner's principle: "we put a high value on semantic precision even if it
involves adding concepts", because agents write and read most code and docs. But
"if it's substantially ambiguous whether particular examples are one or the
other, that's a red flag."

That is why propagated stays separate from presentation at the API surface, even
though both are differences that don't count:

- Presentation is the item's own idiomatic text, supplied for display. The
  structured fields are what's judged, so dropping its change signal hides no
  judged change.
- Propagated is a consequence of facts elsewhere. Its change can matter, as a
  pod restart does, so it stays visible and names its cause.

The test above separates them with one question: is the value about this item,
in its own idiom (presentation), or a consequence of facts outside it
(propagated)? All 16 examples get an answer. Three depend on a fact anyone can
check: whether a display name follows an ecosystem idiom, whether a bundle's
chunk is extracted, and whether a count's inputs fit in a cause.

## Naming

The owner chose **"propagated"**. Change propagation is the term of art for a
value that updates because something it depends on changed: a spreadsheet
recalculating a cell, a reactive framework updating a view, a build system
rebuilding a target. A propagated value is exactly that. A Helm checksum
propagates its ConfigMap's change, and a chart label propagates the chart's
version. A printed signature propagates nothing, which is the line the decision
test draws. The word appears nowhere else in the docs, schemas, Engine or
renderer SDK, so it can't be misread.

The extraction and comparison field is `propagated`: one lowercase word, like
`volatile` and `presentation`.

Considered and set aside:

- **derived**, the earlier working name: it's already used loosely across the
  repository, in about 50 docs and sources ("the ID is derived from the path").
  It also describes presentation, since a printed signature is derived from its
  contract. An agent couldn't tell the term from the everyday word.
- **follow-on**: plain, and unused in the repository, but not a term of art.
  Nobody outside this project would recognize it as a concept.
- **induced**: fits the math sense, but few readers know it, and it doesn't say
  that a change moved.
- **materialized**: from databases, it says a computed result was stored, not
  that it changed because its inputs did.
- **cascaded**: says a change spread, but suggests cascading deletes and CSS,
  and implies a chain the Engine doesn't trace.
- **dependent**: `dependents` is a core dependency-graph term in about 30 files,
  so "a dependent package" would read two ways.
- **computed**: too broad. Nearly every extracted value is computed.

## Design

### 1. Declaration

An extraction carries a top-level `propagated` list next to `volatile` and
`presentation`:

```json
"propagated": [
  {"kinds": ["resource"], "path": "/data/values/metadata.labels[helm.sh~1chart]", "cause": "/data/propagatedFrom/chartLabel"},
  {"kinds": ["resource"], "path": "/data/values/spec.template.metadata.annotations[checksum~1config]", "cause": "/data/propagatedFrom/configChecksum"}
]
```

- `path` is a `/data/` JSON pointer with RFC 6901 escapes. It covers the value
  at that path, not the structure around it. It has no `*` segments for now.
  0074 rejected wildcards because one could silence real changes. A propagated
  difference stays listed, so the risk is smaller, but the first user doesn't
  need one.
- `collection` is `entities` (the default) or `relationships`. `kinds` is an
  optional nonempty list of unique kinds.
- `cause` is required. A declaration without one is invalid (`missing-cause`).
  See below.
- There's no `tolerance` and no `generated`.

Validation mirrors `volatile`: at most 256 declarations;
`invalid-propagated-path`, `duplicate-kind`, `duplicate-propagated`,
`overlapping-propagated`, `missing-cause` and `propagated-limit`; unknown fields
are rejected; errors point at the declaration, such as `/propagated/0/path`. The
normalized form fills in the default collection, sorts kinds and declarations,
and drops an empty list.

### 2. Cause

A cause says what a propagated value is computed from, so a view can say why it
changed. The idea comes from generated values' basis: both name the inputs a
value came from. The use differs. A generated value's wording can't be compared,
so its basis stands in for comparing it: an equal basis means no change. A
propagated value is still compared, and its difference is still shown. Its cause
explains that difference ("changed because ConfigMap `shop-config` changed").
The cause plays one part in counting, as a safety check: a difference counts as
an ordinary change unless some part of its cause changed too (see Comparison).
It can never excuse a difference that nothing visible explains.

That's why it has its own name. `cause` is a noun parallel to `basis`, and it
matches the comparison output's `because`. Generated values' `Basis` is already
public in the SDKs, so reusing the word for something that explains rather than
stands in for a comparison would give one public name two meanings. Other names
considered: `from` reads as a preposition and is already a relationship
endpoint; `origin` suggests where a value was written, not what it follows;
`provenance` suggests who produced it and how, as in supply-chain attestations.

`cause` is a `/data/` pointer in the same item to an object of named parts,
shaped like a generated value's basis. Each part is one of:

- an item in the same extraction: `{"item": "<id>"}`, with an optional
  `collection` and an optional `/data/` `path` in that item;
- a fact outside the extraction, as a string, such as the chart `"shop-2.5.3"`.

```json
"propagatedFrom": {
  "chartLabel": {"chart": "shop-2.5.3"},
  "configChecksum": {"config": {"item": "ConfigMap:shop/shop-config"}, "chart": "shop-2.5.3"}
}
```

- A cause holds only its value's own inputs, and all of them. Two values with
  different inputs get separate causes, as above, so a ConfigMap change is never
  blamed for a chart label. The checksum's cause names the chart too, because
  the hashed ConfigMap carries its own `helm.sh/chart` label. A chart bump
  changes that label, which is propagated and so doesn't count as the
  ConfigMap's change. Without the chart part, the checksum would have no changed
  cause and would count.
- A cause has 1 to 16 parts. Part names follow a generated basis's rules.
- A declaration with a `cause` covers only items that carry one. On other items,
  the path compares as ordinary data. This is how the Helm extractor scopes its
  declarations to Helm-rendered objects: plain manifests in the same extraction
  carry no Helm cause. Kinds can't separate them.
- The cause belongs to its value, as a generated basis does. Its own differences
  are reported only through the value's entry, never as separate data
  differences.
- The cause can't be volatile, generated or presentation.

### 3. Comparison

For a matched pair, a path is propagated when both versions declare it, each in
its own extraction and for its own item's kind, with the same `cause` pointer,
and each item carries its cause. If the two versions name different pointers, or
either item lacks its cause, the path compares as ordinary data for that pair.
This keeps a cause path from being skipped on a side where it's ordinary data.
This is 0074's rule, not `volatile`'s either-side rule. The earlier draft of
this proposal used either side. A newer extractor could then demote a fact the
older extraction counted. The cost is one comparison that straddles the change
and counts the difference once.

When a propagated value or its cause differs, including when it's on one side
only, the change lists it in a separate additive `propagated` field:

```json
{"id": "apps/Deployment:shop/api", "collection": "entities", "status": "unchanged",
 "correspondence": "exact", "before": ["apps/Deployment:shop/api"], "after": ["apps/Deployment:shop/api"],
 "propagated": [{"path": "/data/values/spec.template.metadata.annotations[checksum~1config]", "because": ["config"]}]}
```

- `because` lists the cause's parts that changed, in UTF-16 order, as a
  generated value's entry does. An item part changed when its reference changed
  (a different item, collection or path, compared after normalizing defaults).
  Otherwise, a part with a `path` changed only when the value at that path
  differs, and a part without one changed when the referenced item's content
  differs between the two extractions, or it's in only one of them. The Engine
  reads the referenced item from both extractions to decide this. It never
  relies on whether a comparator listed that item, since a comparator may list
  an unchanged item. Helm's `checksum/config` names the whole ConfigMap, with no
  `path`, because Helm hashes the whole rendered template. A checksum that
  switches from ConfigMap A to ConfigMap B names its part, even if neither
  ConfigMap changed. A string part changed when the two sides' strings differ. A
  part present on one side only changed.
- Only ordinary data can explain a difference. When the Engine checks whether a
  referenced item's content changed, it leaves out that item's own propagated
  values and causes, and its presentation fields. An item part whose `path`
  points to a propagated value or into a cause is invalid
  (`cause-is-propagated`). So two values can't explain each other in a circle:
  if A's value names B's and B's names A's, neither part changed, and both
  differences count as ordinary changes.
- An item part must name an item in the same extraction (`unknown-cause-item`),
  and never the item that carries the value (`self-cause`). Its inputs are
  outside the item by definition, and a self-reference would let the value's own
  change explain itself. A value whose input isn't extracted is ordinary data,
  because its own change would be the only sign the input changed. A string part
  records an outside fact by value, so its old and new values show next to the
  difference.
- If the value is the same but a cause part changed, such as a chart string, the
  entry is still listed, with `because`. Skipping the cause path must never hide
  an outside fact's change. The pair stays `unchanged`.
- If the value differs but no cause part changed, nothing visible explains the
  difference. The path then compares as ordinary data for that pair, and the
  pair is `modified`. A propagated difference is never the only sign of a
  change. This catches inputs the cause doesn't cover, such as formatting or a
  redacted value inside a hashed resource.
- Every declaration names a cause, so there's no exception to this check. An
  optional cause was considered, with the extractor vouching for cause-free
  values, and rejected: the Engine couldn't check it. A value whose inputs don't
  fit in a cause's 16 parts, such as a count over many items, stays ordinary
  data for now. Letting one part name a group of inputs is tracked in
  [#1899](https://github.com/githubnext/projections/issues/1899).
- If every difference on a pair is propagated, the pair is `unchanged` and still
  listed. It's not in a change step for that difference. A non-propagated
  difference still makes the pair `modified`, and its propagated entries are
  listed too.
- Additions, removals, renames, splits and merges keep their statuses.
- Comparators can't reclassify a propagated difference, and reversing the inputs
  gives the same judgment.

No dependency graph is traced: the check is one step deep, and a cause must rest
on ordinary data. A chain, where one propagated value is computed from another,
isn't followed. Its second step has no ordinary cause, so it counts as an
ordinary change. If a ConfigMap's content changes, it's Modified on its own
card. The Deployment whose only difference is `checksum/config` is unchanged,
listed, and attributed to that ConfigMap.

### 4. One Engine path, two concepts

The Engine builds one set per pair: the paths whose differences don't count. It
holds presentation fields, propagated paths, and the cause paths of values
propagated on both sides, each tagged with its reason. A cause path joins the
set only when both versions use it as the cause of the same propagated path. A
cause's own differences are reported only through its value's `because`, so they
must never make the pair `modified`. The code that judges content, decides
whether two items have the same content, and checks a comparison's integrity
skips that set once, for both reasons. Then the reason decides what's reported:

- presentation: nothing; the change signal is dropped;
- propagated: an entry in `propagated`, with `because`.

The rerun check skips neither. Two runs at one revision must agree on both.

The API surface stays separate: a separate extraction field, SDK types,
comparison field and renderer helpers for each. A reader never has to ask which
kind a skipped difference was.

### 5. Overlaps

Within one extraction, a propagated path can't overlap a volatile path, a
generated value or its basis, a tolerance input, a presentation field (marked by
the schema or declared) or any propagated declaration's cause, its own included.
A declaration whose cause points to, inside or above its own path is rejected
(`cause-overlap`), as a generated value's basis is; otherwise a value could
explain its own change. Each is rejected with the offending pointer. Two
propagated declarations whose paths overlap, for a collection and kinds they
both cover, are rejected too (`overlapping-propagated`), naming both. A
declaration without `kinds` and one for `resource` both cover resources, for
example. So each propagated value has exactly one declaration and one cause, and
`because` part names are never ambiguous. Across artifacts, the both-sides rule
means only paths both versions declare are skipped.

Matching must not depend on a propagated value. Comparator validation rejects an
identity pass that reads a declared propagated path.

`presentation.versionAttributes` in a definition is a sweep ranking hint. It
doesn't make a propagated difference count, and propagated doesn't change
ranking.

### 6. Canonical bytes

Canonical bytes include the normalized `propagated` declarations and the values
they describe. A changed propagated value changes the extraction's digest even
when it doesn't change an item's status. Extractions without `propagated` keep
their bytes and digest.

### 7. How views show it

- Changes-only views fold propagated-only items into a summary line, such as "5
  resources: chart shop 2.5.2 → 2.5.3", or "api: config checksum, because
  ConfigMap `shop-config` changed".
- Text and agent views list propagated differences under their own heading, each
  with its old value, new value and cause.
- A pair modified for another reason shows its propagated differences apart from
  its real ones.
- Views never use volatile's "differs on every render" wording for a propagated
  value, nor the reverse.
- Folding is presentation, not a comparison group. Groups hold real changes,
  never unchanged items.

The exact visuals, including the label, muted treatment and how a cause is
drawn, return to the owner before anything ships.

### 8. First user: Helm

With `helm` input, `kubernetes-resources` may declare `helm.sh/chart` labels and
pod-template `checksum/*` annotations propagated. Every Helm declaration names a
cause, so it covers only values whose inputs the extractor established:

- A `helm.sh/chart` label gets a cause only when it equals the chart's name and
  version as Helm writes them (`shop-2.5.3`).
- A `checksum/*` annotation gets a cause only when the extractor recomputes it
  from a named resource's rendered text in the same render and gets the same
  value, and that text is fully covered by the cause: the resource's ordinary
  extracted values, plus each outside fact in it, such as the chart when the
  resource carries a `helm.sh/chart` label. A resource with a redacted value,
  such as a ConfigMap's `DB_PASSWORD`, or with content the extractor drops or
  reformats, isn't covered: its checksum gets no cause and stays ordinary. The
  rule above, that a difference with no changed cause part counts, is the safety
  net for anything this check misses. A chart can instead put a literal rollout
  token there, changed on purpose to restart pods. That value matches no input,
  gets no cause, and stays an ordinary change.
- Annotations the extractor treats as sensitive, such as `checksum/secret`, are
  never propagated. This is settled: they keep reading `(sensitive value)`, so
  they never differ. Copying a checksum through would let anyone holding two
  extractions test guesses against a weak secret offline. That includes a
  rollout token under such a name.

The extractor flattens Kubernetes fields into keys in `data.values`, such as
`metadata.labels[helm.sh/chart]`, so it declares each key it finds exactly,
within the 256 limit. Plain manifests read in the same extraction carry no
cause, so the declarations never cover them. `app.kubernetes.io/version` stays
an ordinary change. Helm rendering, trust, and the existing handling of values
that differ on every render are unchanged.

## Future candidates, not declarations

Helm is the only built-in use this design adds. These are possibilities to
investigate later, checked against the decision test. Before declaring any of
them, show the computation is a fixed rule with pinned tools, that its inputs
are named in the same extraction, and that a change with the same inputs would
be a tool bug.

| Value                                                                                                    | Verdict under the test                                             | What would change it                                                     |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Package integrity hashes in lockfiles (npm, Cargo, Go `go.sum`, Python hash pins, Hex, Gradle and Maven) | Ordinary data                                                      | Nothing: a same-version change is news                                   |
| Terraform provider lock hashes                                                                           | Ordinary data                                                      | Nothing: they pin distribution bytes                                     |
| Resolved tarball URLs in lockfiles                                                                       | Ordinary data                                                      | Nothing: a new host or registry is news                                  |
| Flyway and Liquibase migration checksums                                                                 | Ordinary data                                                      | Nothing: a checksum may be the only sign an applied migration was edited |
| Generated clients or reference pages from an OpenAPI or GraphQL schema                                   | Propagated, if the schema is extracted and the generator is pinned | Custom templates or extensions that add meaning                          |
| Generated-code checksums (protobuf, ORMs)                                                                | Propagated, if the source schema is extracted                      | Manual edits to generated files                                          |
| Web bundle content hashes (`[contenthash]`)                                                              | Propagated, if the chunk is extracted                              | Hashes over inputs the extraction doesn't hold                           |
| SBOM digests                                                                                             | Propagated, if the whole SBOM is extracted                         | A digest over a partial SBOM                                             |
| Source-map debug IDs and build IDs                                                                       | Ordinary data until shown otherwise                                | Proof they include no time, host or commit                               |
| Kustomize hashed names, CDK logical IDs                                                                  | Ordinary data: identity (step 0)                                   | Nothing                                                                  |
| CDK and CloudFormation asset hashes                                                                      | Propagated, if the asset is extracted                              | Hashes over unextracted assets                                           |
| Docker image digests for a tag                                                                           | Ordinary data                                                      | Nothing: a tag can move                                                  |
| Argo CD or Flux rendered manifests, Terraform plan metadata, Pulumi outputs                              | Ordinary data until shown otherwise                                | Pinned sources, and proof the metadata restates extracted facts          |
| Bazel and Nix output hashes                                                                              | Ordinary data until shown otherwise                                | Proof the binary's content is extracted                                  |
| Android resource IDs, build numbers, signatures                                                          | Ordinary data                                                      | Nothing: they carry release or trust meaning                             |

The list doesn't declare these paths or commit to supporting these ecosystems.

## Decided and still open

Decided by the owner on December 26:

- The name is "propagated" (see Naming).
- The pointer is named `cause`, parallel to generated values' `basis` (see
  Cause).
- A Helm `checksum/secret` stays `(sensitive value)` and is never propagated.
- Every propagated declaration must name a cause. Group parts, so one part can
  name many inputs, are deferred to
  [#1899](https://github.com/githubnext/projections/issues/1899).

Still open:

- `*` segments in propagated paths, if a later user needs them.
- A schema-level mark, like presentation's, if a schema ever defines a
  propagated field.
- The exact visuals.
- Separately: generated values leaving `volatile` in the wire format, proposed
  in [#1873](https://github.com/githubnext/projections/pull/1873).
