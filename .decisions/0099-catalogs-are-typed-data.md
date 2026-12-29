---
id: '0099'
title: Viewers read projections in their language, worded at the edge from typed catalogs
status: accepted
date: 2026-12-28
kind: decision
supersedes: ['0095']
superseded_by: []
keywords:
  - i18n
  - l10n
  - internationalization
  - localization
  - translation
  - translate
  - translator
  - language
  - locale
  - BCP 47
  - catalog
  - catalogs
  - typed catalog
  - MountOptions.catalogs
  - defineMessages
  - useMessage
  - messages.fr.ts
  - XLIFF
  - message catalog
  - messages
  - message ID
  - structured message
  - English fallback
  - fallback
  - MessageFormat
  - MessageFormat 2
  - MF2
  - messageformat
  - Intl.MessageFormat
  - ICU
  - Fluent
  - i18next
  - plural
  - plurals
  - grammatical gender
  - noun forms
  - rewording
  - terminology
  - kitMessages
  - useKitMessage
  - --locale
  - locale input
  - RTL
  - right-to-left
  - fonts
paths:
  - packages/renderers/kit/src/messages.ts
  - packages/renderers/kit/src/react/messages.ts
  - packages/renderers/kit/src/react/shell/props.ts
  - packages/renderers/sdk/src/presentation/messages/catalogs.ts
  - packages/host/core/src/messages.ts
  - packages/host/core/src/projection/environment.ts
  - packages/host/core/src/summary-words.ts
  - packages/host/core/src/revision-label.ts
  - packages/cli/src/browser/switches.rs
  - docs/contracts/renderer-frames.md
  - docs/guides/renderer-kit-words.md
  - docs/design/proposals/internationalization.md
  - action.yml
links:
  - .decisions/0095-viewers-words-resolved-at-the-edge.md
  - docs/design/proposals/internationalization.md
  - docs/guides/renderer-kit-words.md
  - .decisions/0074-presentation-data.md
  - .decisions/0034-failure-summaries-are-the-sdks-words.md
  - .decisions/0022-renderers-from-source.md
  - "https://github.com/githubnext/projections/issues/1613"
  - "https://github.com/githubnext/projections/pull/1699"
  - "https://github.com/githubnext/projections/issues/1903"
---

# Viewers read projections in their language, worded at the edge from typed catalogs

## Decision

Projections is translated for the people who view rendered projections:
everything that produces text emits it as a structured message, and catalogs
word it in the viewer's language at the JavaScript edge, in MessageFormat 2,
falling back to English one message at a time.

- **Audience.** The words a person reads in a rendered projection, wherever it
  is shown: renderers and the kit, the viewer and the Inspector, the VS Code
  extension, the Copilot canvas, the pull request comment, its images and the
  artifact page. Authors' tooling stays English: the CLI's own output, SDK and
  validation errors, and the docs.
- **Structured messages.** Every producer of text a viewer reads (the Engine,
  the CLI, comparators and the extractor SDKs, Rust included) emits it as a
  structured message: a stable ID, its arguments, and its English text as the
  fallback. The Engine and the CLI never translate. Words are resolved from
  catalogs only at the presentation edge, in JavaScript: the browser for
  renderers, hosts, and the images and pages the CLI draws in Chromium, and the
  Action for a pull request comment's text. A message's ID is public API.
- **Format.** Messages are Unicode MessageFormat 2, formatted by the
  `messageformat` library until browsers ship `Intl.MessageFormat`, which then
  replaces it. Numbers, dates, relative times, lists and plural categories come
  from `Intl`.
- **Catalogs.** A catalog is typed data: one language's messages by ID, whose
  type comes from its owner's English catalog (`kitMessages`, `hostMessages`, a
  renderer's `defineMessages`), so an unknown ID fails at compile time, and a
  plain JavaScript caller gets the same check when it mounts. Languages are
  passed as data, a map from a BCP 47 locale to a catalog
  (`MountOptions.catalogs`); nothing loads a catalog at run time, really or
  virtually. Our own languages are TypeScript modules beside the English catalog
  (`messages.fr.ts`), which the build imports, with notes for translators as doc
  comments, and a `--html` export embeds only the catalogs it is given. JSON or
  XLIFF exist only at the edge, as an export to and import from translation
  services, never as the run-time contract. A renderer's own words are a typed
  English catalog declared as the kit's is, read with `useMessage(id, args?)`;
  `useKitMessage` is for the kit's own components, and its public export is
  deprecated. A noun carries the grammatical forms translation needs (each
  plural form of the language and, where the language has them, its gender, its
  cases and any other forms needed to build grammatically correct phrases and
  sentences), so a message agrees with the noun rather than composing English
  around it.
- **Overrides.** An override of one message (`MountOptions.messages`) beats a
  catalog, message by message, in every language.
- **Rewording English.** A repository may reword built-in English, to use its
  own terminology, through the same override that translates.
- **Locale.** Interactive views follow the viewer's browser locale. Shared
  artifacts (the pull request comment, its images and the artifact page) have no
  single viewer, so they take a `locale` Action input and a `--locale` CLI flag.
  Both default to English, and both override any repository-level configuration
  added later.
- **Languages.** English is the only official language. A message missing from a
  language falls back to its English, one message at a time, so new English
  words can ship before their translations. Other languages arrive by pull
  request.
- **Data.** Data is never translated. Labels, identifiers, paths, kinds as
  written and presentation data ([0074](0074-presentation-data.md)) are a
  message's arguments: shown as written, isolated for bidirectional text, and
  never parsed back out of worded text.

Open, and not decided here: fonts for non-Latin scripts, which fall back to the
system's fonts for now; and full right-to-left layout, for which the styles use
CSS logical properties (decision 0094, in progress).

## Why

- **Many authors, one screen.** One pull request view mixes words from the kit,
  a renderer, the definition, the Engine and comparators, an extractor SDK and
  the host, some written by GitHub and some by a customer. Catalogs keyed by
  stable IDs let each owner's words be translated, or reworded, without touching
  the others. Imposing an i18n library on renderers instead would contradict
  renderers coming from the team's own build
  ([0022](0022-renderers-from-source.md)).
- **One place words a message.** The Engine is Rust, and the extractor SDKs span
  many languages; no i18n library runs in all of them. Wording only at the
  JavaScript edge keeps one runtime and one place that words each message, keeps
  translation out of the Engine and the SDKs, and the English fallback keeps
  every older host, and the CLI's own output, readable.
- **Fragments don't translate.** English composes sentences from fragments
  (`{label} removed`, `No {noun} changes`), which fails in languages with
  grammatical gender, case or more plural forms ("Workflow removed" in French
  depends on the noun's gender; Arabic has six plural forms). MessageFormat 2 is
  Unicode's standard for selecting on plural and gender, stable since CLDR 47.
  `messageformat` implements it in a few kilobytes, under Apache-2.0, and
  becomes unnecessary once `Intl.MessageFormat` ships. A format of our own would
  be ours to maintain forever.
- **Typed data catches mistakes where they're made.** A catalog typed by its
  English fails to compile on a misspelled or removed ID, and its translator
  notes sit beside the words they explain. Data passed by the host needs no
  loader, no network (0040) and no file layout a renderer's build must follow,
  and an exported page carries only what it was given. Translation services read
  files, so an export and import script serves them at the edge without making
  files the contract.
- **One word, one place.** An override is a deliberate choice for one message,
  so it wins over any catalog, in every language.
- **Shared artifacts have many readers.** Everyone on a pull request reads the
  same comment and images, so the workflow's author chooses their language. A
  repository-wide setting belongs in one place; the input and flag are local
  overrides, so a later repository configuration doesn't make them a second
  source.
- **English is the language we guarantee, and words are added often.** Falling
  back per message lets a translation stay useful while it lags, where falling
  back per language would hide every translation the first time one word is
  missing.
- **Viewers first.** Many more people read projections than author them, and
  readers need nothing installed. Authors already work from English docs and CLI
  output, so translating authoring tools costs more than it gives for now.

## Implications

- The kit's catalog, `kitMessages`
  ([#1699](https://github.com/githubnext/projections/pull/1699)), is the kit's
  English, and its IDs are public API. Its messages with arguments become
  MessageFormat 2 messages. No new sentence is composed from fragments, and a
  status joined from several parts
  ([0076](0076-status-is-one-icon-and-one-string.md)) is joined by a message of
  the viewer's language, not by English lower-casing.
- Catalog entries reach a sandboxed renderer through the renderer protocol, as
  its theme tokens do, and are never fetched
  ([0040](0040-no-surprise-network-use.md)). The protocol and the schemas gain
  them additively ([0012](0012-additive-schemas.md)): the English text stays
  required, so a renderer or host that ignores the new fields still shows
  English. A custom renderer may word its own text with any library it likes
  (0022).
- Rust stays free of translation, and the Engine's semantics don't depend on
  words ([0004](0004-one-engine.md), [0005](0005-separate-layers.md)). A
  diagnostic's `code` stays a category that several messages may share
  (`invalid-domain-value`), so a structured message carries its own ID, one per
  message, beside it.
- A structured failure summary's arguments are only what a summary may already
  say ([0034](0034-failure-summaries-are-the-sdks-words.md)): a message ID never
  carries a tool's output or an error's text into a shared summary.
- Extractors keep their fixed locale
  ([0032](0032-extractors-get-the-machine.md)): an extraction, and everything
  the Engine computes from it, is the same in every language. Counts and their
  order never depend on words ([0057](0057-subsets-follow-their-kind.md)).
- Hosts never parse worded text back: anything a host needs from a label travels
  as data beside it.
- A shared artifact's locale is one of its inputs and is recorded with it, so
  the same inputs and locale draw the same pixels: the CLI sets Chromium's
  language, the page's `lang` and the renderer's `locale` from it.
- Every message has an English default. A translation has the same arguments as
  its English and parses, and a language's completeness is reported message by
  message.
- Definitions and producers are written as data, not code: how their catalogs
  meet this rule is decided with steps 3 and 4 of the proposal.
- The work that follows is in the
  [internationalization proposal](../docs/design/proposals/internationalization.md),
  tracked in [#1903](https://github.com/githubnext/projections/issues/1903).

## Rejected alternatives

- Fluent everywhere, with `fluent-rs` in the Engine and `@fluent/bundle` at the
  edge: mature in Rust and JavaScript, but its syntax isn't the Unicode
  standard, it has no Go or .NET runtime, its releases are slow, and it invites
  wording the same message in Rust and in the browser.
- An app framework (i18next or FormatJS) in every renderer: 10 to 17 kB in each
  renderer's bundle, a global instance in each frame, and a library imposed on
  custom renderers (0022).
- Messages compiled into functions at build time (Paraglide): every owner's
  catalog would have to exist when a renderer is built, so a repository could
  neither translate nor reword a built-in renderer.
- Translating in Rust, so the Engine or CLI write localized text: two places
  would word the same message, and the Engine and every SDK would need a
  translation runtime.
- A message format of our own: a parser, plural rules and translator tooling to
  maintain, where a standard exists.
- Per-locale text inline in the definition: translation tools can't read it, and
  every translation would edit the definition.
- Catalogs as JSON files loaded at run time (`messages/<locale>.json` beside a
  renderer's source, found by its build or fetched): IDs go unchecked until run
  time, translator notes have no home, and a file layout becomes part of the
  renderer contract (0095's first form).
- A separate hook for each owner's IDs reading untyped string IDs: a misspelled
  ID would only show at run time.
- A `labels` prop on each kit component: every component would grow its own
  override surface, and a renderer's words couldn't be translated in one place.
- The repository's locale for interactive views too: a viewer who reads another
  language would see the repository's.
- Falling back a whole language when any message is missing: one new English
  word would hide every translation.
- Translating authors' tooling (CLI, SDK and validation errors, docs) now: it
  serves far fewer people than the rendered views, and those people already work
  in English.

This supersedes [0095](0095-viewers-words-resolved-at-the-edge.md), which said
catalogs are separate files, one per locale. The rest of 0095 stands, restated
here.
