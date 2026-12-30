# Renderer frame protocol

Every renderer ships as a static bundle: a single self-contained `index.html`
and a `renderer.json` manifest
(`{"format": "projections.renderer", "version": 0, "name", "title", "handles"}`,
with optional `comparisonModes`, `accepts`, `nouns` and `nests`). `accepts`
declares which extractions the renderer can display, with each entry naming a
domain `schema` and an optional `vocabulary` the extraction must declare (for
example,
`[{"schema": "architecture/v0", "vocabulary": "dependency-injection/v0"}]`). If
`accepts` is omitted, the renderer accepts any extraction. Hosts never send a
renderer an extraction it doesn't accept—instead, they explain what the renderer
supports and fall back to the built-in renderer for that extraction or to the
table view. Renderers always receive every entity and relationship with `data`
populated (`{}` when omitted in the extraction).

Hosts load the bundle inside `<iframe sandbox="allow-scripts">` with an opaque
origin and a content security policy that grants no sources at all
(`connect-src 'none'`, `sandbox allow-scripts`). The URL fragment carries a
per-frame `channel` nonce, the host `origin`, and the host's `color` mode
(`light` or `dark`). To prevent an unthemed flash on first paint, hosts keep the
frame hidden until it acknowledges its first `rendered` message (or reports an
`error`). Before `init`, the renderer stays transparent and draws nothing; both
its root and the iframe element set `color-scheme: light dark` so the browser
never paints an opaque backdrop due to a scheme mismatch.

All communication uses `postMessage` envelopes shaped as
`{"projections": 0, "channel", "type", …}`. Hosts only accept messages from the
frame's window, from an opaque origin, and on the expected channel, and validate
every message strictly: a known type, no unknown fields, values in range, at
most 64 KiB, and at most 240 messages per second. The renderer initiates the
handshake by sending `ready`.

**Host to renderer messages:**

- `init` starts the frame with either `mode: "extraction"` and `extraction`, or
  `mode: "comparison"` with `before`, `after`, `comparison`, and optionally
  `review`, the engine's review of the comparison
  (`{status, reviewable, content, identity, variation}`; a malformed one refuses
  the `init`). It also includes `projection {id, title, renderer}`,
  `theme {colorMode, tokens}`, `reducedMotion`, `locale`, and optional `pane`
  (`before` or `after`), `sizing` (`content` or `fill`), `selectable`, `medium`,
  `messages`, `generation`, a number the host gives each `init` it sends,
  `paintSize` (`true` when the host reads the size each paint was made at; see
  `rendered`) and `extendedNouns` (`true` when the host reads a summary noun's
  `definition`; see the summary bar below).
- `messages`, in `init` and `environment`, is words from catalogs above the
  renderer's own (decision 0099): `definition`, a map from each BCP 47 locale of
  the frame's chain (`localeChain(locale)`: `pt-BR`, `pt`, `en`) to the
  definition's catalog in it. A key that starts with `/` is a JSON Pointer to
  the definition's own text (`/title`, `/presentation/noun`,
  `/presentation/kinds/<kind>/noun`,
  `/presentation/kinds/<kind>/fields/<field>/phrase`), worded as plain text or,
  for a noun, as `{forms, cases?, variants?, gender?, traits?}` with `forms` by
  CLDR plural category (`other` required). Any other key is a kit or renderer
  message ID the definition rewords for its projection, in MessageFormat 2. The
  kit resolves each message in the chain's order (the renderer's
  `MountOptions.messages` first, then at each locale the definition's catalog,
  the renderer's and the kit's), and `localizedProjection` reads the
  definition's text, else the English in `projection`. A malformed entry is
  dropped, never the message; a host that sends none leaves the English.
- `progress` drives animated playback with `progress` (0–1), `highlighting`
  (0–1), and `direction` (±1).
- `select` sets the active selection to `id` or `null`, with an optional `path`
  naming a property of the item (an RFC 6901 pointer into its `data`).
- `options` passes `options {showRelationships?, …}` for the renderer's
  settings.
- `viewport` reports the frame's `width` and `height`.
- `environment` updates `theme`, `reducedMotion`, `locale`, and optional `pane`,
  `sizing`, `selectable`, `medium` and `messages`. `selectable: false` disables
  selection for read-only views such as embeds or static images. The host sets
  it for the whole view so every pane receives the same value, and sends no
  `select` or `hover` messages. `medium: 'static'` says the frame is drawn as a
  static image or recording (the CLI's `--png`, `--apng` and `--frames`) rather
  than shown to a person: nothing can be clicked, zoomed or scrolled. It changes
  nothing by itself; a renderer can use it to leave out controls that only act,
  or to open at a readable size rather than fitted. Absent or `interactive`, the
  view is live. The SDK marks a static frame's document root
  `data-medium="static"`, and kit renderers read it with `useMedium()`. The
  kit's `Control` is a button that does this already. Declare any other control
  that only acts once, where it is defined, with the React SDK's `Interactive`
  (the kit exports it too):
  `<Interactive still={<span>28 unchanged packages</span>}>…</Interactive>`
  draws the control in a live view and, in a static one, its static form (what
  it says, without the call to act) or nothing. It chooses as it renders, so the
  layout is the medium's own. It wraps SVG as readily as HTML, and a renderer
  without the kit provides the medium around what it draws, from `useRenderer()`
  (whose `environment` is undefined until `init`):
  `<Medium value={renderer.environment?.medium ?? 'interactive'}>`. The host's
  own chrome uses it the same way: Show all and the summary bar's "…" aren't
  drawn in an image.
- `hover` * relays the hovered entity (`id` or `null`) from any pane.
- `scroll` * asks a container to scroll to `x`, `y` (CSS px), with an optional
  `key`, to mirror another pane.
- `action` notifies the renderer that someone triggered a declared `action`
  control (`id`).
- `filter` * carries `query`, `changesOnly`, and `ids` (the selection IDs
  matching the summary filter and find, so the renderer can dim the rest, or
  `null` when nothing is dimmed), plus an optional `scope` listing the IDs laid
  out in the Changes scope (older hosts sent the scope in `ids`).
- `annotations` * supplies
  `items [{id, count?, label?, tone?: "neutral" | "attention" | "done" | "subtle"}]`
  to draw markers on items, replacing any earlier set.
- `document` answers a `document-request` with `renderer` and either `html` or
  `error` (see nested renderers below).

**Renderer to host messages:**

- `ready` announces the frame is ready along with
  `capabilities {changeHighlighting: "supported" | "none", toggleableRelationships?, drawsRelationships?, ownTimeline?, hover?, anchors?, scrollSync?, filter?, changesScope?, context?, groups?, annotations?, properties?, controls?}`.
- `controls` replaces the declared `controls` list.
- `control` reports that someone changed a declared control from inside the
  renderer (`id`, `value`), which the host applies as a settings change.
- `rendered` confirms the frame painted a given `progress`. When the host
  numbered its `init` messages (`generation`), `rendered` carries the generation
  of the document it painted, and the host drops an acknowledgement of an
  earlier one. The SDK's client adds it: `rendered(progress, init)` echoes the
  generation of the `init` payload it painted (the SDK's React hooks pass it),
  or without one the latest it received. When the host's `init` sets
  `paintSize`, `rendered` also carries `size {width, height}`: the frame's size
  in CSS px (the renderer document's viewport) when it was painted. A host that
  captures the frame (`--png`) waits for a paint at the size the frame has now,
  since a frame the host resized shows the old drawing until its renderer paints
  again. The SDK's client adds it: it reports the size from before a resize
  until the frame has painted since, and once it has, acknowledges the last
  paint again, unless the renderer says it holds its acknowledgement
  (`acknowledgeResizes`, a function the kit gives while it lays out again) or
  never wants it (`false`). An acknowledgement made before the resize is painted
  is still sent again once it is. Hosts that don't set `paintSize` get no
  `size`, which they would refuse.
- `select` reports a selection change (`id` or `null`, plus optional `path` for
  renderers declaring `properties`).
- `annotation` * fires when someone activates an item's annotation marker (`id`)
  after selecting it.
- `legend` sends an optional `title` and
  `items [{label, token? | color?, shape?: "square" | "circle" | "line" | "dashed" | "dotted"}]`
  so the host can draw a single shared legend outside the panes. `token` names a
  theme token and `color` is a plain CSS color; hosts that can't draw a `dotted`
  line draw it `dashed`, and an empty list clears the legend.
- `summary` provides `items` for the host's summary bar (described below)—each
  either a count
  `{type?: "count", collection?: "entities" | "relationships", kind, noun {singular, plural}, count, added?, removed?, modified?}`
  or a fact
  `{type: "fact", id, icon?, count, noun {singular, plural}, tone?: "added" | "removed" | "modified" | "neutral", ids?, added?, removed?, modified?, description?}`.
  Sending no items hands wording back to the host.
- `scope` lists, in `context`, the unchanged items a renderer draws in the
  Changes scope beyond the comparison's own (its changes and their context) to
  place its changes (a changed package's dependents, the item a changed part
  belongs to), at most `rendererLimits.filterIds`. Hosts don't count them among
  what the Changes scope hides and list them in their own views of it, but the
  `filter`'s `scope` they send stays the comparison's. Each report replaces the
  last, and an empty list says the renderer adds nothing. Kit renderers send it.
  A renderer that doesn't honor the Changes scope hides nothing, so it has no
  effect there.
- `drawn` (required) says how much the renderer draws now, for the document,
  `filter` and options it was last sent: `items`, what it lays out to be read on
  its own (each card, row, group or band once, a fold or summary that stands for
  many items counting as one, and nothing folded away, outside the Changes scope
  or past its own limits), and `changes`, how many of those it draws as a change
  (in an added, removed or modified style, presenting changes folded into them,
  or joined by a changed relationship it draws), at most `items`. Both are
  non-negative integers. Relationships aren't counted: they are read with what
  they join. Send it before the `rendered` that acknowledges the paint it
  measures, so a host that reads it once a paint is acknowledged reads that
  paint's; each report replaces the last, and a new document clears it. It is
  how hosts and tools judge whether a picture can be read: `projections adopt`
  bookmarks a change whose comparison changed hundreds of items when its picture
  draws few enough changes. Hosts never count what is on the page instead. A
  renderer must send it for every document it presents, before the first
  `rendered` of that document: one that acknowledges a paint without having sent
  `drawn` for that document breaks the contract. Hosts show that as a renderer
  diagnostic beside the picture (`paneDiagnostics`), the renderer checks fail it
  (`drawn-reported`), and tools fall back to the comparison's own counts, naming
  the breach. The SDK's build records its version in the bundle as
  `<meta name="projections-renderer-sdk" content="0.12.1">`: the SDK's semver
  version (a release, with an optional prerelease and build), of at most 64
  characters; any other content is ignored, as if the bundle recorded none. The
  development server writes the same meta into the page it serves, and
  `@githubnext/projections-renderer-sdk/protocol` exports its name as
  `sdkVersionMeta`. So the check says to rebuild only a bundle built with an SDK
  before 0.4.0, which didn't send `drawn` (or, recording no version, one whose
  script never sends it); otherwise it says the renderer drew nothing it reports
  for the document's entities, naming their kinds. Kit renderers send it
  automatically: the kit's cards, table rows, groups that present an item,
  folds, grids and graph canvas each report what they draw, and a renderer
  reports anything else it lays out with `useDrawnPart` or `useDrawnItem`. A
  picture that draws nothing (an empty or absent revision) sends
  `{items: 0, changes: 0}`. Hosts before it (Projections 0.3.6 and earlier) drop
  it as an unknown message, so a renderer can send it to any host.
- `details` gives the renderer's own presentation of a selected item, for the
  host's details of it (its detail card and docked details) instead of the
  item's raw `data`: `id`, the selection ID it describes, and `sections`
  `[{title?, items}]`, each item a `passage {text, before?}` (protocol prose; a
  `before` that differs is Before's wording, which hosts show as a word diff), a
  `line {text, change?, before?}` (consecutive lines are one list; `change` is
  `added`, `removed` or `modified`, and only a modified line has `before`, its
  old wording) or a `field {label, value, font?, change?, before?}` (a named
  value, `font` `text` or `code`). At most `rendererLimits.detailsSections`
  sections of `detailsItems` items, titles and labels up to `detailsLabel`
  characters and text up to `textLength`. Hosts drop an item of a `type` they
  don't know, keeping the rest; anything else invalid refuses the message. Each
  report replaces the last, and a new document clears it; hosts show it only
  while its `id` is selected (in two-pane modes, the after pane's), lead their
  details with it in their own design, and keep the raw fields a disclosure
  away. No sections says the renderer has nothing of its own for the item, and
  the host shows its own details. Send it for the selection whenever the
  selection, the document or the options change what it says; the SDK's
  `client.details` cuts text to its limits and drops items past what fits one
  message, and kit renderers send it from `details` in their mount options.
  Hosts before it (Projections 0.3.6 and earlier) drop it as an unknown message,
  so a renderer can send it to any host.
- `height` reports the content height in `px`.
- `steps` reports `ends` (increasing progress stops where the host can pause)
  and optional `slots` (the number of step slots the presentation spans, used to
  compute the default pace).
- `open` asks the host to open `path` at an optional `line`; the host decides
  whether to navigate.
- `error` reports a fatal `message`.
- `hover` * reports the entity under the pointer or focus (`id` or `null`).
- `anchor` * reports an item's `id` and `rect {x, y, width, height}` in the
  frame's viewport (CSS px), or `null` if it isn't visible.
- `viewport` * reports that someone scrolled a container to `x`, `y` (with
  optional `key`).
- `document-request` asks the host for a built-in `renderer` document by name
  (or a name its bundle handles, like `dag`, matching
  `^[a-z0-9][a-z0-9-]{0,63}$`) to run nested (see below).

**Nested renderers.** A renderer can embed another renderer inside itself—for
instance, `gallery` renders each fixture scenario with the renderer that
scenario names. To do this, the outer renderer sends `document-request` with a
**built-in** renderer name, and the host replies with `document`, carrying
either `html` (the bundle's `index.html` exactly as the host would load it into
its own frame, including editor webview script nonces) or an `error` explaining
why it couldn't supply one. The host only looks up names in its built-in
registry—never URLs or paths—and rejects custom renderers, unknown names, or all
requests if it doesn't serve nested documents. Invalid renderer names are
dropped. The outer renderer loads the returned HTML in
`<iframe sandbox="allow-scripts" srcdoc>` and speaks this same frame protocol as
its host (the SDK's `embedRenderer` handles both). Because a `srcdoc` frame
inherits the outer frame's CSP and receives its own opaque origin, a nested
renderer cannot access anything the outer one cannot; its URL fragment is set
from inside the document before it connects. Since built-in renderers are
Projections' own code and only receive data the outer renderer already has,
nesting them introduces no new trust requirement.

A custom renderer declares the built-in renderers it nests in its manifest's
`nests` (by name, or a name one handles; `rendererConfig`'s `nests` writes it).
A page that carries a custom renderer for a pull request's Artifacts tab, which
GitHub limits to 16 MiB, carries only those built-in renderers besides the one
for the extraction's schema, so a request for an undeclared one gets an `error`
there. An `--html` page, and the CLI's own hosts, still carry and supply every
built-in renderer.

**Summary bar.** Hosts render a compact summary bar across every projection
view, whether showing a single revision (`12 workspaces · 18 dependencies`) or a
comparison (`12 workspaces +1 −1 · 18 dependencies +2`). Clicking any figure
filters the view to those items, just like "changes only". Renderers control the
bar's vocabulary through an optional `summary` message listing figures in
display order, each with a `type`:

- `count` (the default when `type` is omitted, and always sent by the kit)
  displays a kind the renderer wants highlighted (`kind`, plus `collection` if
  an entity kind and a relationship kind share a name) along with a `noun` for
  singular and plural counts. `count` is the total in the extraction (or in
  `after` for a comparison), while `added`, `removed`, and `modified` tally
  comparison changes of that status whose item has that kind (using the `after`
  item for additions and modifications, and the `before` item for removals),
  omitted when zero or for a single extraction. The prior total ("was N") is
  derived as `count − added + removed`, so it is never sent. Hosts compute their
  own counts for the named kinds, and the renderer checks verify that the
  renderer's numbers match. To a host whose `init` sets `extendedNouns: true`, a
  noun that is the definition's adds `definition`, the JSON Pointer to it
  (`/presentation/kinds/table/noun`), and the host words the figure from the
  definition's catalogs in the viewer's language, its form for each count
  included. Hosts before it refuse a noun with anything but `singular` and
  `plural`, and the whole summary with it, so a renderer sends `definition` only
  to a host that sets the flag. The kit does, and leaves the references out of a
  summary they would push over the message's size.
- `fact` highlights a domain finding that no kind count captures
  (`2 breaking changes`, `1 newly enforced`, `3 to replace`,
  `18 major upgrades`) or a measure that isn't a kind (`39,882 lines of code`).
  It has a stable `id`, an optional `icon` (a theme icon token name matching
  `^[a-z][a-z0-9-]{0,63}$`, drawn via `--projections-icon-<name>`), its `count`
  and `noun` (singular for 1), an optional `tone` that colors only the figure,
  and optional `ids` (at most `rendererLimits.summaryFactIds` entity,
  relationship, or comparison change IDs) so clicking it filters to those items.
  In a comparison, optional `added`, `removed`, and `modified` show how that
  fact changed, rendered in change colors just like a count—either how many
  counted items arrived, left, or changed, or for a per-revision measure its net
  delta (`added` for growth, `removed` for shrinkage), preserving
  `count − added + removed` as the previous value
  (`39,882 lines of code +2,056`, `1 enforcing rule +1`). Those delta numbers
  don't act as filters. An optional `description` (up to
  `rendererLimits.summaryDescription` characters) provides a one-sentence
  tooltip and accessible description, such as the rules behind the
  classification. Hosts render facts as sent—with muted icon and text unless
  `tone` is set, and the SDK's drawn icons (`variantIconNames`) in their bare
  variant (`iconMaskStyle(name, 'bare')`). Renderer checks verify each fact's
  shape, confirm its `ids` exist, ensure single-extraction facts carry no
  changes, and check that added or modified counts don't exceed `count`.

The summary represents the entire document rather than a single pane or
animation timestamp: renderers emit the same summary at every progress value,
and in side-by-side mode the host uses the after pane's summary. Renderers
should not draw their own summary or statistics bar—anything they would count
belongs in the host's bar so it stays consistent across the renderer, table, and
text views (where the text view opens with the bar's sentence). Visual keys
(color or line-style legends), notices about what's on screen
(`Showing 24 of 30`), and per-item badges still belong in the drawing.

To keep future types additive, hosts drop any summary item whose `type` they
don't recognize and keep the rest; any other invalid item rejects the entire
message. Renderers that don't send `summary` (such as older v0 bundles) still
get a summary bar, with the host generating labels from each kind name
(`depends-on` → dependencies, `devDependencies` → dev dependencies, `workspace`
→ workspaces). A summary may contain at most `rendererLimits.summaryItems`
figures, naming each count `kind` once per collection and each fact `id` once,
with nouns up to `summaryNoun` characters.

**Theme tokens.** `theme` has the shape `{colorMode, version, tokens}`. Token
set 0 (`version: 0`) defines surfaces, text, borders, accent and focus colors,
change colors for added, removed, modified, and moved (each with muted,
highlight, and emphasis variants), a neutral highlight, a 16-color categorical
palette whose first eight hues stay distinct from change colors, and scales for
typography, spacing, radii, borders, shadows, control heights, focus rings, and
labels. Every token ships with both light and dark defaults so renderers can
depend on all of them. See the
[renderer SDK](../guides/renderer-sdk.md#theme-tokens) for the complete token
list.

**Controls.** Renderers declare custom settings controls (`choice`, `toggle`,
`range`, `action`) in `capabilities.controls` or later via a `controls` message.
The host renders them using its own design system, forwards their current values
in `options` keyed by control `id`, and sends `action` for one-shot triggers.
Control declarations are validated strictly and rejected as a whole if invalid.
If interaction inside the renderer also updates a control (for example, clicking
a sortable column header to change the sort), the renderer posts `control` with
the `id` and new value. The host applies it just like a change made in its own
menu—persisting it, updating the UI, notifying its embedder, ignoring
out-of-range values, and sending back the updated `options`.

\* Messages marked with an asterisk are capability-gated. Hosts send `hover`,
`scroll`, `filter`, and `annotations` only to renderers declaring `hover`,
`scrollSync`, `filter`, and `annotations`, respectively. Likewise, renderers
send `anchor` only when declaring `anchors` (for selected, hovered, and
annotated items) and `annotation` only when declaring `annotations`. Without
these capabilities, comparison modes still share selection and simply skip hover
sync, connectors, and scroll mirroring. Hosts include a comparison's change
`context` in `init` only for renderers declaring `context`, and its `groups`
only for renderers declaring `groups`, stripping them for others that may
validate against an older closed schema. Hosts open a comparison on the Changes
scope, offer the scope switch and say what the scope hides only for renderers
declaring `changesScope` (with `filter`); others open on All, as a renderer that
ignores the filter's `scope` draws everything. Selection and hover IDs are
always comparison row IDs—either a change's ID or an unchanged item's own ID—so
the same entity shares one ID across before and after frames, while items
present in only one revision have no counterpart. A scroll `key` is the scrolled
element's `data-projections-scroll` value or a structural path, and is omitted
for the document itself.

**Targets.** Hosts convert between selection IDs and
_targets_—`{kind: "entity" | "relationship", id, side: "before" | "after", path?}`—which
address extraction items (and optionally a property) by their own identity on
one side of a comparison rather than by change or row IDs. A single row can map
to different items on each side: several items for a rename, split, or merge;
only `before` for a removal; and only `after` for an addition. Single-revision
extractions only have `after`. Targets make it straightforward for embedders to
attach data like comments to specific items (see the
[guide](../guides/embedding.md#building-commenting-on-projections)).

**Host settings** are shared across every projection: change highlighting
(`animated`, which fades with progress to zero at both endpoints, `on`, or
`off`), "changes only", "varied only", "regenerated only", find, renderer
selection among compatible bundles, playback speed, and comparison mode. Hosts
pass find, "changes only", "varied only", and "regenerated only" down to
renderers via `filter` ("varied only" passes the IDs of items that varied within
tolerance, and "regenerated only" passes the IDs of items whose generated values
were reworded from an equal basis, both with `changesOnly` set to false).
**Renderer settings** are the controls declared by the renderer itself. A
definition's `presentation` block supplies initial values for both.

**Volatile variation** is always shown neutrally. Renderers receive each
change's `varied` array alongside the comparison. An item that varied only
within tolerance (`unchanged` with `varied`) must render identically to an
unchanged item—no emphasis, status badge, or motion at any progress value or in
diff mode (enforced by the `highlight-scope` and `diff-neutral` checks). A
`modified` change with a `varied` value beyond tolerance displays the `varied`
icon token beside its status in a neutral color, labelled "Volatile field
changed beyond tolerance". Hosts surface unchanged items with non-generated
volatile variation via a neutral "N varied within tolerance" toggle for "varied
only", and in the detail view list each varied path with its values and either
"within tolerance" or "beyond tolerance (volatile)".

**Generated values** are also presented neutrally and clearly labelled. Every
[generated](extractions.md#generated-values) field carries a muted **Generated**
mark (the `generated` icon alongside the label) so readers never confuse it with
an extracted fact. A change whose generated values were reworded from an equal
basis stays `unchanged` and renders as unchanged; hosts surface these via a
neutral "N regenerated" toggle for "regenerated only" (passed to renderers as
filter IDs just like "varied only"). Its detail card displays the After text
with the `varied` icon, "Regenerated from the same inputs", and a toggle to view
Before's wording—never a word diff. When the basis actually moved, the card
explains why ("Regenerated because the input changed", showing verbatim parts
like a model ID with their old and new values) and shows both passages side by
side with a word-diff toggle for strings (non-string values display as JSON). A
generated value beyond its basis does not show a volatile marker. Toggles swap
layers inside a single grid cell to avoid layout shifts, and the basis itself is
surfaced only through its value rather than listed as a separate field.

**Comparison modes** are managed by the host:

- **Animated** renders a single frame driven by `progress`.
- **Side by side** renders a before frame (`progress` 0) and an after frame
  (`progress` 1), both with `highlighting` 1 when change highlighting is on.
  Both frames receive the host's `select` and `hover` messages so the selected
  item is styled in both. If the selected item is off-screen in the opposite
  frame, that frame scrolls it into view (without mirroring that scroll back)
  and briefly pulses it (`data-projections-pulse`, skipped under reduced
  motion). Annotations appear in both frames. Hosts do not draw a connector or
  offer a connector toggle by default, though a host that opts in (`connector`)
  draws one between the selected entity's anchors across the two frames.
- **Swipe** overlays the same before and after frames behind a draggable divider
  and mirrors each frame's `viewport` scroll to the other via `scroll`.
- **Diff** renders a single frame whose `init` includes
  `comparisonMode: 'diff'`, letting the renderer draw its own static comparison
  of `before` and `after`. The host sends no `progress` and hides playback and
  swipe controls, except for sending
  `{progress: 1, highlighting: 0, direction: 1}` when highlighting is switched
  off (and `highlighting: 1` when turned back on).

Renderers declare their supported modes in `capabilities.comparisonModes` and
`renderer.json`; if omitted, hosts assume `side-by-side`, `animated`, and
`swipe`. Hosts list modes in a fixed order—diff, side by side, animated,
swipe—and open in the first supported mode in that order (diff whenever
supported, otherwise side by side), preserving the user's chosen mode whenever
the renderer supports it. Hosts only offer modes the renderer declares, falling
back to the default if a chosen mode or `presentation.mode` is unsupported,
including when switching renderers.

The [renderer SDK](../../packages/renderers/sdk/README.md) implements the
renderer side of this protocol.
