# Renderer kit components

## Presentation helpers and components

The kit bundles a set of presentation utilities and React primitives so you do
not have to reinvent change emphasis, legends, summary bars, or styling rules:

- **Step-scoped emphasis.**
  `stepEmphasis(schedule, progress, highlighting, pane?)` (passed to components
  as `emphasis`) scopes change emphasis to each change's own step. A change
  stays neutral until its step's window opens (following the schedule's
  traversal direction so reverse orders mirror it), then takes the host's
  highlighting (0 at both endpoints) without pre-tinting later changes. In a
  held side-by-side or swipe pane (`pane`), every visible change receives the
  host's highlighting equally so Before marks removals and After marks
  additions. Use this for all change decoration;
  `presentedEmphasis(change, highlighting)` is the unscoped alternative.
- **Model and change helpers.** `classifyChange`, `describeChange`,
  `statusLabels`, `isChanged`, `edgePaint`, `current(row, progress)` (`present`
  for a row drawn without a fade), `entityPresence`, `numericValue`, `isKind`,
  `edgeKind`, and `edgePresence` cover per-entity and per-edge calculations. For
  lookup tables, `useDomainIndex(model, progress, {include, presence})` and
  `domainIndex(model)` key rows by identity and resolve relationships to entity
  rows (`changeOf`, `out`, `into`, `visible`).
- **Basic UI pieces.** `Badge`, `EmptyDomain`, `AbsentDomain` (see
  [absent subjects](renderer-sdk.md#absent-subjects)), `Notice`, `KindLegend`,
  `EdgeArrowMarker`, `edgeMarkerId`, and `RendererBoundary`.
- **Volatile data.** When a `modified` change includes a volatile value outside
  its tolerance (`variedBeyond`, re-exported from the SDK), it displays
  `VariedMarker`—the `varied` icon in neutral text color (never a change color),
  labeled "Volatile field changed beyond tolerance"—next to its status. `Badge`,
  `ChangeFooter`, `ChangeStatus`, `StatusTab`, and `SvgChangeStatus` render it
  automatically in every mode (including diff) from the row's `varied` flag and
  fade it alongside the status. Changes within tolerance stay `unchanged`, with
  no status, emphasis, or motion.
- **Generated values.** `GeneratedText({name, before?, after, entry?, bases?})`
  displays a [generated value](../design/generated-values.md) with its name in
  monospace and a quiet `GeneratedMark` (`generated` icon plus "Generated").
  Without `entry`, it renders the value directly. When regenerated from an
  unchanged basis (`entry.within`), it shows After's text with "Regenerated from
  the same inputs" and a toggle for Before's wording—never a word diff. When the
  basis moved, it explains why (`generatedWords`), puts both passages side by
  side, and offers a toggle for a string word diff. None of these toggles shift
  layout. Use `generatedPaths(extraction, item)` (from the SDK) to locate an
  item's generated values.
- **Legends.** Never draw a legend inside your frame. Instead, call
  `useLegend(props.reportLegend, legend)` to hand it to the host, which draws it
  once beside the panes (including side-by-side and swipe). `KindLegend` reports
  entity kinds as plain labels (rendering chips only outside a kit renderer),
  and `boundedLegend` trims any legend to protocol limits. Always describe the
  entire document across both revisions so the legend stays stable during
  scrubbing, and reuse the exact `chart-n` tokens painted in the frame.
- **Summary bar.** The host renders a bottom bar with a figure per extraction
  kind (`12 workspaces · 18 dependencies`, plus per-kind deltas in a comparison)
  followed by your renderer's facts. Because the shell counts kinds and sends
  `summary` automatically (`rendererSummary`), renderers never draw their own
  summary or statistics row—just name your kinds and provide any domain facts:
  - **Kinds:** pass `nouns` in view `options` or `mountRenderer`
    (`MountOptions.nouns`: `{kind: {singular, plural}}`, `false` to hide a
    kind's count (structural kinds like `contains`), `relationships:kind` for
    one collection, `parent` to [place](summary-bar-order.md) it, and kinds with
    identical names merge into one figure). To count a kind's items by a key, so
    items that share one count once, give it a `SummaryKindCount`:
    `{'tool-schema': {noun: {singular: 'tool', plural: 'tools'}, distinct: item => item.data?.name}}`
    counts distinct names on After, with names that arrived (`added`), left
    (`removed`) or stayed with changed items (`modified`). The host counts kinds
    itself, so the kit sends such a kind as a fact in its place, filtering to
    the items it counts. When wording depends on document contents (such as
    workspaces in the dependency graph), call
    `useSummaryNouns(props.declareNouns, nouns)`. A kind nothing names is
    written as written with its count, `service (3)` (`kindCountText`).
  - **Facts:** `facts(context)` (`MountOptions.facts`) computes findings that no
    kind count captures from `{init, model, controls, rendererName}` alone,
    ensuring the summary stays constant across progress and panes. Each
    `SummaryFactItem` has the shape
    `{type: 'fact', id, icon?, count, noun, ids?, added?, removed?, modified?, description?}`.
    `icon` picks from the SDK vocabulary (`breaking`, `upgraded`, `enforced`),
    `ids` makes the fact clickable as a filter, `added`/`removed`/`modified`
    show comparison deltas in change colors (use `summaryChange(was, now)` for a
    net measure delta like `39,882 lines of code +2,056`, and
    `countFact(model.entities, {id, noun, key})` for a count of distinct keys on
    After, with the keys the comparison added and removed), and `description`
    sets the tooltip (for example, the classification rules). The shell appends
    facts after kind counts and enforces protocol limits—if a fact references
    too many items, it keeps its count and drops its filter.
- **Rings and arrowheads.** Hover, focus, and selection rings belong to the SDK
  (`connectRings`, started by `connectRenderer`; see [Item rings](#item-rings)).
  They style each unit's own element (an inset outline on HTML units, or the
  stroke of an SVG unit's `data-projections-edge` shape), so the kit has no ring
  component and renderers should never draw their own selection borders. Kit
  components mark their SVG edges automatically. Nested sub-items (a table
  column, a row inside a card) take `pk-part` in HTML for a subtle inset tint
  rather than a second ring, and SVG elements never use CSS outlines (which ring
  the bounding box). `arrowheadPath(x, y, angle, size)` builds an equilateral
  rounded arrowhead styled with `.pk-arrowhead`.
- **Casing.** Keep data (identifiers, names, kinds, enum values) exactly as
  extracted, and write UI copy (labels, headings, legends, status text) in
  sentence case as literals. Never derive casing from text: a kind or a declared
  noun is shown as written, and a word that starts a label is written out in its
  own case (`'Lifetime changed'`). Never recase text in
  CSS—`npm run check:casing` fails on `text-transform: uppercase`, `capitalize`,
  or small caps. Quiet a label using the type scale and muted tone instead.

## Change hues never stack

Green, red, amber and violet are never drawn directly on one another: text, a
mark, a line, a fill or a border in one change hue sits on a neutral surface or
on a tint of its own hue, never on a fill of another. An edge is not a surface,
so a hue may frame a neutral body that holds other hues.

A modified item that shows changes inside it (a card holding an old and a new
value or added and removed pills, a row holding its old type) keeps its hue
where nothing is drawn on it: an amber edge, an amber rule above its status
band, and the light amber (`--amber-soft`) band behind its amber `Modified`. Its
body is neutral, so the red and green of what changed sit on a neutral surface.
Every other container showing changes inside it (an added or removed card
holding changed parts, a `Group` or graph boundary wrapping changed items
(`boundariesHoldingChanges`), and an item changed two ways, whose status words
differ in hue, `pk-mixed-change`) stays neutral: no fill, a neutral edge and a
neutral band. Status text (`.pk-status-part`) is always in its own change's hue.

The kit's stylesheets handle most cases automatically. Any element with
`data-change` (or a progress-mode card with `data-status`) that contains
`data-change` children (like a `ValueChange`'s pills) or an `SvgValueChange` is
drawn this way. When changes are drawn over a container rather than nested
inside it (such as a folder around changed files in file packing), add
`pk-holds-changes`. When changes are not marked with `data-change` (like a
gallery card wrapping a nested comparison renderer), pass `holdsChanges` to
`EntityCard` or `Group`. A renderer's own modified row reads the same variables:
`--pk-region-edge` for its edge or bar and `--pk-band-fill` and `--pk-band-edge`
for its status band (the API renderer's declarations do). The `nested-accents`
check fails any change or accent color drawn directly on a background of
another.

## One line per boundary

Adjacent rows, cards, and panels share a single boundary line—never two parallel
lines sitting side by side—and wherever a change region meets a neutral rule,
the change color owns that line.

The kit's `pk-region-run` helper (for contiguous rows) draws its border on the
surrounding lines, painting one stroke outside the run over a neighbor's rule, a
header's bottom edge, or the container border. When two runs touch, the later
run's top edge draws the shared line. Each side is a switch, `--pk-run-out-top`,
`-right`, `-bottom` or `-left`, holding a stroke or `0px`: a renderer turns a
side off where its row draws that line itself, or where the run's next sibling
sits beside it rather than below (text diff's split columns turn the kit's "next
run starts below" rule back off for that reason). Because `Group` clips to its
outer edge (`overflow: clip` with the border width as its margin, or a
`clip-path` where the browser lacks that margin), a run flush against the
group's edge cleanly replaces the group's border there. Anything that reaches a
group's corner uses the group's inner radius (`--pk-group-inner-radius`: the
radius minus the border width), so it stays concentric with the border and never
covers it. The header band takes it at the top, and a renderer's last row or
band at the bottom (as runtime policy's last rows and text diff's last line do).
To keep that outer stroke visible inside a scrolling container, extend the
scroll box over the card edge by one border width and pad it back in (as text
diff does). For rows that draw their own side borders (like runtime policy's
bottom-bordered rows or text diff's After column), color that border with
`--pk-region-line` (fading to `--pk-line`) instead of adding a second edge next
to it. A changed `EntityCard` acting as a change region colors its own border,
and a pill containing a `ValueChange` draws no outer frame around its two inner
pills.

Where three lines meet and two share a hue, that hue takes the junction pixel:
the run that draws the line between two runs owns both its ends. Mark a run
under another run's bottom edge `data-run-under`, so its sides start under that
line; edges that cross another run's side, as text diff's After line's do, go on
`--pk-layer-change-crossing` ([frames](renderer-kit-frames.md)).

## Frames

`Group` is the kit's frame. Its border is drawn over everything it holds, and a
change run's edge over that; see [frames](renderer-kit-frames.md) for why, the
rules that keep it working, and how the kit layers what a frame holds.

## Item rings

Hover, keyboard focus, and selection appear as a single ring per unit, drawn by
the renderer SDK's rings module (in `@githubnext/projections-sdk/renderer`,
started by `connectRenderer`) for every renderer. Because the ring is **styling
on the unit's own element**, it moves, scales, scrolls, clips, and fades on the
exact same frame through any transform, zoom, or animation:

- **Units** — A top-level `data-entity-id` element, or an element explicitly
  marked `data-projections-unit`. Any nested entity is a part: hovering,
  focusing, or selecting it rings its parent unit, while parts take a quiet tint
  (`pk-part`) instead of a second ring.
- **HTML units** — Styled with an `outline` at a negative `outline-offset` equal
  to its width, so it follows per-corner and elliptical `border-radius`, covers
  the unit's border inward from its outer edge, and is never clipped by
  `overflow`. Focusable controls inside a unit hand their focus outline up to
  the unit.
- **SVG units** — Restyle the stroke of the shape marked `data-projections-edge`
  (such as a card rect or circle) in screen pixels, without creating a second
  shape. Because SVG strokes center on the path, a ring thicker than the resting
  border extends outward by half the difference.
- **Lines** — Relationships, arrows, and connectors highlight directly rather
  than taking an outline. Mark their path `data-projections-edge="line"` so it
  switches to the accent color (slightly heavier on hover, selection width when
  selected, heavier solid stroke on focus). Changed lines (green or red) turn
  accent while selected and return to their change color afterward, while the
  card status and summary retain the change state. Their arrowhead
  (`data-projections-edge="fill"`, including on `EdgeArrowMarker`) updates its
  fill and stroke to match; an arrowhead rendered in a separate layer links up
  with `data-projections-ring-with="<id>"`.
- **States** — Hover (pointer or mirrored host hover), selection (heavier), and
  keyboard focus (focus color, using a double outline on HTML and a dashed
  stroke on SVG so focus is distinct from selection). Priority is focus >
  selection > hover. Ring widths derive from border tokens (`border-width-thick`
  for hover, thick + thin for selection, 3 × thick for focus) to satisfy WCAG
  2.2 focus appearance, and forced-colors mode uses `Highlight` and
  `CanvasText`. The SDK toggles `data-projections-ring-hover` and
  `data-projections-ring-selected` on units; CSS handles everything else.

**The contract.** The unit (or its marked SVG edge) must be the element that
paints the item's visible edge. The built-in `rings` check—run by renderer
testing, `projections check`, the Inspector, and the harness—verifies every unit
across hover, focus, and selection in both default and diff modes, flagging the
specific fix whenever any of these break:

- The visible edge lives on a child inside a bare wrapper (move `data-entity-id`
  or `data-projections-unit` onto that child).
- The edge is painted outside the box via a spread `box-shadow` or positive
  outline offset (use a real border or a negative-offset outline instead).
- A positioned descendant paints over the outline (keep it in normal flow or
  inset it).
- A row touches a rounded group's corner without inheriting the group's inner
  radius (apply that radius).
- The unit sits a few pixels inside another edge, or vice versa, creating double
  concentric edges.
- An SVG unit has no marked edge shape, or marks the wrong shape.
- A line carries an outline, shadow, or halo around it.
- The renderer draws its own ring, outline, or state border.

A row sitting flush inside an edged group may keep the group's outer edge on
shared sides, and a neighbor's separator rule may remain against it; the check
permits both. Pixel-level coverage comes from the harness's `ring-pixels` suite
(every built-in renderer), its `rings` suite
(`harness/browser/fixtures/rings.html`), and Storybook's `rings` suite (the
infrastructure story in diff mode at opening scale, scrolled, and zoomed).

### Decision

We evaluated three approaches before settling on this one:

1. **The kit ring** used an inset `::after` pseudo-element with
   `border-radius: inherit` on `pk-item`. It only aligned when authors placed
   the class on the exact border-owning element, and even then sat 1–2 px inside
   a bordered item with the outer radius on an inner box.
2. **An SDK overlay** measured each item's border box and radii (or SVG screen
   matrix) and painted the ring in a separate top layer. It passed the
   adversarial fixture, but being detached from the element meant it drifted
   behind live transforms—on the infrastructure story (diff mode, scaled
   `translate … scale` groups, opened zoomed and scrolled), the ring sat roughly
   20 px off its card. We rejected it: "if the highlight is a 'separate thing'
   this will almost certainly not work. It needs to be styling on the actual
   element."
3. **Styling on the element** (the current design) uses CSS `outline` on HTML
   units and restyles the marked SVG edge's stroke. Because it is the element's
   own paint, it can never drift out of sync, and edge cases the overlay used to
   mask (bare wrappers, spread shadows, positioned headers, unrounded corners)
   become explicit, actionable `rings` check diagnostics.

Measurements from the adversarial fixture comparing the HTML half of design 3
against the earlier kit ring (SVG shapes cannot use CSS `outline`, which is why
design 3 restyles their stroke instead):

<!-- prettier-ignore -->
| Fixture item | `outline`, negative offset | inset `::after` (the kit ring) |
|---|---|---|
| Plain card, 1 px border | ok | 1 px inside the edge: two edges |
| Card in a bare wrapper | 6 px outside the card (now a check failure) | 6 px outside the card |
| Scaled card | ok | 1 px inside |
| Per-corner radii, 2 px border | ok | 2 px inside |
| No border, 2 px border | ok | 2 px inside a 2 px border |
| Spread-shadow edge | 1 px inside (now a check failure) | 1 px inside |
| Rows in a rounded group | inside the group's edge (allowed, with the group's inner radius at shared corners) | the same |
| SVG shapes | not painted, or the square bounding box | not painted |

## Selection controls

Spread `useSelectControl()(selected)` on selection controls instead of setting
`aria-pressed`. In a read-only view (`selectable: false`), they stay out of the
tab order, `onSelect` does nothing, and the SDK draws no hover or selection
ring. Scope hover styles with `:where(:root:not([data-selectable='false']))`.
The `read-only` check enforces all of this.

## Controls in a still image

In a still image (`useMedium()` is `'static'`), the kit's controls give way to
what they say and the layout reflows into their room: `Fold` and grid folds draw
their count as text with no glyph or Hide, `DataTable` draws plain headings with
no sort arrow, graph cards keep a fold's label with no expander (and no room for
one), and the graph footer's Inspect button and generated views' toggles are
left out. For a control of your own, use `Control`, the kit's content button
(`.pk-button`), which draws its `still` form, or nothing, in a still image; wrap
one `Control` can't draw, such as an SVG group, in `Interactive`. The
`still-controls` check finds any that remains. [Still images](still-images.md)
has an example.

## Layout components

If you compose your renderer from these primitives, you do not need any custom
CSS. Every color, font size, and spacing step comes from the theme tokens, so
your view passes `palette`, `type-scale`, and `spacing` automatically. Props
accept token scale steps rather than raw lengths or colors—this is how
`projections init --renderer custom` scaffolds a stylesheet-free renderer.

- `ContentView` is the root scroll container on the stage surface, inset evenly
  on all four sides by the host's `stage-inset` (defaulting to 12 px) so cards
  and tables sit cleanly in the frame. Custom root elements can get the same
  framing by adding `pk-stage` and leaving margins off outer cards.
- `Group` renders a raised, edged panel with a header band and a body—the
  standard container for a titled table, list, or card set. A kit table
  (`DataTable`) or `Fold` in the body runs edge to edge; everything else (cards,
  card grids, nested groups, a `MatrixGrid`, prose) keeps the band's inset from
  the group's edge, so nothing touches it. Bare captions beside a table or fold
  get their own padded body, a table set in a `Stack` included; beside a
  component of your own that draws a table, give the caption a block of its own
  (`<p>`). Set `titleFont="code"` for code identifiers (a command, kind, or
  path) in monospace while keeping prose titles in the UI font. `icon` places a
  muted subject icon (`file`, `table`, any of `subjectIconNames`) before the
  title, centered on its capitals—use icons on every group in a view or none at
  all. `meta` adds muted text on a line of its own under the title, and
  `actions` places buttons at the end of the title's line. To show how many
  items the group lists, pass `count={{entries, noun}}` with the folded entries
  its rows are drawn from, never a count of your own: the group counts them
  (`listedCount`, each closed fold's items included), so the header always
  matches the rows. Mark each row `listedMark()` (`EntityCard` and `Fold` mark
  themselves). A list cut short by a limit also passes `source`, the row IDs it
  is cut from, and the header reads `500 of 600`. The `header-counts` renderer
  check holds every counted header to what it visibly lists, in the diff, each
  pane and the extraction. In comparisons, `change` and `emphasis` render status
  text in a reserved `--pk-status-width` cell, and in diff mode `mark` styles
  the group and strikes through removed titles. Passing `id`, `selected`, and
  `onSelect` turns the group itself into a selectable ring unit whose title acts
  as the select button. Set `padded` to inset the whole body as one block
  (prose, chips, a short list) by the header band's own inset, so it lines up
  with the title. Set `flush` when the body is your own rows, which pad their
  cells and run edge to edge as a table's do. The `frame-edges` check fails text
  that touches the sides of the group or card that frames it.
- `CardGrid` lays cards out in as many columns as fit, collapsing to one column
  on phones, folding [mass changes](renderer-kit-graphs.md).
- `EntityCard` renders a single entity as a ring unit with `data-entity-id`, a
  select button, `label`, `identifier`, `children`, and worded change status. In
  progress modes, its leading edge picks up the change hue as `emphasis` rises
  while `presence` fades it in or out; in diff mode, `mark={change}` applies
  standard kit change-region styling. Its header gives the card one title:
  `label` uses the `title` role (`titleFont="code"` for code identifiers), with
  optional muted slots for `kind` above it ("Job", "Service"), a one-line
  `subtitle` below it ("6 runs · fail-fast off"), `aside` at the first line's
  end (a timeout) and `icon` before the kind word. `Facts` placed directly
  inside a card align with its title; `change` adds a status footer band,
  `status` words it. A card that stands for more than one entity or relationship
  lists the other IDs in `aliases` (its `data-entity-aliases`), as a graph card
  and a `Fold` do: the host's hover, selection and filter of an alias find the
  card, and the renderer checks count each alias as drawn by it.
- `RelationshipList` and `RelationshipItem` list a card's relationships: units
  with IDs, `presence`, and in diff mode `mark` and `changeText`. An item whose
  children are blocks (a `Stack` of lines) is padded inside its tint.
- `Facts`, `ValueList` (changes marked inline), `ProseDiff` (a passage as a word
  diff) and `PassageDiff` (a long passage, drawn where it changed as one
  paragraph): see
  [Renderer kit: type and values](renderer-kit-type.md#facts-and-value-lists).
- `MatrixGrid` renders a two-axis table with row and column headings along the
  edges so cells don't repeat them; see
  [Renderer kit: type and values](renderer-kit-type.md#grids-over-two-axes).
- `Stack` and `Inline` arrange children in a vertical column or wrapping row
  with `gap={1…8}` steps from the spacing scale.
- `Text` renders text using a [type role](#type-roles) (`variant`), or `size`
  (`xs`, `sm`, `md`, `lg`, `xl`) and `weight` when no role fits, along with
  `tone` (`default`, `muted`, `subtle`, or one of the kit's tones, `quiet` and
  `flag`; see [Tones](#tones)).
- `Code`, `Slot`, and `Tag` are quiet text pieces; see
  [Renderer kit: type and values](renderer-kit-type.md).

## Type roles

Text in kit components uses a type role (`title`, `heading`, `kind`, `label`,
`value`, `code`, `meta`, or `figure`) instead of a raw size; see
[Renderer kit: type and values](renderer-kit-type.md).

## Tones

A tone says how much an item asks for attention, apart from its change. Use it
for domain meaning that isn't a change between revisions:

- `quiet` is a lesser item: a tool that only reads, a cost known only in part.
  Its text is muted.
- `flag` is a domain flag that isn't a change: a write, a privileged permission,
  a policy exception. Its text is semibold, in the color it already has (a
  removed item's text stays muted).
- `default` is everything else, and adds nothing.

`Text`, `Chip` and `DataTable` (`tone={item => …}`, from the version a row
shows) take a `tone`. Anything else spreads `toneAttributes(tone)` (from
`@githubnext/projections-sdk/kit`), which sets `data-projections-tone` on an
HTML element or SVG text. A tone stays neutral: it never uses a change hue, a
dashed edge, or opacity, so it never reads as added, removed, or modified.
Change marking still wins: a value change or a removed item's struck-through
text keeps its own colors inside a toned item.

A table cell carries the tone of each version it lays out, so a column's
reserved width holds when a row's tone changes between revisions.

## Shared scale and order

A quantitative renderer (bars, areas, a ranked list) draws a value at the same
size, and an item in the same place, in the diff, in either held pane and at
every progress, so its panes compare by eye. Take the scale and the order over
both revisions:

- `useSharedScale(model, value)` (`sharedScale(rows, value)` without React)
  returns `{max, scale(v)}`: `max` is the largest value either revision has, and
  `scale(v)` is `v / max`, 0 to 1. Mark every element sized by it with
  `scaleAttributes(name)` (`data-projections-scale="<name>"`).
- `useSharedOrder(model, value, direction)` (`sharedOrder`) returns a comparator
  ranking items by the larger of their two revisions' values, ties by ID. Mark a
  list it orders with `orderAttributes` (`data-projections-order`).

Pass a stable `value` (defined outside the component, or memoized). The endpoint
checks compare each revision with an unchanged comparison of it alone, which
scales and orders by that revision only. They allow exactly this: a scale's
marks differ from it by one factor for the whole scale (a mark's size along each
side is either the same or that factor times it), and a marked list's items may
stand in the union's order. Anything else, such as a value's text, is held to
the unchanged comparison as before. This generalizes the categorical colors
ranked over both revisions and the graph's held panes placed by the union's
layout. Code statistics' bars use it.

```tsx
const lines = (entity: Entity) => entity.data?.lines as number | undefined
const {scale} = useSharedScale(props.model, lines)
// …
<span className="bar" {...scaleAttributes('lines')} style={{width: `${scale(lines(item) ?? 0) * 100}%`}} />
```

## Categories

For items colored by a category (a language, a tool kind, a team),
`useCategories(rows, key, {title, colorMode})` colors each category from the
kit's categorical palette, ranked over both revisions, so a category keeps its
color and its place in the legend from Before to After and at every progress.
Pass the comparison rows (`model.entities`) and a stable `key(item)` that
returns a category key, a `Category` (`languageCategory(name)` keeps a
language's own color) or `undefined`. Items rank by count over both revisions,
or by `weight(item)`; `distinct` and `pinned` are `categoryPalette`'s options.

It returns `color(key)` (CSS paint), `legend` (report it with
`useLegend(props.reportLegend, legend)`), `swatch(key)` (a dot in the category's
color, the `Swatch` component) and the `palette` itself. Everything painted with
a category's color carries `data-projections-category`, as `Swatch` does, so the
checks read it as a categorical color rather than a change. `categoriesOf` is
the same without React.

```tsx
const kindOf = (tool: Entity) => tool.data?.kind as string | undefined
const kinds = useCategories(props.model.entities, kindOf, {title: 'Tool kinds', colorMode: props.colorMode})
useLegend(props.reportLegend, kinds.legend)
// …
{kinds.swatch(kindOf(tool) ?? 'other')}
```

## Chips

A chip is one small item as a pill: a tool, a binary, a tag. `Chip` draws an
optional category `dot` (a CSS color, such as [`useCategories`](#categories)'
`color(key)`), its `label` (monospace as an identifier by default; `font="text"`
for words), trailing content as its children (a count, a note), and a
[tone](#tones). `Chips` lays chips out as a wrapping list (`label` names it).

Use chips sparingly, for a few distinct items to pick out or select (about five
in a card at most), not for every value: a card full of bordered values buries
its title. Show settings, versions and other values as plain text, marking
changed ones inline in their change hue, and keep the list's own gap. The
[visual craft](../agents/create-projection.md#visual-craft) rules apply.

- **Change.** `change` is the chip's own change (`added`, `removed`, `modified`,
  `renamed`). A changed chip is painted in its hue, a removed one struck through
  and muted, all fading with `emphasis` (or, left out, the `--emphasis` of the
  item around it), so a chip at an endpoint reads plain; assistive technology
  hears the change in words. `sign` adds the change's icon (`signIcons`) before
  the label (on a timeline it
  [grows in place](change-emphasis.md#growing-signs)); the sign, dot and
  trailing content stay by a wrapped label's first line. Set `paint={false}` for
  a chip that arrives or leaves with an item already marked around it, so change
  colors never nest: its sign and words still say it.
- **Status tab.** `status` hangs a `StatusTab` of that change under the chip,
  fading with `emphasis`. The chip reserves the tab's width at every frame, so
  it is never narrower than its tab and never changes width; put such chips in
  `<Chips tabs>`, which keeps the tab's room under every line.
- **Selection.** With `id` and `onSelect` a chip is a button that selects the
  item, or plain text when selection is disabled. It is a part (`pk-part`) of
  the unit around it, or, with `unit`, a ring unit of its own.

```tsx
<Chips label="Tools" tabs>
  {tools.map(tool => (
    <Chip key={tool.id} id={tool.id} onSelect={props.onSelect} label={tool.name} dot={kinds.color(tool.kind)}
      change={classifyChange(tool)} status={tool} emphasis={props.emphasis(tool)} tone={tool.readOnly ? 'quiet' : 'default'}>
      {tool.calls}
    </Chip>
  ))}
</Chips>
```

`ChangePills` is a `Chips` list of signed chips for a list whose items arrive,
leave or change.

## HTTP routes

`HttpRoute({method, path, was?})` draws a route as its method in a pill, then
its path as code on one line, a density cut (`densityCut`) where it doesn't fit
(the whole route its tooltip); `HttpMethod` is the pill alone. `parseHttpRoute`
(framework-free) splits `GET /api/orders/{id}` into `{method, path}`, or returns
`undefined` for a label that doesn't start with one of `httpMethods`. A route
several methods share (`POST|PUT /webhooks/:provider`) gets a pill for each.

- **Surface.** The pill is a chip: its fill takes its surface's hue faintly (an
  added item's green, a removed one's red, neutral elsewhere) under a hairline
  of the text color, which its method keeps.
- **Change.** The route's change is its container's (a `ValueList` item's
  `change`, an `EntityCard`'s `mark`); a removed item's pill is struck, muted.
- **A changed method.** With `was`, the old pill is struck through, then the
  change arrow and the new pill, said in words. A held pane shows its own side.
- **In SVG.** `SvgHttpMethod` and `SvgHttpMethodChange` draw these in graph
  cards: see `method` in [graphs](renderer-kit-graphs.md).

## Data tables

`DataTable` draws entities that share comparable properties as a sortable table
that diffs, folds and passes the renderer checks by construction: see
[Renderer kit: tables](renderer-kit-tables.md).

When you occasionally need an inline style that these components do not cover,
use `token` (re-exported from the SDK) for compile-time-checked CSS values:
`token.space(2)`, `token.color('fg-muted')`, `token.fontSize('sm')`,
`token.radius('sm')`, and `token.chart(index)`.

## Change arrows

On a line, a change is a replacement (`Replacement`, which `ValueChange` and
`ValueText` use): `old → new` where both values fit, else the new value on a
line of its own under the old, after the arrow turned down (`↳`). The kit
measures which on the page; it never guesses from the text.

- `ChangeArrow({layout})` is the arrow: `across` (→), `down` (↳) or `auto`
  (whichever its `Replacement` measures). Hold it in a flex box with only the
  value it points at: it centres its shaft on that value's box, on a whole
  pixel, and pointing down rises to the box's top through a rounded corner. Both
  layouts end in the same arrowhead, the kit's own glyph.
- `Replacement({was, now, text})` lays out your own marks with it: the arrow
  held with `now`, so it never ends a line with nothing after it, and `now` set
  in under `was` where it wraps, the arrow's stem where `was`'s bottom edge
  turns straight (its radius; text's start with `text`). The room after the
  arrowhead and above the stem is the row's one gap, `space-1`.
- `--pk-change-arrow-indent` (default `radius-sm`) sets where the stem stands
  under the value above, and `--pk-change-arrow-corner` (default half of
  `radius-sm`) how it turns.
- In SVG, draw the same glyph with `changeArrowPaths(x, y)`; `changeArrowGlyph`
  gives its box and stroke.
