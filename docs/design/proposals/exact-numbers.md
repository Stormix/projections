# Exact numbers

Status: **approved**, 2026-12-23. Every question it raised is
[decided](#decisions): a tagged `{"exactNumber": "…"}`, canonical text in RFC
8785's form, and collisions escaped with `~`, which is the general rule for
every reserved form
([0064](../../../.decisions/0064-reserved-forms-only-in-written-data.md), which
supersedes
[0059](../../../.decisions/0059-reserved-forms-escape-with-tilde.md)).
Implementation follows the [work breakdown](#work-breakdown).

An extraction fails whenever a document holds a number past JavaScript's
safe-integer range, and it fails on every revision. This page records one
central fix, so that no extractor in any SDK can fail this way again.

## The problem

The Engine rejects integers outside ±(2^53 − 1), and integer-valued floats such
as `1e308`, with `unsafe-integer`
([extractions contract](../../contracts/extractions.md),
`packages/engine/src/parse/json.rs`, `packages/engine/tests/json.rs`). The
extraction schema says the same: `$defs/number` is ±`Number.MAX_SAFE_INTEGER`
(`packages/schemas/src/typebox/extraction.ts`). The rule is right. Every host
and renderer reads extractions in JavaScript, where `9223372036854775807` and
`9223372036854775806` are the same double. But the documents extractors read are
full of these numbers: `int64` bounds, `BIGINT` defaults, `1e308` sentinels. One
such value fails the whole extraction.

<!-- prettier-ignore -->
| Report | Extractor | Value | Fix |
|---|---|---|---|
| [#499](https://github.com/githubnext/projections/pull/499) | `openapi-spec` | netbox's `int64` bounds | Merged, inside the `openapi` library only |
| [#1727](https://github.com/githubnext/projections/pull/1727) | `kubernetes-resources` | CRD `maximum: 9223372036854775000` | Open |
| [#1781](https://github.com/githubnext/projections/issues/1781) | `django-migrations` | `FloatField(default=1e308)`, `BigIntegerField(default=9223372036854775807)` | Open |

#1727 moves #499's exact reading into the Rust SDK as
`projections_extractor_sdk::numbers` and applies a new `numbers::for_engine` in
the SDK's `extraction()` builder, writing each out-of-range number as a string
of its digits. But `extraction()` is one builder among several:
`database_extraction()`, `exported()` and at least ten extractors that write the
envelope by hand bypass it. django-migrations is one of them. Its
`build/values.rs` parses the literal as `i64`, then `f64`, and emits it as is,
so #1727 wouldn't fix #1781. A fix in a builder covers only the paths someone
remembered.

## Settled decisions this touches

- [0004](../../../.decisions/0004-one-engine.md) one Engine, and
  [0005](../../../.decisions/0005-separate-layers.md) separate layers: the
  Engine stays strict, interprets no reserved form and doesn't escape or
  unescape. Conversion is collection's job.
- [0012](../../../.decisions/0012-additive-schemas.md) additive schemas: the
  tagged form is already valid under `$defs/json`. Naming it narrows nothing.
- [0043](../../../.decisions/0043-public-api-fidelity.md) a change is never
  silently invisible. This is why plain strings are rejected below. Its "readers
  first" order is reused in the [work breakdown](#work-breakdown).
- [0009](../../../.decisions/0009-public-sdks-for-first-party.md),
  [0021](../../../.decisions/0021-built-ins-from-public-parts.md) and
  [0035](../../../.decisions/0035-sdk-functions-for-built-ins.md): the fix lives
  in the five public SDKs, and built-ins get it the same way any extractor does.
  A new SDK concept needs the owner's sign-off (0035), which this one has.
- [0048](../../../.decisions/0048-deprecation-optional-before-1-0.md): bundled
  extractors are versioned, and their changed output is attributed to the
  version ([migration](#migration)).
- [0011](../../../.decisions/0011-debt-only-steps-down.md): the shared fixture's
  gaps can only shrink.
- [0017](../../../.decisions/0017-correctness-over-zero-setup.md): exactness
  over convenience.
- [0064](../../../.decisions/0064-reserved-forms-only-in-written-data.md):
  reserved forms appear only in written free-form data (`data` and `metadata`)
  as single-key objects, a real object that collides with one is escaped with
  `~`, and `inputs` and options are read literally. It supersedes
  [0059](../../../.decisions/0059-reserved-forms-escape-with-tilde.md), decided
  for this proposal, which also put forms in `inputs` and options. Binding on
  every later reserved form.

## Prior art

- **RFC 8259 §6** warns that numbers beyond IEEE 754 double precision don't
  interoperate. **I-JSON (RFC 7493 §2.2)** recommends that a protocol needing
  exact integers beyond ±(2^53 − 1) encode them as strings.
- **Protocol Buffers' JSON mapping** always writes `int64`/`uint64` as a string,
  so the field keeps one type for every value.
- **Twitter's API** shipped `id_str` beside `id` after JavaScript clients
  rounded IDs.
- **MongoDB Extended JSON** tags values: `{"$numberLong": "…"}`,
  `{"$numberDouble": "…"}`. It's the closest precedent for a tagged object.
- **OpenAPI** `format: int64` is the source of most of these values.
- **RFC 8785 (JCS)** gives a canonical text for doubles (ECMAScript's).

## Options

**(a) Fail with an authored error.** Each extractor detects the value and fails
in its own words
([0034](../../../.decisions/0034-failure-summaries-are-the-sdks-words.md)). The
message gets better, but the extraction still fails on every revision. It is
what we have today.

**(b) Plain digit strings, #1727 as is.** Simple, and I-JSON's advice. But it's
ambiguous. The number `9223372036854775807` and the string
`"9223372036854775807"` are written identically, so a default that changes from
one to the other compares as unchanged, and renderers can't tell a number from
text. That's the silent, invisible change 0043 rules out. It also changes the
field's type only for some values, unlike protobuf's mapping.

**(c) A tagged object, only for out-of-range numbers.**
`{"exactNumber": "9223372036854775807"}`. It's unambiguous, and comparison stays
exact. Every in-range number, which is nearly all of them, stays a JSON number,
so the extractions that work today are unchanged. The cost is in readers, which
need to recognize it ([renderers](#renderers-and-the-kit)).

**(d) Arbitrary precision in the Engine.** The Engine would accept the number,
and then every JavaScript host, renderer and `JSON.parse` would round it
silently. The rule exists so that what the Engine accepts is what every reader
sees. Making all readers parse losslessly is a far larger change than (c), and
it can never be checked for a third-party renderer.

Where to convert matters as much as the form. Builders are why #1781 happened.
The runner could rewrite stdout before the Engine reads it, which also catches
extractors that use no SDK. But then the extractor's own tests and goldens,
which call the SDK in process, would differ from production, and the contract
would live in two places. Each SDK's one output writer is the narrowest place
that sees every extraction, tests included.

## Recommendation

Option (c), converted in each SDK's single output writer and held there by one
shared conformance case. The Engine stays strict. An extractor that uses no SDK
still gets `unsafe-integer`, with a message that names the tagged form.

## Contract and schema

- **The form.** An exact number is an object with exactly one key,
  `exactNumber`, whose value is the number's [canonical text](#canonical-text).
  Writers use it only for numbers the Engine rejects. A number in range is
  always a plain JSON number.
- **Schema.** Add `$defs/exactNumber`
  (`{"type":"object","required":["exactNumber"],"additionalProperties":false,"properties":{"exactNumber":{"type":"string","pattern":"^-?(0|[1-9][0-9]*)$|^-?[1-9](\\.[0-9]*[1-9])?e[+-][0-9]+$"}}}`)
  and list it in `$defs/json`'s `anyOf`. The object is already valid there, so
  this documents and types it without accepting anything new (0012).
  TypeScript's `Json` (`packages/schemas/src/constants.ts`) gains `ExactNumber`.
- **Contract.** A short section in
  [extractions](../../contracts/extractions.md), after the paragraph with the
  `unsafe-integer` rule, covers the form, the canonical text, and the fact that
  writers produce it so extractors never do.
- **Reserved forms.** A new "Reserved forms" section of the extractions contract
  is the one list of reserved names, each with its value, starting with
  `exactNumber`. It states 0064's rule: a reserved form is a single-key object
  whose key is a listed name, it may appear anywhere in written free-form data
  (an item's `data` and an extraction's `metadata`), and a real single-key
  object whose key is `~*` plus a listed name is escaped by one more `~`,
  whatever its value. A definition's `inputs` and a comparator's options have no
  writer, so they hold no forms and are read literally: nothing escapes or
  unescapes them. A future form is added to that list and nowhere else.
- **Older releases.** We're pre-1.0, so from this release a single-key
  `exactNumber` object is a tag, including a literal one an older release wrote;
  none is known.
- **Domain schemas audited.** Only counts, sizes and ordinals are typed as
  numbers in `packages/schemas/schemas/**`: `metrics` and `treemap` `value`,
  `scenarios` `version`, and the vocabularies' `ordinal`. None can legitimately
  pass 2^53, so they stay `$defs/number`. The risky values (column defaults,
  schema bounds, CRD and Helm values) are untyped `data`.

## Canonical text

The tag's text is a function of the value and its numeric type, never of how the
source spelled it, so the same number is always the same string, and an integer
and a double never share one:

- **An integer type** (`i64`, `u64`, `bigint`, Python `int`, `*big.Int`,
  `BigInteger`): its exact decimal digits, with `-` when negative, no `+`, no
  leading zeros and never an exponent. For example `"9223372036854775807"` or
  `"-9223372036854775808"`.
- **A double** (only integer-valued ones of magnitude 2^53 or more get here):
  RFC 8785's shortest round-trip digits, always in exponent form, which is
  ECMAScript's `Number#toExponential()`: `"1e+308"`, `"9.223372036854776e+18"`.
  JavaScript's `Number()` reads each back exactly.

So the double 2^63 (`"9.223372036854776e+18"`) and the integer
9223372036854776000 (`"9223372036854776000"`) differ, as they should. The
integer 10^21 (`"1000000000000000000000"`) and the double `1e21` (`"1e+21"`)
also differ: the type changed. RFC 8785 alone writes doubles below 1e21 as plain
digits, which would collide with an integer's. Each SDK has a shortest
round-trip formatter (ryu, `repr`, `strconv` `-1`, .NET's `"R"`, JavaScript
itself). Only the layout rule needs to be written. An integer read into a double
has already lost its digits: `9223372036854775807` read as a double is written
`"9223372036854776000"`. Exactness needs exact readers too. The writer keeps
whatever the extractor holds.

## Writers and the shared fixture

<!-- prettier-ignore -->
| SDK | Writer | Native values it converts |
|---|---|---|
| Rust | `Context::finish` (`sdk/src/context.rs`), which `serve` (`entry.rs`) and `testing::extract` both call | `i64`, `u64`, `f64`, and integers past 64 bits from `numbers::parse` |
| TypeScript | `result()` (`packages/sdk/src/extractor/result.ts`), which today throws on a `bigint` | `number`, `bigint` |
| Python | `result()` and `_json` (`packages/cli/python/projections/__init__.py`) | `int`, `float` |
| Go | `Write` (`sdk-go/extractor/extraction.go`), which `Result` calls | `int64`, `uint64`, `float64`, `json.Number`, `*big.Int` |
| .NET | `Request.Write` (`Protocol/Request.Output.cs`) | `long`, `ulong`, `double`, `BigInteger`, `Int128`, raw `JsonNode` numbers |

Every built-in reaches one of these: Rust built-ins through `serve`
(`packages/cli/src/extract.rs`), and the bundled .NET ones through
`Request.Write`. Readers that keep exact values are a separate, smaller step:
#1727's `numbers::parse` for Rust, `JSON.parse` source-text access for
TypeScript, and `UseNumber` in Go, which the Go SDK already uses.

Rust's reader can't keep #1727's representation as is. `numbers::parse` writes
an integer past 64 bits as a string starting with U+E000, and a document's real
string with the same text is then the same value, which the writer would turn
into a tag. Object-key escaping can't protect a string. So the reader also
escapes the real strings: one that starts with U+E000 gains a second one, and
the writer removes it. A string that starts with exactly one U+E000 followed by
digits is then only ever a number.

**The fixture.** New `protocol` cases in
`packages/schemas/fixtures/sdk/protocol.json`, run for all five SDKs by
`npm run tools -- test sdk-conformance`. A case's `result` names values to build
natively, as `[type, text]` (`["int64", "9223372036854775807"]`,
`["uint64", "18446744073709551615"]`, `["int64", "9007199254740992"]`,
`["double", "1e308"]`, `["double", "-1e308"]`,
`["integer", "340282366920938463463374607431768211455"]`, `["double", "1.5"]`,
and the mixed pairs `["double", "9223372036854775808"]` with
`["integer", "9223372036854776000"]`, and `["integer", "1e21"]` with
`["double", "1e21"]`, whose tags must differ), because a driver that read them
from JSON would already have rounded them. Each case expects the exact tagged
extraction, and the runner checks that the Engine accepts it. Further cases
check that an in-range extraction is written byte for byte as before, and check
[escaping](#collisions): an object already escaped once, and one whose value
isn't a string. Rust's reader adds a case of its own: a document holding both an
integer past 64 bits and a real string of U+E000 and the same digits writes a
tag for one and the string for the other. A type a language can't hold is a
declared gap in `gaps.json`. Since gaps can only shrink, a new SDK, or a new
path in an old one, fails CI.

## Collisions

Decided
([0064](../../../.decisions/0064-reserved-forms-only-in-written-data.md)). A
document can hold a real `{"exactNumber": "12"}`: Django's `value()` writes a
dict default as an object with the same keys, and YAML values pass through
untouched. Before it writes its own tags, the writer escapes any object whose
only key matches `^~*exactNumber$`, whatever its value, by adding one `~` to the
key. Readers (the SDK helpers below) strip exactly one. It's reversible, it
touches nothing else, and it never fails. The escape ignores the value so that
one rule serves every reserved form, whatever value each one takes. Failing on
such an object and accepting the ambiguity were both rejected.

## Comparison

Tag texts are canonical, so the existing structural comparison is exact: two
tags are equal exactly when their numbers and numeric types are. A value
crossing 2^53 between revisions is a number on one side and a tag on the other,
and a value changing between an integer and a double has two different texts, so
both are modified. The Engine, the default comparator and digests need nothing.
Tolerances already treat a non-number as beyond tolerance
(`engine/src/volatility/tolerance.rs`). Custom comparator rules that read such a
field as a number get the object. A rules helper can follow if one ever needs
it.

## Renderers and the kit

This is the real cost. Huge numbers appear only in fields that are displayed as
text: OpenAPI and JSON Schema bounds (the api renderer), CRD and Helm values
(the graph renderer's infrastructure presentation), and column defaults (the
database renderer). Counts, sizes and scales never come close.

- **Renderer SDK.** `isExactNumber(v)`, `valueText(v)` (the exact text of a
  number or a tag), and `numberValue(v)` (an approximate JavaScript number, for
  sorting and scales), each unescaping a [collision](#collisions).
- **Kit.** `formatValue`, `valueLiteral` and `formatChange`
  (`kit/src/diff/values.ts`) write a tag as its bare number. `formatChange`
  already quotes a string that reads like the other side, so a change between a
  number and its digits as a string stays visible.
- **Hand-rolled formatting to fix.** In the api renderer, `stable()` in
  `mcp-fields.ts` and `scalarText` in `item-text.ts`. In the database renderer,
  `shownValues` in `diff.ts` and `django-conditions.ts`. In the graph renderer,
  `facts/fields.ts`. A fixture each, with an `int64` bound, a `BIGINT` default
  and a CRD maximum.
- **The CLI.** Its plain-text renderings (`packages/cli/src/render`) name items
  and changes, and print one data value: an item's version (`Names::version` in
  `brief.rs`, from the definition's version attributes), which accepts a string
  or a number. A tag would fall through to no version, and a version crossing
  2^53 would print without its change. It writes a tag as its bare number.
- **Third parties.** Every extraction that's valid today is written unchanged,
  so a renderer that works today sees the same input. Tags appear only in
  extractions that used to fail, and a renderer that doesn't know them shows
  `{exactNumber: "…"}`: visible, not wrong. The contract change goes in the
  changelog.

## Migration

- **Saved extractions.** None hold an out-of-range number, because the Engine
  refused them. We're pre-1.0, so from this release a single-key `exactNumber`
  object is a tag, including a literal one an older release wrote; none is
  known. Digests and comparisons of saved extractions don't change.
- **Versions.** Built-ins whose output changes are the ones that used to fail on
  such input: `kubernetes-resources`, `github-actions-jobs` and
  `django-migrations`. Each takes a minor bump, recorded in provenance (0048).
  `openapi-spec` writes its bounds into text, so its goldens shouldn't move. If
  they do, it gets a bump too.
- **#1727 and #499.** Rework #1727 rather than merge it as is. Merged first, it
  would save digit strings that the tags then change, which is a diff in every
  repository that has one. Keep its move of `numbers::parse`, `big_integer` and
  `text` into the SDK, the removal of `openapi`'s private copy, and its three
  regression tests, now expecting tags. Drop `for_engine` from `extraction()`.
  The writer replaces it. #1781 closes with a django test in the same PR.

## Work breakdown

Readers first, as in 0043. Each PR leaves `main` releasable.

1. **Contract and schema.** `$defs/exactNumber`, the `ExactNumber` type, the
   contract section with its "Reserved forms" list, and the `unsafe-integer`
   message hint. Tests: schema conformance accepts a tag and rejects a malformed
   one.
2. **Renderer SDK, kit, the three renderers and the CLI.** Helpers, kit
   formatting, the fixes above and the CLI's version text. Tests: helper units
   including escaped keys, `formatChange` for a tag against its digit string,
   the three renderer fixtures, and a CLI brief whose version crosses 2^53.
3. **Shared fixture and the Rust writer (#1727 reworked).** Protocol cases, with
   gaps for the other four SDKs. `Context::finish` converts and escapes, and
   `numbers::parse` escapes real U+E000 strings. Tests: the cases, #1727's three
   regression tests, the U+E000 case, and #1781's `FloatField(1e308)` and
   `BigIntegerField(i64::MAX)`.
4. **TypeScript and Python writers.** Remove their gaps. TypeScript writes a
   `bigint` instead of throwing.
5. **Go and .NET writers.** Remove the last gaps.

## Decisions

Each question this proposal left open is settled:

1. **Plain strings or a tag?** The tag, as recommended: with plain strings, a
   number and a string become indistinguishable.
2. **The key's name.** `exactNumber`, which says what it is and is camelCase
   like the contract's other names. Rejected: `$numberLong` or `$number`
   (Mongo's convention, but `$` keys read as JSON Schema keywords inside OpenAPI
   and CRD data), `number` (short, but a likely real field name), and `bigint`
   (wrong for `1e308`).
3. **Collisions.** Escaped with `~`, as the general rule for every reserved form
   in written free-form data
   ([0064](../../../.decisions/0064-reserved-forms-only-in-written-data.md)).
4. **Canonical text for doubles.** RFC 8785's form, `"1e+308"` rather than
   `"1e308"`. It is what JavaScript's `String(1e308)` writes, so JavaScript
   readers round-trip it with `Number()`, and #1727 already writes it. Always in
   exponent form (`toExponential()`, the same text for `1e308`), so a double
   never shares a text with an integer ([canonical text](#canonical-text)).
5. **An Engine check of a tag's text.** No. The Engine interprets no reserved
   form (0064), and the shared fixture holds every SDK writer to the canonical
   text.
