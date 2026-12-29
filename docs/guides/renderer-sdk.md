# Renderer SDK guide

This guide walks through the
[renderer SDK](../../packages/renderers/sdk/README.md) from a renderer's point
of view: the frame protocol it speaks with the host, and the theme tokens and
icons the host provides.

## Protocol

The protocol is currently version 0. The host loads your renderer's `index.html`
inside an opaque-origin `<iframe sandbox="allow-scripts">` served with
`rendererContentSecurityPolicy` (`connect-src 'none'` and
`sandbox allow-scripts`). The URL fragment passes `channel` (a fresh random
nonce per frame), the host `origin`, and the host's `color` mode.

Because the host keeps the frame hidden until your renderer posts its first
`rendered` (or `error`) message, do not draw anything before `init` arrives. For
every document `init` presents, say what you draw with `drawn` before you
acknowledge its first paint with `rendered`: a renderer that doesn't breaks the
contract, and hosts show it as a diagnostic. `rendererConfig` generates a
document whose root uses `color-scheme: light dark` with a transparent
background, while the body picks up the fragment's color mode until
`applyEnvironment` applies the full theme (setting `color-scheme` on the body
and leaving the root at `light dark`). Every protocol message is a plain object
`{projections: 0, channel, type, ...payload}` sent over `postMessage`.

Your renderer speaks first, posting `ready` as soon as its message listener is
attached. The host answers with `init`, followed by `options`, `select`,
`viewport`, and `progress` as needed. Messages for `hover`, `scroll`, `filter`,
and `annotations` are only sent if your renderer declares the corresponding
capability. A host can also mount two frames of the same bundle side by side
(one held at progress 0, the other at 1), keeping selection, hover, and
scrolling synchronized between them.

**Host-to-renderer messages:**

- `init` delivers either `mode: 'extraction'` with `extraction`, or
  `mode: 'comparison'` with `before`, `after`, `comparison`, and an optional
  `comparisonMode` (see [Comparison modes](#comparison-modes)) and `review`, the
  engine's review of the comparison. To say how many changes there are, word the
  review with `reviewSentence(init.review)` (`3 changes`, `No changes`), as
  hosts do, rather than count `comparison.changes`, which also lists changes
  that only varied within tolerance; a host may send no review, so show no count
  then. It also carries `projection {id, title, renderer}` (where `renderer` is
  the definition's renderer name or a custom bundle path, letting multi-purpose
  bundles pick a variant), `theme {colorMode, tokens}`, `reducedMotion`,
  `locale`, and optional `pane`, `sizing` and `selectable`.
- `progress` carries `progress` (0..1), `highlighting` (0..1, always 0 at both
  endpoints), and `direction` (1 or -1).
- `select` carries `id` (or `null`) and an optional `path` pointing to a
  selected item or one of its properties.
- `options` passes `options: {showRelationships?, …}`.
- `viewport` reports `width` and `height`.
- `environment` updates `theme`, `reducedMotion`, `locale`, and `pane` whenever
  they change after `init`. `pane` (`before` or `after`) is set when the frame
  is a held pane in side-by-side or swipe mode; since the host labels that
  revision in a banner above the pane, omit transition narration such as step
  captions. `applyEnvironment` reflects it as `data-pane` on the document
  element, and the kit passes it as `pane`. `sizing` tells you how the host
  sizes the frame: `content` means it adopts the height you report via `height`,
  while `fill` means the host controls the height (for example in a tab or
  pane). In a `content` frame, fit your layout to the width on the first paint
  rather than relying on the initial frame height; when `sizing` is omitted, fit
  both dimensions. The kit exposes this via `useFrameSizing()`.
  `selectable: false` marks a read-only view where nothing can be selected, such
  as an embed or static image. When it is set, do not select items, report
  hover, or reserve space for selection UI. The host sends the same value to
  every pane so both sides of a side-by-side view keep the same layout. The SDK
  sets `data-selectable="false"` on the document root, so the SDK's ring
  stylesheet draws no hover or selection rings. Keyboard focus rings still
  appear on controls that take focus. The kit handles the rest for you. Once
  your handlers have handled an `init` or `environment`, the SDK marks the root
  `data-handled-color-mode` with its color mode, which
  `--png --color-mode light,dark` waits for before capturing your frame in the
  new color mode.
- `action` carries the `id` of a triggered `action` control.
- `filter` (capability `filter`) carries `query`, `changesOnly`, `ids` (matching
  selection IDs, or `null`), and `scope` (what to lay out in Changes scope). Lay
  out `scope`, and visually recede anything excluded by `ids` without removing
  or reflowing it. Declare `changesScope` once you honor `scope`: until then the
  host opens comparisons on All and offers no Changes scope.
- `hover` (capability `hover`) carries `id` or `null` for the entity currently
  pointed at in any pane.
- `scroll` (capability `scrollSync`) carries `x` and `y` (CSS px, ≥ 0) and an
  optional `key` to mirror scrolling from another pane.
- `annotations` (capability `annotations`) carries `items` of
  `{id, count?, label?, tone?, shape?}` markers to display on items, replacing
  any previous set.

**Renderer-to-host messages:**

- `ready` declares
  `capabilities {changeHighlighting: 'supported' | 'none', toggleableRelationships?, drawsRelationships?, ownTimeline?, hover?, anchors?, scrollSync?, filter?, changesScope?, context?, annotations?, properties?, comparisonModes?, pace?, controls?}`
  (where the optional flags are booleans).
- `rendered` acknowledges that the frame for `progress` has been painted. Send
  `drawn` for the document first.
- `drawn` (required with every document) reports `items`, the cards, rows,
  groups and bands the picture lays out after its folds and the Changes scope (a
  fold counting as one), and `changes`, how many of those it draws as a change:
  `client.drawn({items, changes})`. Hosts and tools judge whether a picture can
  be read by it, never by counting the page. Kit renderers send it for the kit's
  components; report what you lay out yourself with the kit's `useDrawnPart` or
  `useDrawnItem`. An empty picture sends zeros.
- `select` reports `id` or `null` plus an optional `path` (only valid when `id`
  is set) when the user selects an item or property.
- `height` reports desired content height in `px` (clamped by the host to
  120–20,000).
- `aspect` optionally reports `ratio` (width / height of the stage-fitted
  content across the whole transition, 0.01–100) so hosts can stack wide
  side-by-side panes vertically; the kit's `useFitScale` sends this
  automatically.
- `width` optionally reports `px`, the frame width that draws the content whole
  at its own size with the room around it, across the whole transition, so a
  host that sizes its box to the content (an image that hugs it) can give the
  frame that width; the kit's `useFitScale` sends this automatically. Renderers
  whose content fills whatever width they are given omit it.
- `steps` reports `ends` (increasing progress values in 0..1 where playback can
  hold) and optional `slots` (total step slots including reading time,
  `timelineSlots`) so the host can compute default playback pacing.
- `open` requests navigation to `path` and an optional `line` (the host decides
  whether to act on it).
- `error` reports a fatal `message`.
- `hover` reports a non-empty `id` or `null` for the hovered or focused entity.
- `anchor` reports `id` and `rect {x, y, width, height}` (in frame viewport CSS
  px) or `null` when hidden, so the host can draw cross-pane connectors and
  anchored overlays for selected, hovered, or annotated items.
- `viewport` reports `x` and `y` (CSS px, ≥ 0) plus an optional `key` when the
  user scrolls a container.
- `controls` sends `controls` to replace the renderer's declared controls (see
  [Controls](../../packages/renderers/sdk/README.md#controls)).
- `control` reports `id` and `value` when the user adjusts a declared control
  directly inside the renderer (such as clicking a sortable column header). Post
  it via `client.setControl(id, value)`; the host updates its state and replies
  with `options`.
- `annotation` reports a non-empty `id` when the user activates an item's
  annotation marker (after selecting the item).
- `legend` sends an optional `title` and
  `items [{label, token? | color?, shape?}]` (up to `rendererLimits.legendItems`
  entries and `legendLabel` characters per label) so the host draws a single
  legend beside the frames. Post it with `client.legend(...)`, which throws on
  invalid input.
- `details` sends `id` (the selection it describes) and `sections` of passages,
  lines and fields: the renderer's own presentation of a selected item, which
  the host's details lead with instead of the item's raw `data` (see the
  [frame protocol](../contracts/renderer-frames.md)). Post it with
  `client.details(...)`, which cuts text to `rendererLimits` and drops items
  past what fits one message.
- `summary` sends `items` in display order—counts of
  `{type?: 'count', collection?, kind, noun {singular, plural}, count, added?, removed?, modified?}`
  and facts of
  `{type: 'fact', id, icon?, count, noun, tone?, ids?, added?, removed?, modified?, description?}`
  (up to `rendererLimits.summaryItems` entries and `summaryNoun` characters per
  noun)—for the host's summary bar (see [Summary bar](#summary-bar)). Post it
  with `client.summary(...)`, which throws on invalid input. If you omit it, the
  host derives labels from the raw kind names.

### Summary bar

Every projection view includes a slim summary bar along the bottom, showing one
count per extraction kind (`12 workspaces · 18 dependencies`) and, in
comparisons, color-coded deltas (`12 workspaces +1 −1 · 18 dependencies +2`).
Clicking any figure filters the view to those items.

Your renderer owns the wording and order. Send a `summary` message listing each
kind with singular and plural `noun`s; `summaryItems(init, nouns)` builds them,
in [order](summary-bar-order.md), from an `InitPayload` (or host subject). Pass
`nouns` as `{kind: {singular, plural}}`—use `false` to hide a kind, or prefix
with `relationships:kind` or `entities:kind` to target one collection. A kind
with no noun is sent without one, and hosts write it as written with its count,
`service (3)` (`kindCountText`): nothing derives a plural from a kind's name.

```ts
client.summary({items: summaryItems(init, {package: {singular: 'workspace', plural: 'workspaces'}, resolved: false})})
```

A projection definition can also supply its own kind names and colors via
`presentation.kinds` (see [definitions](../contracts/definitions.md)), which the
host forwards as `init.projection.kinds` (`{kind: {color?, noun?}}`). Definition
nouns should take precedence over yours—kit renderers handle this automatically
via `rendererSummary`.

Every summary item has a `type`. A count (`type: 'count'`, the default emitted
by `summaryItems`) reports a kind's `count` (its total in `after` for a
comparison) along with `added`, `removed`, and `modified` counts
(`summaryCounts`). The prior total ("was N") is computed as
`count − added + removed`, so you never send it; hosts cross-check your counts
against their own, and the renderer checks enforce the same numbers.

A fact (`type: 'fact'`) captures a domain finding or metric that no single kind
count expresses:
`{type: 'fact', id, icon?, count, noun, tone?, ids?, added?, removed?, modified?, description?}`.
You can attach a theme icon (`--projections-icon-<name>`), a `tone` (`added`,
`removed`, `modified`, or `neutral`), `ids` (up to
`rendererLimits.summaryFactIds` item or change IDs) to make the fact clickable
as a filter, comparison deltas (either item changes or a net metric
delta—`added` for growth, `removed` for shrinkage—rendered in change colors just
like kind counts), and a tooltip `description` (up to
`rendererLimits.summaryDescription` characters):

```ts
client.summary({
  items: [
    ...summaryItems(init, {selector: {singular: 'rule', plural: 'rules'}, probe: false}),
    {type: 'fact', id: 'enforcing', count: 1, noun: {singular: 'enforcing rule', plural: 'enforcing rules'}, added: 1},
    {type: 'fact', id: 'newly-enforced', icon: 'enforced', count: 1, noun: {singular: 'newly enforced', plural: 'newly enforced'}, ids: ['rule:guard']},
  ],
})
```

Hosts display facts as sent, while renderer checks verify that every entry in
`ids` exists, that single-extraction facts carry no changes, and that `added` or
`modified` never exceed `count`. Because the summary describes the whole
document, emit the exact same summary at every progress value and avoid drawing
a duplicate summary line inside your frame. Hosts ignore unknown item `type`
values so future types remain backward compatible, and older renderers that
never send `summary` continue to work with automatic kind wording. You can also
format the bar as a single sentence with `summarySentence`.

### Comparison modes

Hosts present comparisons in four modes:

<!-- prettier-ignore -->
| Mode | Frames | Progress |
|---|---|---|
| `animated` | one | `progress` runs from 0 (before) to 1 (after), with playback and step holds |
| `side-by-side` | two, before and after | one frame held at 0, the other at 1 |
| `swipe` | the same two, stacked under a divider | as side by side |
| `diff` | one | none: `init.comparisonMode` is `'diff'` and the renderer draws its own static comparison of `before` and `after` |

Declare supported modes in `capabilities.comparisonModes` and in `renderer.json`
(via the Vite helper's `comparisonModes` option). If omitted, the host assumes
`side-by-side`, `animated`, and `swipe` (`defaultComparisonModes`). Your
renderer only chooses _which_ modes it supports: hosts always present them in
the canonical order—diff, side by side, animated, then swipe
(`orderComparisonModes`)—and open in the first supported mode (`diff` if
available, otherwise `side-by-side`, via `defaultComparisonMode`). Listing them
in canonical order in your config keeps things clear. Not every visualization
fits every mode; a text diff, for instance, makes the most sense as a static
comparison and declares only `diff`.

Build `diff` first, because comparisons open in it by default and it is where
reviewers spend their time. It is excluded from the defaults because only your
renderer knows how to lay out the union of both revisions in its own visual
language—rendering `after` alone drops every removed item, so the SDK cannot
synthesize a diff automatically. `projections check` warns when a renderer lacks
diff mode; see the kit's [diff mode helpers](renderer-kit.md#diff-mode) to get
started.

If your animations need more breathing room than the host's default playback
speed, declare `capabilities.pace: {stepMs}` with an integer between 300 and
5000 ms (`rendererLimits.paceStepMs`). Hosts that pace playback by step count
will use that duration (still respecting the user's speed setting and keeping
ownership of progress). The kit's graph canvases declare `graphCanvasPace` (1800
ms per step).

In `diff` mode, the host sends no `progress`, playback, or swipe updates.
`useRenderer` reports progress 1 with `highlighting` 1 (use `isDiff(init)` to
tell modes apart), though a host that disables highlighting may send a single
`progress` with `highlighting: 0`. Selection, hover, controls, annotations, and
filtering (find and "changes only") all work identically across modes.

When syncing scroll containers, `key` identifies the target container—either its
`data-projections-scroll` attribute value or a structural path such as
`div:0>section:2`—and omitting it targets the document itself. Keys must match
`[A-Za-z0-9_.:> -]{1,256}`. Coordinates must be finite with absolute value at
most `rendererLimits.maxCoordinate` (1,000,000), anchor sizes and scroll offsets
must be non-negative, and unknown fields cause the message to be rejected.

Selection IDs match the host's row IDs: in a comparison, use the change ID for a
changed item and the item ID for an unchanged one; in a single extraction, use
the item ID. A `select` `path` is an RFC 6901 JSON pointer into that item (for
example `/data/owner`, `""` for the whole item, with `~0` and `~1` escaping `~`
and `/`), validated by `isPropertyPath`. Sending a `path` without an `id` is
invalid.

Annotations are generic markers—such as comment counts or diagnostic findings—
whose meaning stays in the host while the renderer draws them on items. Each
`AnnotationMark` includes the item's selection `id`, an optional integer `count`
(0 to `rendererLimits.annotationCount`, 1,000,000), an optional short `label`
(up to `rendererLimits.annotationLabel`, 64 characters, used as the accessible
description), an optional `tone` from `annotationTones` (`neutral`, `attention`
for unresolved items, `done` for resolved ones, or `subtle` for outdated ones),
and an optional `shape` from `annotationShapes` (`round`, the default, or
`diamond`, which hosts give structural rule violations). These tones are
intentionally distinct from change colors. Each message holds at most
`rendererLimits.annotations` (10,000) items and replaces all prior markers (an
empty list clears them); unknown fields reject the entire message. When a user
activates a marker, the renderer posts `select` for the item followed by
`annotation` with its ID, leaving the host to decide what UI to open.

<!-- prettier-ignore -->
| Capability | Renderer promises |
|---|---|
| `changeHighlighting` | `'supported'`: it emphasizes changes with `highlighting` |
| `toggleableRelationships` | It honors `options.showRelationships` |
| `drawsRelationships` | Defaults to true: it draws relationships, each marked with its ID in `data-entity-id`. `false` declares it deliberately draws none, or shows them only as structure (nesting, order) |
| `ownTimeline` | It presents its own timeline; the host still owns progress |
| `hover` | It reports `hover` and shows the host's `hover` |
| `anchors` | It reports `anchor` for the selected and hovered entities |
| `scrollSync` | It reports `viewport` and follows `scroll` |
| `filter` | It de-emphasizes or hides items outside the host's `filter` |
| `changesScope` | It lays out only the filter's `scope` in the Changes scope, folding or leaving out the rest. Without it the host opens comparisons on All and offers no Changes scope. Kit renderers passing `MountOptions.scope` declare it |
| `context` | It reads a change's `context` in the comparison; without it the host strips `context` from `init`. Kit renderers declare it |
| `annotations` | It draws the host's `annotations` on visible items, reports `annotation` when one is activated, and reports anchors for visible annotated items |
| `annotationShapes` | It accepts and draws a mark's `shape`; without it the host strips `shape` from `annotations`, and every marker is round. `interactionCapabilities` declares it |
| `properties` | It draws item properties and may report `select` with a `path` |
| `controls` | The controls the host draws for it (see [Controls](../../packages/renderers/sdk/README.md#controls)) |

On the host side, you can rely on three guarantees: messages only arrive from
your parent window on your channel, progress updates are flow-controlled (at
most one unacknowledged update in flight, newer values replacing pending ones,
with a 1 s timeout), and extraction mode always runs at progress 1 with
highlighting 0.

The host enforces strict limits (`rendererLimits`): every message must come from
the frame's window in an opaque origin, carry the right channel, pass strict
validation (unknown types or fields are dropped), stay under 64 KiB, and remain
within 240 messages per second. Any renderer that fails to report ready within
10 s, navigates its frame, or floods the host is terminated, leaving the host's
table and text views available.

### Nesting a built-in renderer

A renderer can embed another built-in renderer inside its own view—for example,
the `gallery` renderer displays each fixture scenario with whichever renderer it
targets. Calling `embedRenderer` asks the host for a built-in renderer document
by name (`client.requestDocument`), mounts it in a sandboxed `srcdoc` frame
inside `container`, forwards `init`, `options`, `select`, and `progress`, relays
any nested `document-request`s through your client, and passes every child
message back to you:

```ts
import {connectRenderer, embedRenderer} from '@githubnext/projections-sdk/renderer'

const client = connectRenderer(handlers, {capabilities: {changeHighlighting: 'supported'}})
const nested = embedRenderer(client, card, {
  renderer: 'graph',
  title: 'Service platform, drawn by the graph renderer',
  init: {mode: 'extraction', extraction, projection: {id: 'platform', title: 'Service platform', renderer: 'graph'}, ...environment},
  onMessage: message => message.type === 'select' && client.select(message.id),
  onFailure: reason => showReason(card, reason),
})
nested.setEnvironment(environment) // follow the host's theme
nested.dispose()
```

Hosts only serve built-in renderers from their own registry. Requesting a custom
renderer, an unknown name, or running in a host that does not supply documents
invokes `onFailure` with the reason. The nested frame inherits your document's
CSP and runs in its own opaque origin, so it has no privileges beyond yours; it
fills `container` (`sizing: 'fill'`) and stays transparent until its first
paint.

## Absent subjects

A revision may not have what a projection describes at all: the workflow a
change adds, or a schema file it deletes. Its extraction is then empty and names
the missing input in `missingInputs`, and reports `presence: "absent"` (see
[presence](../contracts/extractions.md#presence)).
`subjectPresence({before, after})` (from `/renderer/presentation`) says where
the subject exists: `added` (absent before, present after), `removed`, `absent`
(on both sides, or in the one extraction), `present` or `unknown`, with each
absent side's missing inputs. It reads each side with `presenceChange` from
`/schemas`, the engine's rule: a reported `presence` wins, and an extraction
that omits it is inferred absent when it names missing inputs and has no items.

Kit renderers receive it as `RendererProps.presence`. In a held pane (side by
side or swipe) and for one extraction, the shell draws `AbsentDomain` for an
absent revision instead of the component: "Workflow not added yet" before a
change that adds it ("`v2-router.yml` doesn't exist at this revision. This
change adds it."), "Workflow removed" after one that removes it, and otherwise
"No workflow at this revision". Name the subject with `MountOptions.subjectNoun`
(`workflow`); without it the titles are "Not added yet", "Removed" and "Not in
this revision", which a renderer can [reword](renderer-kit-words.md). One that
draws its sides through a transition draws `AbsentDomain` where it would say it
is empty; one whose empty state already says why sets `absent: 'renderer'`.

## Theme tokens

Both `init.theme` and `environment.theme` carry `{colorMode, version, tokens}`,
where `version` identifies the token set (`themeTokenSetVersion`, currently 0).
Token set 0 defines light and dark defaults for every token below
(`defaultThemeTokens(colorMode)`). `resolveThemeTokens(theme)` fills in anything
a host omits, and `applyEnvironment` writes the full resolved set as
`--projections-<name>` CSS custom properties so your renderer can count on every
token existing.

Different hosts map their own design systems onto these names—the default UI
uses shadcn's neutral palette, VS Code maps its theme variables, and the GitHub
Copilot app's canvas viewer maps its canvas theme variables
(`copilotCanvasThemeTokens`). Every mapping preserves the contrast guarantees
and keeps change colors and the categorical palette consistent:

- **Surfaces** — `color-bg` (canvas), `color-bg-subtle`, `color-bg-inset`, and
  `color-bg-overlay`.
- **Text** — `color-fg`, `color-fg-muted`, `color-fg-subtle`, and
  `color-fg-on-emphasis`.
- **Stacked surfaces** — Ordered by elevation: `color-surface-canvas` (the stage
  behind cards) < `color-surface-raised` (a card) < `color-surface-header` (a
  card header band), alongside `color-surface-inset` (recessed columns like a
  line-number gutter or vacant space), with clear tonal steps in both modes.
- **Borders** — `color-border`, `color-border-muted`, `color-border-emphasis`,
  and `color-divider`. Use `color-divider` wherever two stacked surfaces meet (a
  card edge or band rule, guaranteed at least 3:1 against both), and reserve
  `color-border` for quieter rules between rows.
- **Accent and focus** — `color-accent`, `color-accent-muted`,
  `color-accent-emphasis`, and `color-focus`.
- **Changes** — `color-{added,removed,modified,moved}`, each paired with
  `-muted` (subtle fill), `-border` (a matching border at 3:1 or higher against
  both the raised surface and canvas, so tinted regions always have a crisp edge
  rather than a bare fill), `-highlight` (a stronger fill behind plain
  `color-fg` text for word-level diffs), and `-emphasis` (a solid fill behind
  `color-fg-on-emphasis`).
- **Highlight** — `color-highlight`, a neutral fill behind plain `color-fg` text
  for hover emphasis and find matches.
- **Categorical palette** — `chart-1` … `chart-16`, sixteen distinct hues tuned
  to sit comfortably on the theme canvas (chroma kept well below change colors,
  uniform lightness band; see
  [Languages](../../packages/renderers/sdk/README.md#languages)), each at least
  3:1 against `color-bg` and none gray (use `color-border-emphasis` for
  "other"). `chart-1` … `chart-8` stay clear of change hues (green, red, amber,
  violet), making them safe for non-change categories; for programming
  languages, use `/languages` instead.
- **Type** — `font-family`, `font-family-mono`, `font-size-xs`, `font-size-sm`,
  `font-size`, `font-size-lg`, `font-size-xl`,
  `font-weight-{normal,medium,semibold,bold}`, `line-height-tight`,
  `line-height`, and `line-height-relaxed`. The default families start with
  Projector Sans and Projector Mono, fonts the SDK bundles (`fonts.css`, which
  the kit's `base.css` imports), so text looks the same on every machine; see
  [Fonts](../../packages/renderers/sdk/README.md#fonts).
- **Spacing** — `space-1` (4px) … `space-8` (48px).
- **Shape** — `radius-sm`, `radius`, `radius-lg`, `radius-full`, `border-width`,
  and `border-width-thick`.
- **Elevation** — `shadow-sm`, `shadow-md`, and `shadow-lg`.
- **Controls** — `control-height-sm`, `control-height`, `control-height-lg`,
  `focus-ring-width`, and `focus-ring-offset`.
- **Labels and badges** — `label-font-size`, `label-font-weight`,
  `label-height`, `label-padding-x`, and `label-radius`.

In the kit, these are aliased to `--stage`, `--raised`, `--band`, `--inset`,
`--divider`, and `--{green,red,amber,violet}-border`; `--raised-soft`, halfway
between `--stage` and `--raised`, is a quieter card's fill. Change regions use
`pk-region` with `data-change` (scaling both fill and edge by `--emphasis`), and
vacant space uses `--pk-vacant` hatching.

For inline styles, `token` emits type-checked CSS variable references so typos
fail at compile time: `token.color('fg-muted')`, `token.space(2)`,
`token.fontSize('sm')`, `token.fontWeight('semibold')`, `token.radius('sm')`,
`token.chart(index)`, or `tokenVar(name)` for any token. Automated checks keep
these honest: `palette`, `type-scale`, and `spacing` verify that painted values
come from tokens, `stage-surface` checks that the stage background uses
`color-surface-canvas`, and `stage-insets` ensures top-level cards, panels, and
tables share a uniform inset from all four frame edges, and `stage-frame` that
the host's frame stays the stage's only edge and the document its only vertical
scroller: no border, outline or ring around the whole stage, and no fixed-height
root scrolling inside the document, and `foot-clear` that content scrolls clear
of what the host overlays at the frame's foot (`stage-inset-bottom`): a
document's end, a fitted drawing's last row and a revealed item (see
[renderer testing](../../packages/renderers/testing/README.md)). When the host
selects an item, the SDK scrolls it into view: centred when it fits, from its
start when it is taller than the frame (at the document's `scroll-padding-top`,
the stage's top padding in the kit), so a long group opens on its header, and
clear of the foot (at its `scroll-padding-bottom`, which the kit sets to the
stage's bottom padding).

Hosts can pass up to 256 tokens, with lowercase kebab-case names and values of
at most 512 characters. Future token set versions will only add new names.

### Icons

Renderers always request icons by semantic meaning rather than by glyph name.
The shared vocabulary (`iconNames`) covers:

- **Change and status icons:** `added`, `removed`, `modified`, `renamed`,
  `moved`, `warning`, `error`, `breaking`, `info`, `unknown`, `additive`,
  `compatible`, `upgraded`, `downgraded`, `changed`, `enforced`, `unenforced`,
  `include`, `exclude`, `visible`, `hidden`, `expand`, `collapse`, `rescoped`,
  `settings`, `agent`, `replace`, `redeploy`, `import`, `read`, `blocked`, and
  `varied` (drawn in neutral text color beside a change status when a volatile
  value shifted beyond tolerance).
- **Marks**, a table's answers: `check` (yes), `search` (found) and `x` (no).
- **Subjects** (`subjectIconNames`: what kind of thing a section holds or a card
  is, shown before a section's title or a card's kind word, never in its place):
  `host` (a service, app or server, or the nodes a system runs on), `policy`,
  `workload` (a container, image or workload), `credential` (a secret, key or
  token), `process`, `file`, `network`, `module` (a module, library or loadable
  extension), `bytecode`, `namespace`, `application`, `route` (an HTTP route or
  endpoint), `command` (a CLI command or script), `package` (a dependency, crate
  or gem), `table` (a database table), `schema` (a database or store), `event`
  (an event, message or topic), `job` (a CI job or pipeline step), `symbol` (a
  function, type or API member), `page` (a UI page or view), `plugin` (a plugin
  or adapter), `setting` (a config key or flag), and `other`. See
  [subject icons](renderer-kit-type.md#subject-icons) for where they go.
- **Projection pipeline parts:** `extractor`, `comparator`, and `renderer`
  (custom Projections marks built around a dot representing an extraction, with
  converging strokes, a split pair of dots, or outgoing strokes).

Each icon is exposed as a theme token `icon-<name>` whose value is a
percent-encoded SVG data URL (`url("data:image/svg+xml,…")`, up to
`iconTokenLength` characters, validated with `isIconValue`). The defaults are
Lucide glyphs; the subjects follow the metaphors of GitHub's Octicons in
Lucide's drawing, so a GitHub-styled host can send Octicons in their place.

Change kinds, planned actions, `breaking` and the marks (`badgeIconNames`) are
rendered as badges—a solid disc with the glyph cut out—while every other icon is
an outline glyph. Because of that distinction, a secondary note after a change
status (such as a comparator's "Scope changed" note) should always use an
outline icon rather than a change-kind badge.

Badge glyphs are authored directly by the SDK and stay identical across hosts
(both the default UI and VS Code pass them through untouched), because scaling
an arbitrary icon set's glyph into a disc breaks its stroke weight and optical
centering. Each badge is drawn in a 24-unit box (a radius-11 disc at the center)
with a uniform 2.75-unit stroke (1.83px at 16px), round caps and joins, no
transforms (a dot is a zero-length stroke), and its inked bounding box centered
on (12, 12) within an 8-unit radius. Margins are balanced optically rather than
by bounding-box weight so arrowheads point cleanly; `moved`, `upgraded`, and
`downgraded` are quarter-turn rotations of the same drawing, while `redeploy` is
the one exception, placing its arrowhead where its concentric ring demands. Any
host supplying custom badge glyphs must uphold these rules, which the kit's
browser suite (`packages/renderers/kit/browser/badges.spec.ts`) verifies in
pixels.

To render an icon inside a frame, put `data-icon="<name>"` on an element and
include `@githubnext/projections-sdk/renderer/icons.css` (already bundled with
the kit's styles). It masks `--projections-icon-<name>` in `currentColor` at 1em
square so the icon automatically inherits the adjacent text's size and color.
Always set `aria-hidden="true"` and pair the icon with visible text—never rely
on an icon alone to convey meaning. The renderer CSP already permits `data:`
images for masks.

Outside a renderer frame (such as in a host's own summary bar), where icons.css
is not loaded, call `iconMaskStyle(name)` to get the equivalent inline style
properties—referencing the icon token, and for badges combining the disc
(`--projections-icon-badge`, defaulting to `badgeDiscValue`) with the cut-out
glyph. Give the element explicit dimensions and a `currentColor` background;
unknown icon names render nothing.

Icons the SDK draws itself (`variantIconNames`: change kinds, version changes,
planned actions, `breaking`, marks) come in three variants (`iconVariants`):
`filled`, the default badge; `outline`, the glyph in a ring
(`outlineIconValues`); and `bare`, a glyph set on Lucide's grid
(`bareIconValues`). Ask with `data-icon-variant`, the kit's `<Icon variant>` and
`<SvgIcon variant>`, or `iconMaskStyle(name, variant)`. Hosts can replace the
ring (`--projections-icon-ring`) and glyphs (`--projections-icon-<name>-outline`
and `-bare`). Summary bars draw facts' icons bare; card statuses stay filled.

By default, the SDK ships Lucide icons (ISC) alongside its badge glyphs. Hosts
with their own icon set swap in their outline icons—VS Code supplies codicons—so
renderer icons blend right into the host UI. Hosts override icons like any other
token (`hostTheme(mode, {'icon-warning': svgIconValue(svg)})`), and embedders or
renderer authors can override `--projections-icon-<name>` in CSS or set
`--projections-icon` on an individual element.
