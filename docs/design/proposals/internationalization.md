# Proposal: internationalization

Status: **proposed.** The architecture is decided in
[0099](../../../.decisions/0099-catalogs-are-typed-data.md) (which superseded
[0095](../../../.decisions/0095-viewers-words-resolved-at-the-edge.md)); this
page designs the steps that follow
[#1699](https://github.com/githubnext/projections/pull/1699), each a pull
request that can be reviewed on its own. They are tracked in
[#1903](https://github.com/githubnext/projections/issues/1903). Nothing here
beyond #1699 is implemented.

[#1613](https://github.com/githubnext/projections/issues/1613) asked for the
kit's `DataTable` Change heading and its change words to be localizable. They
are only the first of many: one pull request view mixes words from the kit, a
renderer, the definition, the Engine and comparators, an extractor SDK and the
host, some written by GitHub and some by a customer. Decision 0099 settles how
all of them reach a viewer in the viewer's language. This page says what to
build, in order.

## Settled decisions this touches

- [0099](../../../.decisions/0099-catalogs-are-typed-data.md): the architecture.
  Viewers of rendered projections are the audience, and authors' tooling stays
  English. Producers emit structured messages `{id, args, English fallback}`,
  and the Engine and CLI never translate. Messages are MessageFormat 2 (MF2),
  formatted by `messageformat` until browsers ship `Intl.MessageFormat`.
  Catalogs are typed data passed by the host, typed by their English, an
  override beats a catalog, and a noun carries every grammatical form
  translation needs. A repository may reword built-in English. Interactive views
  follow the browser's locale; shared artifacts take a `locale` input and a
  `--locale` flag. English is the only official language, with per-message
  fallback. Fonts and full right-to-left layout are open. Every slice below
  stays within it.
- [0012](../../../.decisions/0012-additive-schemas.md): every new field in a
  schema or the renderer protocol is additive, and the English text stays
  required beside it.
- [0022](../../../.decisions/0022-renderers-from-source.md): a custom renderer
  is built by its team. The kit offers catalogs and resolved messages, but a
  renderer may word its own text with any library.
- [0040](../../../.decisions/0040-no-surprise-network-use.md): a renderer's
  frame never fetches a catalog. Messages arrive in its bundle or from the host.
- [0034](../../../.decisions/0034-failure-summaries-are-the-sdks-words.md): a
  structured failure summary's arguments are only what a summary may already
  say.
- [0032](../../../.decisions/0032-extractors-get-the-machine.md): extractors
  keep their fixed locale, so an extraction is the same in every language.
- [0074](../../../.decisions/0074-presentation-data.md) and
  [0049](../../../.decisions/0049-written-declarations.md): presentation data
  and written declarations are shown as written, so they are arguments, never
  translated.
- [0076](../../../.decisions/0076-status-is-one-icon-and-one-string.md): a
  status is one icon and one string. Joining its parts becomes a message of the
  viewer's language ([slice 1](#1-messageformat-2-in-the-kit)).
- [0057](../../../.decisions/0057-subsets-follow-their-kind.md): the order of
  counts never depends on their words.
- [0013](../../../.decisions/0013-committed-registry.md): `messageformat` is
  installed through the committed registry.
- [0006](../../../.decisions/0006-browser-safe-packages.md) and
  [0008](../../../.decisions/0008-downward-dependencies.md): the resolver and
  the noun functions live in the renderer SDK, a browser-safe package below both
  the kit and host core, which both call it; neither imports the other.

## Where things are today

- **The kit's words without arguments** are one catalog, `kitMessages`, with
  stable IDs and English defaults. A renderer replaces any of them with
  `MountOptions.messages`, and components read them with `useKitMessage(id)`
  ([the kit's words](../../guides/renderer-kit-words.md)).
- **The kit's words with arguments** stay English: absent revisions, folds,
  `NoChanges`, the graph canvas's counts and accessible names, changed values
  for assistive technology, and a joined status. The guide lists each as a whole
  sentence with its arguments.
- **Nouns** cross the protocol as `{singular, plural}`, and code picks a form
  with `count === 1`, which is English's rule, not Polish's or Arabic's.
- **Producers flatten text.** The Engine's `Diagnostic` is
  `{code, path, message}`, its arguments already formatted into English. A
  rule's violation has only `message`. The PR comment's change list is the CLI's
  text.
- **Locale already flows**, but only for formatting: `init` and `environment`
  carry `locale` (the host takes it from `navigator.language`), which the kit
  uses for numbers and sorting. The same messages carry `theme.tokens`, the
  precedent for host-supplied presentation data.
- **Shared output is pinned to English.** The CLI runs Chromium with
  `--lang=en-US`, and its pages are `<html lang="en">`.
- **A host parses its own English back:** `parseRevisionLabel` recovers parts of
  a revision's label with an English pattern for its age.

## The slices

Each slice is one pull request, or a short stack. Slices 1 and 2 come first; 3,
4 and 5 depend on 2; 6 depends on 2 and grows with each later slice.

```mermaid
flowchart LR
  s1[1 MF2 in the kit] --> s2[2 Catalogs and resolution]
  s2 --> s3[3 Definition catalogs]
  s2 --> s4[4 Structured messages]
  s2 --> s5[5 Locale input and flag]
  s2 --> s6[6 Completeness check]
```

### 1. MessageFormat 2 in the kit

The kit's messages with counts and nouns, the ones #1699 left English, become
MF2 messages in `kitMessages`, each a whole sentence.

- Add `messageformat` (Apache-2.0), from the committed registry, to the renderer
  SDK, which the kit and host core both depend on, so both format with one
  implementation.
- `useKitMessage(id, args)` formats a message with its arguments in the locale
  of the catalog it came from, not the frame's: an English message that a
  Japanese reader falls back to keeps English's plurals
  (`1 unchanged workflow`), since `Intl.PluralRules('ja')` selects `other`
  for 1. `useKitMessage(id)` keeps working for messages without arguments. The
  arguments' types come from each message, so a call with a missing or
  misspelled argument fails to type-check.
- A noun is an argument, not text spliced into English. The renderer SDK
  registers MF2 functions of its own, under the `kit` namespace as MF2 asks of
  custom functions, so the kit and the host's summary bar choose nouns' forms
  the same way: `:kit:noun` picks a noun's form for a count by
  `Intl.PluralRules`, `:kit:gender` selects on its grammatical gender, and
  `:kit:trait` selects on any other property a language's grammar needs, such as
  animacy. `:kit:noun` also takes a grammatical case (`case=accusative`), for
  languages whose noun changes with its role in the sentence: German's closed
  fold says `1 unveränderter Kunde`, but its Hide button
  `1 unveränderten Kunden ausblenden`. It takes a variant too
  (`variant=definite`), for any other form a language builds its sentences with.
  Until slice 3 gives nouns more forms, a noun's `{singular, plural}` maps to
  CLDR's `one` and `other`, in every case.
- A status joined from several parts (0076) is joined by a message
  (`status.joined`), with `:kit:list` (`Intl.ListFormat`) and `:kit:case` (see
  [functions](#functions)). Its English keeps today's text exactly: sentence
  case, and no serial comma (`Moved, minor upgrade and superseded`), so it
  passes `serial=false`, since `Intl.ListFormat('en')` adds one, and
  `:kit:case style=sentence`. Another language's message joins the list with its
  own punctuation, and leaves `:kit:case` out to keep each part's own case,
  since lower-casing every part after the first is English's rule (German
  capitalizes nouns).
- `MountOptions.messages` takes MF2 for the messages with arguments. A
  replacement whose arguments differ from the English, or that isn't MF2, is
  reported as an error (on the console, and by `kitMessageProblems` for a
  renderer's own tests) and falls back to the English.

Formatting wraps each argument that is data (a label, a path) in Unicode's
first-strong isolate characters (U+2068 and U+2069), so a right-to-left label
can't reorder the sentence around it. Snapshot and text checks expect them.
Words of the message's own language aren't data, so a noun, a list or a number
takes the direction of its locale and isn't isolated in a message of the same
direction: in English, a fold's label keeps its length, which the graph's cards
are sized by.

A sketch of a fold's message, in English and then in French, whose adjective
agrees with the noun's gender:

```text
.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
.match $count
one {{{$count} unchanged {$things}}}
*   {{{$count} unchanged {$things}}}
```

```text
.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
.local $gender = {$noun :kit:gender}
.match $count $gender
one feminine {{{$count} {$things} inchangée}}
one *        {{{$count} {$things} inchangé}}
*   feminine {{{$count} {$things} inchangées}}
*   *        {{{$count} {$things} inchangés}}
```

**Checks.** Every kit message parses as MF2 and has an English default; the
English output of every message with arguments matches today's text (isolates
aside), so no renderer's English changes; the harness's text checks pass with
isolates.

**Size.** `messageformat` with its parser is about 7.6 kB minified and gzipped.
Every built-in renderer inlines the kit, so a page with several renderers pays
it once per renderer unless it is shared, as the fonts were
([#1380](https://github.com/githubnext/projections/pull/1380)). Sending messages
already parsed into MF2's data model (slice 2) would let a renderer skip the
parser.

### 2. Catalogs and resolution

One catalog format for every owner, a resolver that falls back to English per
message, and a protocol field that brings a renderer its resolved messages.

**The format** ([0099](../../../.decisions/0099-catalogs-are-typed-data.md)). A
catalog is typed data: one language's messages by ID, each MF2, whose type comes
from its owner's English catalog (`kitMessages`, `hostMessages`, a renderer's
`defineMessages`), so an ID the English doesn't have fails to type-check, and
fails to mount for a plain JavaScript caller. Languages are passed as data, a
map from a BCP 47 locale to a catalog (`MountOptions.catalogs` for a renderer):
there is no run-time loading, real or virtual. An owner's own languages are
TypeScript modules beside its English (`messages.fr.ts`), which its build
imports, with notes for translators as doc comments, and a page exported with
`--html` embeds only the catalogs it is given.

```ts
// messages.de.ts, beside the kit's English
export const de: KitCatalog = {
  'status.added': 'Hinzugefügt',
  'table.change-heading': 'Änderung',
  /** Entität, Entitäten: the graph's word for an item. */
  'graph.label': '.input {$count :integer}\n.match $count\none {{Graph, {$count} Entität}}\n* {{Graph, {$count} Entitäten}}',
}
```

JSON or XLIFF exist only at the edge: a later script may export catalogs to a
translation service and import its work back, never as the run-time contract.

**Owners and where their catalogs are.**

<!-- prettier-ignore -->
| Owner | Its catalogs | Its IDs |
|---|---|---|
| The kit | Modules beside `kitMessages`, its English, in the kit's package | `status.added` |
| A renderer | Modules beside its English (`defineMessages`), which its build imports and mounts as `MountOptions.catalogs` | Its own, and the kit's it replaces |
| A producer (Engine, comparators, SDKs) | In a browser-safe package the hosts read ([slice 4](#4-structured-messages-from-the-engine-cli-and-sdks)) | `rules.never.direct` |
| The host | Modules beside `hostMessages`, in host core | `summary.toggle` |
| A definition | `messages/<locale>.json` beside `projection.json` | Its field paths, and any other owner's ID it rewords |
| The repository | See [open questions](#open-questions) | Any owner's ID |

**Resolution.** An override of one message (`MountOptions.messages`) beats every
catalog, message by message. Otherwise, for each message, resolution walks the
locale's fallback chain (`pt-BR`, then `pt`, then `en`), and takes the message
from the first locale that has it in any catalog; within that locale, the most
specific owner wins: repository, then definition, then renderer, then the
message's own owner. So a repository that rewords "Change" as "Delta" in `en`
changes what English readers see, while a German reader still gets the kit's
German. A resolved message keeps the locale it was found in, and is formatted in
that locale (its plurals, its nouns' forms and its numbers), so a fallback reads
as correct English rather than English words under another language's rules.

- The resolver lives in the renderer SDK, below both the kit and host core
  (0008), and negotiates locales with `Intl.Locale` and the chain above, nothing
  more. Host core calls it for the host's words and the producers', and the kit
  calls it inside the frame, so there is one implementation of the rule.
- An ID that no owner defines, or a replacement whose arguments differ from the
  English, is an error the
  [completeness check](#6-a-completeness-check-per-language) reports. At run
  time it falls back to the English and warns once.

**Resolution happens in two places.** The host can't see inside a renderer's
bundle: it runs in a sandboxed frame, and neither its manifest nor its `ready`
message lists its catalogs or the IDs it uses. So each side resolves the layers
it can read, with the same rule:

- The host resolves its own messages and the producers' completely, since it
  holds every catalog they have.
- For the kit's and the renderer's IDs, the host doesn't flatten anything. It
  sends the layers above them, as they are: for each locale in the frame's
  chain, the definition's and the repository's entries for kit and renderer IDs.
- The kit, inside the frame, finishes the resolution: for each message, it walks
  the same chain, and at each locale takes the repository's entry, then the
  definition's, then the renderer's catalogs (`MountOptions.catalogs`), then the
  kit's own, after the renderer's overrides (`MountOptions.messages`). A
  renderer override is never erased by a kit default the host sent, because the
  host never sends kit defaults.

**Delivery to a renderer.** `init` and `environment` gain an optional
`messages`: the frame's locale chain, and for each locale in it the definition's
and repository's entries for kit and renderer IDs, and every entry of the
definition's own text ([slice 3](#3-catalog-files-for-definitions)): its title
and description, its nouns with all their grammatical data, and its fields'
phrases, beside `theme.tokens`. The protocol's English stays where it is today
(the projection's `title`, `{singular, plural}` nouns, `projection.kinds` and
its phrases), as the fallback. The renderer SDK's readers of that text, such as
`declaredFieldPhrase`, take the entry for the frame's chain when there is one,
and the English otherwise. A message formatted in a locale takes each noun's
entry for that locale, walking the same chain down to the English, so a message
that falls back to English gets the English noun, and a translated message gets
the noun's forms, gender, cases, variants and traits in its own language. A noun
keeps the locale its entry came from, as a message does: `:kit:noun` picks its
form by the plural rules of the noun's own locale, not the message's, so a
Japanese message with only an English noun says `1 workflow`, not `1 workflows`.
A selector on a gender, case, variant or trait the noun doesn't have takes the
message's catch-all (`*`) variant. A renderer's bundle keeps its own English and
its own catalogs, so a renderer with an older host, or a host that sends
nothing, still shows its words. `MountOptions.messages` grows to take catalogs
per locale as well as one English set. The protocol's 64 KiB limit applies to
what a renderer sends the host, not to `init` or `environment`, so catalog
delivery has a budget of its own. It sends only the frame's locale chain (two or
three locales), and each catalog a definition or repository writes has a size
limit, kept in the renderer SDK's constants, that the CLI checks when it reads
the catalog. A catalog over it is a validation error at that point, so delivery
never has to cut entries, and the English always remains.

The [completeness check](#6-a-completeness-check-per-language) reads a
renderer's catalogs from its source, where they are files, not from its bundle.
If a later need requires the host to know a renderer's IDs (to report an
override of an ID the renderer doesn't have, say), the renderer declares its
catalogs in its renderer source, which the CLI already reads.

**Host words.** The host's own words (the summary bar, pickers, the Inspector's
panels) move into host core's catalog the same way the kit's did in #1699,
starting with those without arguments.

**The summary bar's nouns.** A renderer's summary reaches the host with each
kind's noun as `{singular, plural}` only, and `kindCountText` picks one with
`count === 1`, so the host couldn't say Polish's forms for 2 and for 5 even when
a renderer had them. The renderer's `summary` message gains, additively, a
noun's full data beside its `{singular, plural}` (the forms by plural category,
and its gender, cases, variants and traits), per locale in the frame's chain, or
a reference to a definition noun the host already holds. The host formats its
counts with the same noun functions and messages, and falls back to
`{singular, plural}` as English when a renderer sends nothing new.

Today's hosts reject a summary item, and with it the whole summary, fact figures
included, when a noun has a field they don't know. So the extended noun is
negotiated: the host says in `init` that it reads extended summary nouns, and
the kit sends them only to a host that said so, and the legacy
`{singular, plural}` shape to any other. The `messages` field follows the
protocol's existing rules for adding an `init` field. It stays bounded. A
definition's noun travels as a reference to the entry the host already holds,
never as data. Only a renderer's own nouns travel inline, and only for the
locales in the frame's chain, within a per-noun size limit in the renderer SDK's
constants. A summary is a renderer's message to the host, so the protocol's 64
KiB limit holds it: one that would still exceed it drops its extended nouns
first, keeping each one's `{singular, plural}`, so its figures always arrive. A
cross-version check is part of this slice: a new renderer under an older host
keeps its whole summary, and an older renderer under a new host draws as it did.

**Checks.** The resolver's fallback and precedence are unit tests in the
renderer SDK, and the kit's and host core's use of it is tested in each,
including a renderer's override that no kit default replaces, an English
fallback formatted with English's plurals under a Japanese locale, a translated
message that takes a definition noun's gender and case in the frame, and the
host's summary bar saying a Polish noun's forms for 1, 2 and 5, the
cross-version check, and an oversized summary that keeps its figures; the frames
contract and the protocol schema describe `messages`; an `init` with and without
`messages` draws the same English.

### 3. Catalog files for definitions

> Revisit before this slice starts: catalogs are typed data, not files read at
> run time ([0099](../../../.decisions/0099-catalogs-are-typed-data.md)). How a
> definition, which a repository writes as data, brings its words under that
> rule is decided with this slice.
>
> What doesn't depend on that answer comes first: the catalog's shape in memory
> (`FrameCatalog`, keyed by JSON Pointer or message ID, with nouns as
> `CatalogNoun`), its delivery to a frame (`messages` in `init` and
> `environment`), the kit's resolution of its entries, and the readers of the
> definition's text (`localizedProjection`). Where a repository keeps the
> catalog, and the CLI's reader of it, follow the owner's answer.

A definition's text is worded by catalog files beside it,
`.github/projections/<id>/messages/<locale>.json`, keyed by field path. A path
is a JSON Pointer (RFC 6901) into the definition, so a kind or field whose name
holds `.` or `/` has one key of its own (`/` is written `~1`, and `~` is written
`~0`); a dotted path couldn't tell kind `a.fields.b`'s field `c` from kind `a`'s
field `b.fields.c`. Since a pointer starts with `/` and a message ID never does,
the two kinds of key can't collide in one catalog.

```json
{
  "/title": "Flujos de trabajo de CI",
  "/presentation/noun": {"forms": {"one": "flujo de trabajo", "other": "flujos de trabajo"}, "gender": "masculine"},
  "/presentation/kinds/secret/noun": {"forms": {"one": "clave oculta", "other": "claves ocultas"}, "gender": "feminine"},
  "/presentation/kinds/dependency/fields/version/phrase": "requiere"
}
```

- **Which fields.** Every field of a definition a viewer reads: `/title`,
  `/description`, `/presentation/noun`, each kind's `noun`, and each field's
  `phrase`. A pointer to any other field is an error.
- **Nouns.** A noun in a catalog has its forms, keyed by CLDR's plural
  categories for that language (`zero`, `one`, `two`, `few`, `many`, `other`;
  `other` is required), and optionally its `gender`, a word the language's
  messages select on (`masculine`, `feminine`, `neuter`, or the language's own).
  A language whose nouns change with their case adds `cases`, the same plural
  forms for each case its messages use, `forms` being the nominative:
  `{"forms": {"one": "Kunde", "other": "Kunden"}, "cases": {"accusative": {"one": "Kunden", "other": "Kunden"}}, "gender": "masculine"}`.
  Anything else a language needs to build grammatically correct phrases and
  sentences with a noun is part of it too, in two open-ended places: `variants`,
  named sets of the same plural forms (each with `cases` of its own if the
  language needs them), for forms such as a Swedish definite noun or an Arabic
  construct state, chosen with `:kit:noun variant=definite`; and `traits`, named
  properties that messages select on besides gender, such as animacy in Polish,
  selected with `:kit:trait name=animacy`. A case or variant a noun doesn't list
  falls back to `forms`, and the completeness check reports it. Messages receive
  a noun whole and choose its form with `:kit:noun`, `:kit:gender` and
  `:kit:trait` (slice 1), so a renderer never picks a form itself.
- **The definition's own English** stays in `projection.json`: the English
  catalog is derived from it, so a definition with no catalog files is
  unchanged. A definition may also add `messages/en.json` to add forms or a
  gender to its English nouns.
- **Rewording other owners' words for one projection.** A definition's catalog
  may also hold IDs of the kit, its renderer and the host, which apply only to
  that projection's views.
- **Where it travels.** The CLI reads a definition's catalogs with the
  definition and records them with it, and the host resolves them as the
  definition's layer. Like `presentation`, a catalog never keeps two extractions
  from being compared, since words never change a comparison.

**Checks.** The definition schema and the CLI's validation accept the folder and
report unknown pointers, nouns without `other`, and MF2 that doesn't parse; the
English catalog derived from a definition matches what viewers show today.

### 4. Structured messages from the Engine, CLI and SDKs

Every text a producer writes for viewers gains a structured message beside its
English: an ID and its arguments.

- **The shape.** Beside each existing English `message` (which stays, and stays
  required), an optional `words: {id, args}`. Its `id` names one message, and is
  distinct from a diagnostic's `code`, a category several messages share
  (`invalid-domain-value`). `args` holds JSON scalars, and a kind is passed by
  its key (`{"kind": "workflow"}`), so the edge supplies the definition's noun
  for it. Rust producers build them from a table of IDs and English patterns,
  and format the English fallback from the same table.
- **Which texts.** Those a viewer reads: a rule's violations and the messages of
  its comparator, the Engine's diagnostics that reach a comparison or the PR
  comment, a comparison's notes (such as a changed extractor configuration), and
  an extractor's failure summary, whose arguments are only what 0034 already
  lets a summary say. The CLI's own terminal output stays English.
- **Producer catalogs.** Each producer's English catalog, in MF2, is data that
  both its Rust tests and the hosts read, typed for the hosts as every catalog
  is ([0099](../../../.decisions/0099-catalogs-are-typed-data.md)). A test
  formats every English message with sample arguments and compares it with
  Rust's fallback, so the two can't drift.
- **A rule's own message.** A `message` a team writes as a CEL expression is the
  team's own words, and this slice leaves it English. A rule lives in
  `rules.yaml`, not in the definition, so slice 3's pointers into
  `projection.json` can't address it; how a catalog addresses a rule, and which
  arguments its message gets, is an [open question](#open-questions). The rules
  comparator's generated messages are structured like any producer's.
- **The PR comment.** The Action words its comment from the structured messages
  in the CLI's JSON, instead of the CLI's text, in the `locale` slice 5 adds;
  the comment's own words move into a catalog of the Action's.
- **No parsing back.** `parseRevisionLabel` is replaced by labels whose parts
  travel as data, so a localized age (`hace 2 días`) never needs to be read.

Every extractor SDK gains structured failure summaries, held to the same output
by shared conformance cases.

**Checks.** The schemas accept `words`; every ID a producer emits is in its
English catalog; the conformance cases check that each SDK's structured failure
summary formats to its English.

### 5. The locale for shared artifacts

- **The Action.** A `locale` input, a BCP 47 tag, defaulting to `en-US`. The
  Action passes it to every CLI command that draws for the comment, and words
  the comment in it.
- **The CLI.** A `--locale` flag among the drawing options `show` and `compare`
  share, so it applies wherever they write shared output: `--png`, `--apng`,
  `--frames`, `--html` and `--pr-artifact`, including
  `show --from <comparison>`, which the Action draws its images and pages with.
  It sets Chromium's `--lang` and `--accept-lang`, the page's `<html lang>`, and
  the renderer's `locale`, and embeds only that locale's resolved messages, so a
  page doesn't carry every language.
- **Recorded.** The locale is recorded in the artifact beside its other inputs,
  so its pixels are reproducible from them.
- **Precedence.** The flag or the input, then a repository-level configuration
  if one is added later, then English.
- **Interactive views** (the viewer, the Inspector, the VS Code extension and
  the Copilot canvas) keep following the browser's locale, and now word with it
  too. VS Code's webview reports VS Code's display language.

**Checks.** The Action's input is documented and tested; a picture drawn with
`--locale de` sets `lang` and the renderer's `locale`, and differs from the
English only in words; the default draws exactly today's pictures.

### 6. A completeness check per language

A check that reads every catalog for a locale and reports, message by message:

- **Errors:** an English message missing for an ID in use; a translation whose
  arguments differ from its English; MF2 that doesn't parse; an ID no owner
  defines; a noun without `other`.
- **Report:** each message that falls back to English, with the language's share
  of messages translated, and each case, variant or trait a message asks of a
  noun that the noun doesn't list. A gap isn't an error, since falling back per
  message is the design. An official language other than English, when there is
  one, may gate on it.

In this repository it runs in `tools check` over the kit's, the built-in
renderers', the producers' and the host's catalogs. For a repository's own
catalogs (its definitions and custom renderers), the CLI offers the same check.

**Checks.** The check's own cases: a missing translation is reported and not an
error; a mismatched argument is an error; a pseudo-locale generated from the
English is complete.

## Functions

A message's grammar is the translator's: its text, its punctuation, its
parentheticals and its word order are message text, which each language writes
its own way. A function exists only for something that varies by language and
that `Intl` or a noun's grammatical forms already know, so a translator never
spells out by hand what the platform knows, and no function hides a language's
choices behind English ones.

<!-- prettier-ignore -->
| Function | What it does | Built on |
|---|---|---|
| `:integer`, `:number` with `.match` | Plurals: a variant per CLDR plural category (`one`, `few`, `many`, `other`) | MF2 built-ins, `Intl.PluralRules` |
| `:number` options | Compact numbers (`notation=compact`), percentages (`style=percent`) and sizes (`style=unit unit=kilobyte`) | MF2 built-ins, `Intl.NumberFormat` |
| `:kit:noun` | A noun's form for a count (`count=$count`), and its `case` and `variant` once nouns carry them (slice 3); without a count, its form for one | The noun's forms, `Intl.PluralRules` of the noun's locale |
| `:kit:gender` | Selects on a noun's grammatical gender | The noun's forms |
| `:kit:trait` | Selects on any other property a noun's grammar has (`name=animacy`) | The noun's forms |
| `:kit:list` | Joins a list as the language does: `type` and `style` as `Intl.ListFormat`'s, and `serial=false` for English's `a, b and c` | `Intl.ListFormat` |
| `:kit:case` | The case a word, or each word of a list, starts with: `style=lower` (acronyms kept), `upper` (a noun that starts a sentence) or `sentence` (the first as it is, the rest lower); a language that keeps each word's case leaves it out | `toLocaleLowerCase`, `toLocaleUpperCase` |
| `:kit:quote` | The locale's quotation marks around a title, once a message that quotes one (`no-changes.title`) needs them | `Intl.Locale` and CLDR's delimiters |

A thin `:kit:` wrapper around `:number` is added only if the kit's own rounding
needs one. An identifier inside a message's text is MF2 markup
(`{#code}…{/code}`), which a component draws as an element, never a function; a
list of them, such as the files an absent revision misses, is a `:kit:list`
whose items are the elements a component draws. The kit, its renderers and the
host format with these functions and no others.

## Open questions

These are open within 0099; none reopens it.

- **Where a repository's own overrides live** before a repository-level
  configuration exists. `.github/projections/messages/` would collide with a
  projection named `messages`. Until it is decided, a definition's catalog can
  reword words for its own projection (slice 3).
- **A rule's CEL message.** How it can be translated, if at all. A rule lives in
  `rules.yaml`, so its catalog entries would need a namespace of their own (keys
  such as `rules:/rules/3/message`, validated against the rules file, with the
  violation's fields `from`, `to`, `entity` and `field` as arguments); or the
  rules comparator's generated messages become the default in every language and
  a CEL message stays English.
- **Catalogs as the MF2 resource format** once it is stable, beside JSON.
- **Stale translations.** Whether a catalog records the English each translation
  was made from, so the check can report a translation whose English changed
  since.
- **Layout under longer words.** A pseudo-locale and a right-to-left run of the
  renderer harness's layout checks, and measuring words by their font rather
  than counting characters for status cells and graph cards.
- **Fonts and right-to-left layout** stay open in 0099: system fonts for
  non-Latin scripts for now, and CSS logical properties (decision 0094, in
  progress) as the base for right-to-left.

## Not in scope

Authors' tooling stays English: the CLI's terminal output, SDK and validation
errors, and the docs. Extraction data is never translated.
