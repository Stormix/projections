# Extractions

An extraction is the snapshot an extractor produces for a single revision. Every
extraction includes `protocolVersion: 0`, a domain `schema`, `entities`, and
`relationships`, along with optional `volatile`, `presentation`,
`missingInputs`, `presence`, and `metadata` fields; `failure` and `warnings` are
reserved for what the extractor protocol carries beside an extraction (see
[failures and warnings](extractors.md#failures-and-warnings)) and are never its
fields. The seven domain schemas are `graph/v0`, `dag/v0`, `treemap/v0`,
`metrics/v0`, `api/v0`, `database/v0`, and `architecture/v0`. Extractor IDs are
just names—they are not an engine-owned catalog or extension boundary.

`missingInputs` records any declared inputs (repository-relative files, folders,
or globs) that do not exist at the examined revision—for instance, an older
commit from before a config file was introduced. The extraction simply describes
the revision without them. The engine requires distinct, nonblank strings of at
most 1024 characters with no NULs, up to 256 entries (`duplicate-missing-input`,
`invalid-missing-input`, `missing-inputs-limit`), sorts them, and drops the
field if the list is empty. Runners surface missing inputs as comparison
notices, and they are included in the extraction's canonical bytes.

`presence` says whether what the projection describes, its subject, exists at
the revision; see [Presence](#presence).

An extraction can also declare `vocabularies`—typed conventions layered on top
of its domain schema, such as `dependency-injection/v0`, `infrastructure/v0`,
and `runtime-policy/v0` over `architecture/v0`, or `scenarios/v0` over
`graph/v0`. The engine rejects unknown vocabularies, vocabularies that don't
apply to the extraction's schema (`unsupported-vocabulary`), and duplicate
entries (`duplicate-vocabulary`). It validates each declared vocabulary's typed
`data` fields just like the schema's own fields, and sorts the list in the
normalized extraction. If an extraction declares no vocabularies, it remains
valid and its `data` stays open. Domain schemas and vocabularies only type the
`data` fields that built-in renderers and comparators inspect; see the
[schema reference](../reference/schemas/README.md) for the full list.

Every entity carries `id`, `kind`, and `label`, plus optional `labelFormat` or
`labelParts` (see [Label formats](#label-formats)), `data`, `previousIds`,
`evidence`, and `confidence` (`authoritative`, `derived`, or `inferred`). Every
relationship carries `id`, `kind`, `from`, and `to`, plus optional `label`,
`labelFormat`, `labelParts`, `data`, `previousIds`, `evidence`, and
`confidence`. An evidence entry has a `kind`, a `source` (such as a file path),
and an optional `location` (`line` and `column`, 1-based). Because the default
comparator ignores evidence, line numbers belong in `evidence` rather than in
`data`—otherwise moving code around in a file would falsely mark an item as
modified.

IDs must be nonempty Unicode strings that are globally unique across both
entities and relationships, and every relationship endpoint must point to an
existing entity. `previousIds` declares identity continuity across renames or
restructures, and never authorizes fuzzy or label-based matching. Multiple items
in the same collection may claim the same previous ID to represent a split, but
a claim can never name a current ID or span across collections. The optional
top-level `correspondence`, which the runner writes when a definition configures
[`correspondence`](definitions.md) and extractors don't, names the claims among
an item's `previousIds` that the projection configured, keyed by item ID:
comparators match them before the item's other claims. Each key must be an item
of the extraction and each claim one of its `previousIds`; like `previousIds`,
it isn't part of the digest.

Domain schemas add structural rules for their item kinds:

- Trees and treemaps must form acyclic forests where each entity has at most one
  incoming parent, and DAGs must be acyclic.
- Treemap leaves require a nonnegative `data.value`; if an internal node
  specifies an explicit weight, that weight is authoritative.
- Metrics require a numeric `data.value` and accept an optional string
  `data.unit`.
- API declarations require string signatures.
- Database columns require a nonempty type and accept optional boolean nullable
  and list flags.
- Timeline events require a finite time and accept an optional nonnegative
  duration.

An `api/v0` declaration can also carry `data.contract`, which captures the
cross-ecosystem facts that compatibility rules inspect (declaration kind,
visibility, modifiers, signatures, supertypes, and so on). The Engine validates
those shared fields, while ecosystem-specific facts live under
`contract.native`. Every contract specifies its kind (`declaration` and the
ecosystem's `term`) and `visibility`, and every signature parameter specifies
`passing` (by `value` unless by reference); any omitted boolean is treated as
false. The extraction's `metadata.ecosystem` (`dotnet`, `typescript`, `rust`, or
`go`) selects which rule set runs. Using those facts, the `api-compatibility`
comparator classifies each change as `breaking`, `additive`, `compatible`, or
`unknown` under the comparison's `metadata.compatibility` (see
[API compatibility](../models/api-compatibility.md)).

`architecture/v0` imposes no extra constraints on kinds on its own, leaving room
for domain vocabularies:

- Dependency-injection containers use the shared `service`, `registration`, and
  `implementation` vocabulary described in
  [one model for dependency injection](../models/dependency-injection-model.md),
  produced by the `dotnet-di`, `nestjs-di`, and `spring-di` extractors and read
  by the `dependency-injection` renderer.
- Infrastructure uses the `resource`, `data-source`, `module`, and
  `resource-group` vocabulary along with the planned `action` field described in
  [one model for infrastructure](../models/infrastructure-model.md), produced by
  the `terraform-infrastructure`, `terraform-modules`, `kubernetes-resources`
  and `azure-what-if` extractors and read by the graph renderer's
  `infrastructure` presentation.
- Runtime security policies use the `policy`, `probe`, `hook`, `selector`, and
  `subject` vocabulary described in
  [one model for runtime security policies](../models/runtime-policy-model.md),
  produced by the `tetragon-policies` extractor.
- Agentic workflows use the `workflow` and `group` vocabulary described in
  [one model for agentic workflows](../models/agentic-workflow-model.md),
  produced by the `github-agentic-workflows` extractor.
- Aspire app models name the `references`, `waits-for` and `parent`
  relationships between an AppHost's resources, with a label for each, in
  [one model for Aspire app models](../models/aspire-model.md), produced by the
  `aspire-app-model` extractor.
- Renderer fixture scenarios use the `scenarios` and `scenario` vocabulary
  described in [one model for renderer scenarios](../models/scenarios-model.md),
  produced by the `renderer-scenarios` extractor and read by the `gallery`
  renderer.

The Engine strictly rejects invalid Unicode, duplicate JSON object keys,
nonfinite numbers, and integers outside the JavaScript safe-integer range,
without normalizing Unicode text. Extractions are bounded to 250,000 entities,
500,000 relationships, 50 JSON nesting levels, and 128 MiB; the runner holds
each to its definition's limits, 50,000 entities and 64 MiB by default (see
[extraction size](../runner/execution.md#extraction-size)). Unsupported versions
and unknown fields are rejected outright rather than silently dropped—any custom
extension belongs in explicit `data` or `metadata` objects.

## Exact numbers

Documents hold numbers past that range (`int64` bounds, `BIGINT` defaults,
`1e308` sentinels), and JavaScript, where every host and renderer reads
extractions, would round them. So an extraction writes such a number as an exact
number: an object with the one key `exactNumber`, whose value is the number's
canonical text.

```json
{"maximum": {"exactNumber": "9223372036854775807"}, "default": {"exactNumber": "1e+308"}}
```

- **When.** Only for a number the Engine rejects: an integer outside ±(2^53 −
  1), or an integer-valued double of that magnitude. A number in range is always
  a plain JSON number, so an extraction that holds none is written exactly as
  before.
- **Canonical text.** A function of the value and its numeric type, never of how
  the source spelled it, so the same number is always the same string, and an
  integer and a double never share one. An integer is its exact decimal digits,
  with `-` when negative and no `+`, leading zeros or exponent
  (`"-9223372036854775808"`). A double is its shortest round-trip digits
  ([RFC 8785](https://www.rfc-editor.org/rfc/rfc8785#section-3.2.2.3)), always
  in exponent form, as ECMAScript's `Number#toExponential()` writes it
  (`"1e+308"`, `"9.223372036854776e+18"`), which JavaScript's `Number()` reads
  back exactly. So the double 2^63 (`"9.223372036854776e+18"`) and the integer
  9223372036854776000 (`"9223372036854776000"`) differ. The text matches the
  extraction schema's `$defs/exactNumber`.
- **Who writes it.** Each extractor SDK's output writer converts the numbers an
  extractor holds as it writes the extraction, so extractors never build the
  form themselves. A writer keeps what it's given: an integer already read into
  a double has lost its digits, so exactness needs exact readers too. The Rust,
  TypeScript, Python, Go, .NET, Java and Elixir SDKs' writers do; the PHP SDK's
  doesn't yet. Without such a writer, an extractor writes the form itself.
- **Comparison.** Because the text is canonical, the Engine's structural
  comparison is exact: two exact numbers are equal exactly when their numbers
  and numeric types are, and a value that crosses the range between revisions is
  a number on one side and an exact number on the other, so it's modified. The
  Engine doesn't interpret the form. It's an object like any other, and an
  extractor that writes the bare number still gets `unsafe-integer`, whose
  message names this form.
- **Reading.** The renderer SDK reads it: `isExactNumber`, `valueText` (a
  number's exact text, a JSON number's or an exact number's), `numberValue` (its
  nearest double, for sorting and scales, never for showing) and
  `unescapeReserved` (a real object escaped because it looks like a form, as its
  document wrote it). The kit's `formatValue`, `valueLiteral` and `formatChange`
  write an exact number as its bare number, its value components (`ValueChange`,
  `Fact`, `Field` and the rest) draw one passed straight from the data as its
  exact text
  ([renderer kit guide](../guides/renderer-kit-type.md#exact-numbers)), and the
  built-in renderers and the CLI's brief show it exactly. A renderer that
  doesn't read the form shows the object, which is visible rather than wrong.

See [exact numbers](../design/proposals/exact-numbers.md) for the design.

## Reserved forms

A reserved form is a value the protocol reserves inside an extraction's
free-form data: an item's `data` and the extraction's `metadata`. It's a
single-key object whose key is one of the reserved names below, and it may
appear anywhere in that data. An object with a reserved name and any other key
is ordinary data. This list is the only place a name is reserved
([0064](../../.decisions/0064-reserved-forms-only-in-written-data.md)).

<!-- prettier-ignore -->
| Name | Value | Form |
|---|---|---|
| `exactNumber` | A string: a number's canonical text | [Exact numbers](#exact-numbers) |

Free-form data holds whatever a document says, so it can hold a real object that
looks like a reserved form. Such an object is escaped: a single-key object whose
key is a reserved name preceded by zero or more `~` gets one more `~`, whatever
its value. A real `{"exactNumber": "12"}` is written `{"~exactNumber": "12"}`,
and a real `{"~exactNumber": 5}` is written `{"~~exactNumber": 5}`. Readers that
interpret reserved forms strip exactly one `~`. Escaping is reversible, touches
only objects of exactly that shape, and never fails.

- Each extractor SDK's output writer that writes exact numbers (the Rust,
  TypeScript, Python, Go, .NET, Java and Elixir SDKs') escapes as it writes,
  before it writes its own reserved forms, so no extractor or builder escapes
  for itself.
- Each extractor SDK's request reader (the Rust, TypeScript, Python, Go, .NET,
  Java and Elixir SDKs'; not yet PHP's) reads back what a writer wrote in a
  generated value the generation store replays: each exact number becomes the
  language's exact number type and each escaped key loses one `~`. So writing a
  replayed value again gives what a writer stored (a writer never tags a number
  within the safe range, so a stored `{"exactNumber": "12"}` is read, and
  written again, as `12`). A single-key `exactNumber` object whose text isn't
  canonical (`"n/a"`, `"007"`, `"1E+20"`) holds no exact number: it's read as an
  ordinary object, which writing again escapes.
- `data` and `metadata` themselves are never forms or escaped; the values inside
  them are, however deep.
- The Engine reads paths literally: a volatile `path`, a tolerance's `spread` or
  a generated value's `basis` aimed at a real `exactNumber` key names the key as
  written, `/data/value/~0exactNumber` (RFC 6901 spells `~` as `~0`), and a
  basis whose only part is named `exactNumber` is escaped like any such object,
  which isn't a part name, so give it another name or a second part.
- From this release, a single-key `exactNumber` object is a tag; a literal one
  written by an older release is read as a tag. The Engine escapes and
  interprets nothing, so extractions and their digests are as their writers
  wrote them.

A definition's `inputs` and a comparator's options have no writer (people write
them), so they hold no reserved forms and are read literally.

## Label formats

A label is either code (an identifier, a path, a route, or a package ID) or text
(words people wrote, such as a display name, a task name, or a schedule).
Renderers set code in the code font and text in the UI font. They never guess
which one a label is from its words, so the extractor, which knows, declares it:

- `labelFormat` (`code` or `text`) says what the whole label is.
- `labelParts` is the label as runs, in order, for a label that mixes the two.
  Each run is `{text, format}` with nonempty `text`. A route such as
  `GET /users` is
  `[{"text": "GET ", "format": "text"}, {"text": "/users", "format": "code"}]`.

The runs' texts must join exactly to `label`, character for character. Spaces
belong to a run, and the parts never trim, add, or reorder text. The engine
rejects runs that don't join to the label with `invalid-label-parts` at
`/entities/N/labelParts` and names both strings. For example,
`The runs' texts join to "GET/users", not the label "GET /users"`. It also
rejects an empty list, an empty run, `labelParts` on a relationship without a
`label` (`invalid-label-parts`), and a format other than `code` or `text`
(`invalid-label-format`). JSON Schema can't compare strings, so the published
schema checks the shape of the runs, and only the engine checks the join.

A vocabulary can declare the format of every label of a kind (see
[vocabularies](../guides/schemas.md#extraction-schema)), so its extractors don't
repeat it on each item. A renderer resolves a label's format in this order:

1. `labelParts`, when the item has them.
2. `labelFormat`, when the item has it.
3. The format a vocabulary the extraction declares gives the item's kind.
4. `code`.

An undeclared label is therefore set in the code font as written. A label's
format is presentation, not content. Comparisons ignore `labelFormat` and
`labelParts`, so a change of format alone never makes an item modified, and the
canonical bytes exclude them.

## Presence

An extraction's subject is what its projection describes: a workflow file, a
package manifest, a set of schema files. `presence` reports whether it exists at
the examined revision:

- `present`: it exists, though it may be empty. Zero items means "present and
  empty".
- `absent`: it doesn't. For example, the revision predates the workflow. An
  absent extraction has no entities or relationships, and its `missingInputs`
  names what is missing, so a host can say what isn't there.
- Omitted: not reported. That means unknown, never present.

```json
{
  "protocolVersion": 0,
  "schema": "dag/v0",
  "presence": "absent",
  "entities": [],
  "relationships": [],
  "missingInputs": [".github/workflows/release.yml"],
  "metadata": {"workflow": ".github/workflows/release.yml"}
}
```

The engine rejects any other value (`invalid-presence`), an absent extraction
with items (`absent-with-items`), and one whose `missingInputs` is empty or
omitted (`absent-without-missing-input`). It keeps `presence` as written, either
value, and includes it in the canonical bytes. An extraction that omits it keeps
the bytes and digest it had before the field existed. When reruns report
different presence, the extractor isn't deterministic: `vary` reports
`/presence` as a difference beyond tolerance.

Presence is separate from the other states an extraction can be in. A missing
auxiliary input, one whose absence leaves the subject in place, is recorded in
`missingInputs` with the subject still `present`. A subject that exists but
can't be read fails the extraction, as before, rather than reporting it absent.
An extractor that describes the whole repository or project always has its
subject: include globs that match nothing select nothing, so the extraction is
present and empty.

Extractors set `presence` through the SDK helpers: `subject_exists` and
`subject_matches` in Rust, `request.subjectExists()` and
`request.subjectMatches()` in Node, `request.subject_exists()` and
`request.subject_matches()` in Python. Each records an anchor of the subject.
The extraction is `absent` when none of the anchors checked exists, and
`present` otherwise. When it's absent, the anchors checked are added to
`missingInputs`. When one exists, those checked beside it, such as a fallback
location, aren't missing, so they aren't added (see
[extractors](extractors.md#an-absent-subject)).

A pair of extractions has one presence state, which the engine derives
(`engine.presence(before, after)`, the `presence` operation) and
`presenceChange` in `@githubnext/projections-schemas` mirrors without the
engine. The shared conformance corpus holds both to the same answers. Each side
is `present` or `absent` as reported. A side that omits `presence` is `unknown`
unless it can be inferred: `present` when it has items, which an absent
extraction can't have, or `absent` when it has none and names missing inputs.
That second rule is the legacy heuristic, and it misreads a present, empty
subject that lacks only an auxiliary input. The pair's `change` is `added`
(absent, then present), `removed` (present, then absent), `absent` (absent on
both sides), `present` (present on both sides), or `unknown` when either side
is. `inferred` is true when either side's presence was inferred. Comparisons
stay item-level: a subject that's added still shows every item as added.

Consumers read the pair's presence rather than counting those items. Hosts'
summary bars, the text view's summary and PNG snapshots lead with "Added in this
change" or "Removed in this change" and count the items of the side that has the
subject, without `+N` or `−N` changes (see
[the summary bar](../guides/host-ui.md#the-summary-bar)).
`projections explore --sweep` marks such a change, and one where the subject is
absent on both sides, with the cell's `presence`, and doesn't judge it (see
[`explore`](../runner/commands.md)). `projections check` says that the
projection describes nothing when its subject is absent at the checked revision.
Each reads the reported `presence` and falls back to the inference only for an
extraction that omits it.

Built-in extractors write `presence` on every extraction, both values, so their
digests changed once when they started. A built-in that describes the whole
repository (`code-statistics`, `repository-map`, `terraform-modules`,
`renderer-scenarios`) or a command's output (`command-output`) is always
`present`. One that discovers its files when its inputs don't name them
(`prisma-schema`, `jpa-schema`, `rails-routes`, `rails-schema`,
`phoenix-routes`, `ecto-schema`, `laravel-routes`, `laravel-schema`,
`nestjs-routes`, `go-orm-schema`, `sql-schema`, `drizzle-schema`,
`django-migrations`, `nuget-dependencies`, `xcode-modules`, `tetragon-policies`,
`github-agentic-workflows`, `aspire-app-model`) is `absent` when it discovers
none, and names the globs it looked for in `missingInputs`. In `extraction/v1`,
`presence` will be required, and the inference will go away.

## Volatile data

Extractions behave much like test results: determinism is the goal, but some
measurements—such as timings, sample counts, or measured means—naturally
fluctuate between runs on the same revision. Rather than blocking those
projections, an extraction can declare up to 256 volatile paths in `volatile`:

```json
"volatile": [
  {"collection": "entities", "kinds": ["test"], "path": "/data/durationMs", "tolerance": {"absolute": 50, "relative": 0.2}},
  {"collection": "relationships", "path": "/data/samples/*/count"},
  {"kinds": ["benchmark"], "path": "/data/meanMs", "tolerance": {"spread": "/data/stdevMs", "factor": 2}}
]
```

- `path` is a JSON pointer that must begin with `/data/`. IDs, kinds, labels,
  and relationship endpoints can never be volatile, so identity and matching
  stay unaffected. Standard RFC 6901 escapes (`~0`, `~1`) apply, and a `*`
  segment matches any object key or array index (meaning a literal `*` key
  cannot be addressed). A declaration covers only the value at that path, not
  the surrounding structure like an array growing or a sibling key appearing.
- `collection` is `entities` (the default) or `relationships`, and `kinds` is an
  optional nonempty list of unique kinds that narrows which items the rule
  applies to (when omitted, it applies to every kind).
- `tolerance` is optional. If you omit it, any difference at that
  path—regardless of JSON type, including presence on only one side—counts as
  expected variation. When present, `tolerance` applies to numbers only and must
  declare at least one bound, each a finite number ≥ 0:

  | Bound                               | Within when `\|after − before\|` ≤           |
  | ----------------------------------- | -------------------------------------------- |
  | `absolute`                          | `absolute`                                   |
  | `relative`                          | `relative × max(\|before\|, \|after\|)`      |
  | `spread` (with `factor`, default 1) | `factor × √(spread_before² + spread_after²)` |

  A difference is within tolerance whenever **any** declared bound holds—in
  other words, `≤ max(...)` of the bounds that can be evaluated. `spread` is a
  `/data/` pointer into the same item naming a spread recorded by the extractor
  (such as a standard deviation), and combines both runs' spreads via root sum
  of squares. A `spread` pointer may only use `*` segments that also appear in
  `path`: its first `*` takes the key matched by the path's first `*`, and so on
  (for example, `/data/benchmarks/*/meanMs` paired with
  `/data/benchmarks/*/stdevMs`). If the spread is missing on either side or is
  not a finite nonnegative number, that bound cannot be satisfied; if no other
  bound holds, the difference is reported as beyond tolerance with a `reason`.
  Whenever a tolerance is set, a non-number on either side, a type change, or a
  value present on only one side is beyond tolerance. All arithmetic uses IEEE
  754 double precision.

The engine rejects invalid pointers or pointers outside `/data/`
(`invalid-volatile-path`), invalid or empty tolerances or a `factor` without
`spread` (`invalid-tolerance`), duplicate kinds (`duplicate-kind`), duplicate
declarations sharing the same collection, kinds, and path
(`duplicate-volatile`), and more than 256 declarations (`volatile-limit`),
reporting paths like `/volatile/0/path`. In the normalized extraction, each
declaration explicitly includes its `collection`, sorts its `kinds`, and is
sorted by collection, path, and kinds; an empty list is dropped.

When comparing a matched pair, both sides' declarations apply, each filtered by
its own item's kind. If multiple declarations match the same concrete path, the
tighter bound wins bound by bound so variation never hides more than either side
permits: no tolerance is the loosest; between two tolerances, the smaller
`absolute` wins, the smaller `relative` wins, and every `spread` from both sides
applies (using the smaller `factor` when both name the same spread), while any
bound declared on only one side does not apply. This combination is symmetric—it
never depends on which side or declaration stated what, so reversing a
comparison produces the exact same judgment for every value. A pair's varied
paths are all concrete paths matched by a declaration on either item whose
values differ, sorted by UTF-16 code units. The pair's content is considered
equal modulo variation when nothing differs outside those paths and every varied
path is within tolerance.

Comparators remain deterministic because the engine's `volatility` module is the
single source of truth shared by the default comparator, rules comparators,
comparison validation, and the `vary` operation. Official results are always
what CI publishes.

### Generated values

A declaration with `"generated": true` and a `basis` marks a **generated
value**—something an extractor produced from an identifiable input, such as an
LLM-written summary. Instead of comparing wording, Projections judges a
generated value strictly by its basis (see
[design](../design/generated-values.md)):

```json
{"kinds": ["class"], "path": "/data/summary", "generated": true, "basis": "/data/summaryBasis"}
```

- `basis` is required when `generated` is set (`true` is its only valid value)
  and disallowed otherwise (`invalid-generated`). It is a `/data/` pointer into
  the same item following the same `*` matching rule as `spread`
  (`invalid-volatile-path`). A generated declaration cannot also specify
  `tolerance` (`invalid-tolerance`), because the basis serves as its tolerance.
- A basis cannot itself be volatile: no declaration with an overlapping
  collection and kinds may point to, inside, or above the basis path, including
  the generated declaration's own path (`volatile-basis`, reported at
  `/volatile/N/basis`).
- On every item matched by a generated declaration, the basis must be an object
  with 1 to 16 parts. Each part name starts with a letter followed by up to 63
  letters, digits, `_`, or `-`, and each value is a nonempty string of at most
  256 UTF-8 bytes (`invalid-basis`)—typically a `sha256:` hash or a verbatim
  model ID. An item must have a basis if and only if it has the generated value
  (`missing-basis` at the value, `orphan-basis` at the basis).
- For a matched pair, equal bases make any difference in the generated value
  within tolerance (`{path, within: true, generated: true}`). If the bases
  differ—even if the generated text happens to match—the value is beyond
  tolerance and lists the differing basis parts (including parts present on only
  one side) in UTF-16 order under `because`. If the value exists on only one
  side, it is beyond tolerance with a `reason` (`Generated only before` or
  `Generated only after`). The basis path belongs to its value, so basis
  differences are reported exclusively through the value's entry and never as
  separate data differences or varied paths.
- When multiple declarations match one concrete path, a generated declaration is
  tighter than any non-generated one. If multiple generated declarations with
  different basis pointers apply, every basis counts: the value is beyond
  tolerance if any of them differs, and `because` lists the differing parts from
  all of them.

Normalized declarations preserve `generated` and `basis`, while extractions
without them keep identical bytes and digests. The **basis digest** is `sha256:`
followed by the lowercase hex SHA-256 of the basis's RFC 8785 canonical JSON;
paired with the declaration's `path`, it keys the runner's
[generation store](../runner/caches.md#generation-store).

## Presentation data

Some of what people need to see of an item is best said in its ecosystem's own
idiom, such as a declaration as its language writes it, which would be
exhausting to model as structured data. An extractor may supply such a value
specifically for presentation: renderers show it as it is, and the item's
structured fields stay what a comparison judges. A difference in such a field on
a matched pair is never a change on its own, whether both versions have it or
only one does ([decision 0074](../../.decisions/0074-presentation-data.md)).
Factual content belongs in the structured fields; presentation is for how the
ecosystem says it. The line isn't sharp, since an idiom can carry nuance the
structured fields don't, so put facts in structured fields and keep presentation
for display concerns; when unsure, model it as structured data. It names a whole
top-level `data` field, never a path inside one, and it is declared by whoever
owns the field:

- **A schema** marks the fields it defines with `presentation: true` in its data
  rules. The mark applies to every extraction of that schema (and, for a
  vocabulary's rule, every extraction declaring the vocabulary), so no extractor
  restates it.
- **An extraction** declares the fields it owns in a top-level `presentation`
  list of up to 256 entries:

```json
"presentation": [
  {"field": "display", "kinds": ["service"], "collection": "entities"}
]
```

- `field` is one top-level `data` key. `kinds` (nonempty, unique, every kind
  when omitted) and `collection` (`entities` by default) scope it as they do a
  volatile declaration.
- A field counts as presentation for a matched pair only when it is for both
  versions, each marked by the schema or declared by its own extraction, so one
  side can't turn the other's facts into presentation. A field one side declares
  and the other doesn't, or a marked field on an item whose kind changed to one
  the mark doesn't cover, compares like any data.
- An extraction can't declare a field that any data rule of its schema defines
  for those kinds, in any vocabulary (`presentation-schema-field`): the schema
  decides what its fields mean.
- A presentation field is never volatile. The engine rejects a declaration whose
  field a volatile path, generated value's basis, or tolerance's spread
  addresses (its first segment is the field or `*`) for an overlapping
  collection and kinds (`presentation-volatile` at `/presentation/N/field`), and
  a volatile declaration addressing a field the schema marks, by its own rules
  or those of a vocabulary the extraction declares (`presentation-volatile` at
  `/volatile`).
- Duplicate declarations (`duplicate-presentation`), unknown keys, and more than
  256 declarations (`presentation-limit`) are rejected. Normalized declarations
  always include `collection`, sort their kinds, and are ordered by collection,
  field, then kinds.

Presentation values are still data. They are validated against the schema's
rules and included in the extraction's canonical bytes and digest, and a rerun
check compares them like any other field: a printer that formats differently
across two runs at one revision is not reproducible. A comparison leaves a pair
whose only differences are presentation out of `changes`, and a pair listed for
other reasons is `modified` only when something else differs. Renderers read
presentation values freely and leave them out of their lists of changed fields
(`presentationFields` in `@githubnext/projections-schemas` and the renderer
SDK).

## Canonical bytes

Canonical bytes are produced by sorting `entities` and `relationships` by UTF-16
code-unit ID order and serializing with RFC 8785 JSON canonicalization. Omitted
item `data` becomes `{}`. Evidence, previous IDs, label formats (`labelFormat`
and `labelParts`), and extraction metadata are excluded, while kind, label,
data, confidence, relationship endpoints, IDs, normalized `volatile` and
`presentation` declarations, `missingInputs`, and `presence` (when written) are
included. Because volatile values are still ordinary data, two runs that differ
within tolerance produce different digests. Negative zero canonicalizes to zero,
and object keys and numeric formatting follow RFC 8785 rather than locale
sorting or host insertion order. The extraction digest is the lowercase SHA-256
of these UTF-8 bytes.
