---
description: Tests renderer bundles against scenarios in the real host
---

# Renderer testing

`@githubnext/projections-sdk/testing` tests a renderer bundle against its
scenario fixtures in the real Projections host frame. It starts the fixtures
workbench (`projections serve --stdio --fixtures`, which has no listener, behind
a loopback page in the test process that mounts the CLI's own Inspector assets),
opens its stage page in Playwright, and runs the built-in renderer checks there:
the same checks as the Inspector's **Checks** panel, implemented once in this
package. This directory is the internal workspace it is bundled from,
`@githubnext/projections-renderer-testing`; renderers scaffolded by
`projections init --renderer custom` run it with `npm test`.

```sh
npm install --save-dev @githubnext/projections-sdk @playwright/test
```

The tests run the native `projections` CLI: put it on `PATH` (a dev dependency
on the CLI package does that under `npx`) or set `PROJECTIONS_CLI`. Only the
tests need Node and Playwright.

## Check every scenario

```ts
// browser/renderer.spec.ts
import {expectScenarioToPass, scenarioKeys, test} from '@githubnext/projections-sdk/testing'

// One Inspector per Playwright worker, serving the bundle and scenarios.
test.use({projections: {fixtures: 'scenarios.json', renderers: '.'}})

for (const key of scenarioKeys('scenarios.json')) {
  test(`${key}: built-in renderer checks`, async ({page, inspector}) => {
    await expectScenarioToPass(page, inspector, key)
  })
}
```

`renderers` is a bundle directory (`index.html` and `renderer.json`) or a
package whose `package.json` names one in `"projections": {"renderer": "dist"}`.
Build the bundle before the tests. The checks:

- `neutral-endpoints`: In animated mode, at progress 0 and 1, every entity is
  painted as in an unchanged comparison of that revision. Parts marked
  `data-projections-category="<key>"` paint a categorical colour: a palette
  ranked over both revisions is allowed, as long as each key keeps one colour
  from Before to After; on a striped row (`data-projections-stripe`) its neutral
  surface reads as the stripe, and other fills still count.
- `step-holds`: Around each reported step end, and 250 ms later, nothing moves,
  fades or repaints.
- `highlight-scope`: After each step, only entities that step or an earlier one
  changed (or a unit's changed parts) are emphasized.
- `diff-changes`: In diff mode every changed entity is drawn (as its own element
  or on a card that lists it in `data-entity-aliases`), and drawn differently
  from how an unchanged comparison of its revision draws it.
- `diff-neutral`: In diff mode, entities no change touches are painted exactly
  as in an unchanged comparison.
- `diff-clipping`: In diff mode, at full and phone width, no element cuts off
  its own content (`overflow` hidden or clip with more content than fits), no
  box that truncates with an ellipsis draws its text before its start (an
  inherited negative `text-indent`), and no item's text is drawn past its top or
  bottom over another item (a row that keeps a fixed height while its text
  wraps).
- `affordances`: Host hover, selection and keyboard focus draw inside their
  unit; nested parts are tinted, not outlined; SVG elements never take an
  outline; focus always changes what is painted.
- `rings`: Hover, selection and keyboard focus ring each unit as styling on its
  own element (an outline inside an HTML unit, the stroke of an SVG unit's
  `data-projections-edge` shape), and the unit owns the item's visible edge: no
  wrapper around it, no edge drawn outside its box, no positioned descendant
  painting over its ring, a row's corners take its group's inner radius, no
  second edge a few pixels inside or around it, and no ring of the renderer's
  own. Each failure names the element to mark or the change to make; in the
  default mode and, when offered, the diff.
- `legend`: No legend in the frame (`data-projections-legend`, `.kind-legend` or
  a region labelled as a legend): the renderer sends it to the host
  (`client.legend`), and what it sends is the same at progress 0, 0.5 and 1.
- `summary`: When the renderer sends a `summary` for the host's summary bar,
  each count figure's `count` (and in a comparison its `added`, `removed` and
  `modified`) equals the documents' own for its kind (`summaryCounts`). A fact
  figure's count is the renderer's, but every ID it filters to (`ids`) exists in
  the documents, one extraction's facts carry no changes, and its `added` and
  `modified` are part of its `count`. The summary describes the whole document,
  so a renderer with a timeline sends the same one at progress 0, 0.5 and 1.
  Skipped when it sends none.
- `phone-overflow`: At 390 px the document never scrolls sideways (at progress
  0, 0.5 and 1).
- `stage-overflow`: At 1280 px (a desktop window) and 748 px (a gallery's stage
  beside its list of examples) the document never scrolls sideways, in the diff
  and at progress 0, 0.5 and 1 (a renderer without an animation in its held
  Before and After panes). A view wider than its frame opens fitted or pans in
  its own scrolling region. `stageWidths` in the check options sets the widths.
- `selection`: Clicking an entity reports it; the host's selection is shown and
  can be cleared. An entity element that is its own action
  (`data-projections-action`, such as a fold) is passed by.
- `still-controls`: A still image (`medium: 'static'`) draws no control: drawn
  static at the end, in the primary mode and diff, under the Changes scope and
  All, no visible button, link, `role="button"`, form field,
  `data-projections-control`, `data-projections-action`, `aria-expanded` or
  `aria-haspopup` remains, nor anything with a pointer cursor it doesn't
  inherit, or a click listener of its own outside an item. An item drawn as its
  own button that opens nothing passes, and so does an element that holds items.
- `stable-layout`: Change status appears in reserved space: at 0, 0.25, 0.5,
  0.75 and 1 (animated; the endpoints for two-pane modes) and in the diff, every
  entity has the same box with highlighting on and off, or the same place in
  what scrolls around it (highlighting that scrolls a change into view moves
  nothing). While an animated comparison plays, a growing mark (a chip's sign
  growing in, marked `data-projections-grows` with its growth, 0 to 1, in
  `--projections-grow`) may change its width and slide what shares its line, but
  the rows, lines and cards holding it keep the box they have with every mark at
  its widest, and nothing moves up or down.
- `status-text`: While a change is emphasized (in the diff, after its step, or
  in a pane that shows it: Before its removals and changes, After its additions
  and changes), its entity states its status as text (Added, Removed, Modified,
  Renamed or Moved, or in a renderer's own words in a status part it marks
  `data-change-status`, as the kit's do), visibly or for assistive technology.
- `pane-marks`: In each held pane of side by side or swipe, with highlighting,
  the pane marks only its side's changes (nothing in Before marked added,
  nothing in After removed), and a changed card's edge (anything taller than a
  chip or tag), all the way round, and the band behind its status words share
  one change hue: never a tinted band on a neutral edge, or a stripe beside the
  edge for one. A modified item around its changes with no band of its own (a
  `DataTable` row, its status in the Change column) keeps its amber edge over
  its neutral body.
- `card-insets` and `extraction-status`: In one extraction and the diff, at full
  and phone width, kit cards are inset alike top and bottom within 2 px (above
  any status band), and one extraction shows no `data-change-footer`.
- `header-counts`, `scope-hidden`: counts match the rows drawn.
- `quiet-endpoints`: In animated mode, at both endpoints, with the default
  highlighting, no entity shows status text.
- `content-top`: The renderer draws no header of its own (the host owns title,
  schema and counts): its first entity, outermost SVG canvas or region marked
  `data-projections-content` (content that isn't an entity: an axis, a table
  head, a summary) starts within the stage padding of the frame top (the host's
  `stage-inset`, else 12 px, or its `stage-inset-top` where that is more), at
  full and phone width.
- `stage-insets`: The cards, panels and tables a renderer stands on its stage
  (outermost elements bordered on all four sides, or filled other than the
  stage) sit evenly in the frame: the space between their union and the frame's
  top, left and right, and the end of the content, is the same within 1 px at
  full and phone width; where the host overlays the frame's top
  (`stage-inset-top`), the top is the larger of that and the other sides' inset.
  Pad the content root by the stage padding on all four sides (the kit's
  `ContentView` or class `pk-stage`, else
  `var(--projections-stage-inset, 12px)`) and give the outer cards no margins. A
  card in a grid reaches its grid's last column track, empty or not. Skipped for
  a fitted drawing (a zoomable canvas, `data-zoom`, or a kit renderer that fills
  its frame) and where no cards stand on the stage.
- `stage-frame`: Nothing frames or scrolls inside the stage.
- `foot-clear`: Content scrolls clear of what the host overlays at the stage's
  foot (a floating legend and summary, sent as `stage-inset-bottom` and
  `stage-cover`). In a frame of fixed height under such a band (1280 by 650 px,
  and 390 by 700 px), in the diff (or the extraction), nothing ends below the
  frame's height less `stage-inset-bottom` (within 1 px): a document's last
  entity, card, line of text or content box of a region marked
  `data-projections-content`, scrolled to its end; a fitted drawing's last
  entity (`data-zoom`, or a kit renderer that fills its frame) at its fitted
  scale and, zoomed in through its `zoom-in` action until it scrolls, scrolled
  to its end; and, scrolled to its start, the unit ending nearest under the foot
  once the host selects it. The kit's `ContentView` or class `pk-stage` pads a
  document's end, `useCoveredPadding` and `useScrolledPadding` a fitted
  drawing's foot, and the kit sets a `scroll-padding-bottom` on the document and
  on a zoomable canvas, which the SDK's reveal keeps to.
- `opens-fitted`: A renderer whose canvas zooms (a scroll container marked
  `data-zoom`) opens fitted in a frame of fixed size (full width by 650 px, and
  390 by 700 px, as a tab or a phone shows it): in the diff and its first
  progress mode at both ends, or for one revision, it opens at zoom 1 and every
  entity it draws (`data-entity-id`, `data-graph-synthetic`) lies inside the
  visible canvas, so nothing needs scrolling to be seen; or, when fitting would
  draw its smallest text below the 8 px opening floor (`openingFloorPx`), it
  opens zoomed so that text is 8 px (not further: at most 1.25× that, since the
  floor also counts text that fades in later, nor when the fitted text would be
  8 px or more), with the start of its content (the top row's leftmost entity,
  by its top-left corner, or the top centre of that row for a centred layout) in
  view when it opens. A diff may open on its changes (`data-change`) instead: at
  least one in view, text no smaller than the floor, and zoomed past it only
  when every change is wholly in view. Opening text below 8 px fails unless all
  of the content fits. The smallest text it draws, in CSS px at the scale it is
  drawn, is reported in the result. Skipped for document-style renderers (lists,
  tables, text), which have no zoomable canvas and scroll naturally.
- `relationships`: When the extraction has relationships between entities the
  renderer draws, it draws at least one, marked with the relationship's ID in
  `data-entity-id` or presented by a card in `data-entity-aliases`, unless it
  declares `drawsRelationships: false` (it deliberately draws none, or shows
  them only as structure such as nesting). Only the relationships the
  presentation draws count: a `relationships` renderer option naming one kind
  (as the built-in graph renderers' **Relationships** takes) expects that kind
  alone, and `showRelationships: false` expects none.
- `identifiers`: Every visible element marked `data-projections-identifier`
  (code identifiers and symbols: names, paths, routes, event names, IDs)
  computes a monospace font, at full and phone width; skipped when none is
  marked.
- `palette`: Every painted color (text, backgrounds, borders, outlines, shadows,
  SVG fills and strokes) is a theme color token in both light and dark mode: the
  token, the token faded toward transparent, or one mix of two tokens in the
  same proportion in both modes. Parts marked `data-projections-category` follow
  the category palette (`chart-*`). A hard-coded color can't match the theme in
  both modes.
- `stage-surface`: The field the renderer paints behind its content, sampled 2
  px inside the frame's top corners and halfway down its sides (in the diff, or
  at progress 0.5, at full width, in light and dark), is the stage
  (`color-surface-canvas`, the kit's `--stage`), or transparent so the host
  frame's stage shows: never a lighter page such as `color-bg`. Cards and panels
  stand on it in `color-surface-raised`.
- `type-scale`: Text uses a font-size token (or 11 px, the floor; never
  smaller), the theme's text or monospace family, and a font-weight token.
- `spacing`: Padding, margins and gaps between hard edges (borders, fills,
  icons) are on the space scale or a 1–2 px hairline (auto and % are layout);
  text has no hard edge, so spacing beside it may be any length. Radii and
  border widths are tokens (a radius may be one less a border, or a pill).
- `nested-accents`: Change hues never stack: a change or accent hue (in any
  background, border, shadow, text, fill or line) sits on a neutral surface or
  its own hue, the nearest painted background beneath it; an edge is never one.
  Checked in the diff and after the animation's steps (or at progress 0.5), with
  the host's highlighting on.
- `dashes-removed`: A dashed line or edge marks a removed item only: an SVG
  stroke with dashes over 2 px, or a dashed border or outline, is on or inside
  something marked removed (`data-change="removed"`, or a `removed` class) or in
  the removed hue; dots (2 px or less) may mean anything. Focus rings are
  exempt. No stroke under a dashed SVG edge (a card's border) shows in its gaps.
  Checked in the extraction, the diff and each step.
- `frame-edges`: A box with rounded corners and an edge (a border, or an outline
  inside it) whose painted contents reach a corner draws its edge over them: as
  the kit's frame (`pk-frame`, or a `Group`, which draws its border again above
  its contents), or as an outline its contents sit under. Where a fill's curve
  meets the edge's, the one painted last dilutes the other's antialiasing. Its
  sides hold too: in a rounded frame its rows draw (a data table's), every row
  draws the edge where the others do, no bordered box inside it runs its border
  against the frame's, and its text keeps off its sides as drawn (a word cut
  short, to its cut; a line past a scroll edge flush with the frame's, exempt).
  Checked in the primary view, in light and dark.
- `region-insets`: A change region (marked `data-change`, filled and edged all
  round, as the kit's `pk-region`) whose text runs to several lines keeps room
  from its edge: at least 2 px above and below its lines, and 4 px before them.
  A region of one line, centred in its height, an inline-level one (a chip or
  pill) and text on a surface of its own inside it (a status band) aren't
  checked. Checked in the diff (or at progress 1) at full and phone width.
- `label-centring`: A chip, bar or button centres its one line of text on its
  capitals, within half a pixel: a capital E has as much room above it, inside
  the box's edge, as below its baseline. Measured from the engine's own font
  metrics (each font's ascent and cap height laid out on a hidden line) on every
  HTML element up to 48 px tall that paints a background or edges above and
  below; text in SVG, and a box stretched by its row past its own line (a line
  number beside a wrapped line), aren't labels. The kit's `pk-label` passes it.
  A box with text in several sizes is centred on its main text, its largest
  capitals; text in a `pk-label` smaller than the label's own font (a muted
  lead-in, an identifier) is measured by the capitals the label centres, its
  own. Checked at full width in the diff (or the extraction).
- `centred-pixels`: A painted box centred in a bar, chip or button (an icon, a
  pill, a mark) sits at equal, whole-pixel gaps either side; a half pixel either
  side, or one more on one side, is drawn unevenly once snapped. Room is whole
  and even with the kit's `pk-label` (its line box is rounded up to a whole
  pixel) and the SDK's even icons. Measured on painted HTML boxes centred within
  a pixel in their nearest painted ancestor up to 48 px across, with up to 16 px
  either side; a collapsed table rule counts half to each cell.
- `text-breaks`: A line breaks only between words (after a space or one of
  `, . _ / - :`, before an opening `(`, `[` or `<` or a camelCase capital); a
  longer word, or a hash, is cut with an ellipsis. Read on SVG lines marked
  `data-projections-wrap` and HTML identifiers, in the extraction or diff at
  full and phone width, and at both ends of a progress mode.
- `wrap-before-cut`: Text wraps between its words before it is cut: fails HTML
  text cut on one line and SVG text cut on fewer than 3 lines (the kit's
  `titleLines`) though it could break. Status bands, a card's kind line and a
  `densityCut` with its title pass. Checked where `text-breaks` is.
- `kind-lines`: A card's kind label (`data-projections-kind`) outranks its note
  (`data-projections-kind-note`): the note gives way first, and a kind still too
  long is cut at its end, never at its start. Checked where `text-breaks` is.
- `subject-icons`: A subject icon (a name in the SDK's `subjectIconNames`, such
  as `package`, `job` or `route`) leads a section's title or a card's kind word:
  hidden from assistive technology (`aria-hidden="true"`), with its word on the
  same line, and never in a table row or cell, a fact's value, a relationship
  row, a list of values, a chip or a change status. Checked where `text-breaks`
  is.
- `label-lines`: A name in a description list (a `dt`, as the kit's `Field` and
  `Fact` draw theirs) drawn beside its value is on the value's first line, so a
  value that wraps never reads as the row above's. Checked where `text-breaks`
  is.
- `link-routes`: Every link a renderer routes between cards (marked
  `data-projections-route`, as the kit's graph canvas marks every relationship
  it draws) goes around the cards in its way. When none can, the renderer draws
  the route that overlaps them least, marks it
  `data-projections-route="crossing"` with the cards it crosses in
  `data-projections-route-crosses`, and this check reports it. Checked in the
  diff and at the end of the animation; skipped for a renderer that routes no
  links.
- `link-craft`: Every routed link runs straight for at least 8 px into its
  arrowhead, and keeps clear of the boundaries round cards
  (`data-projections-surface="group"`): it crosses an outline only to enter or
  leave, at least 8 px behind its arrowhead and 12 px from a corner, never runs
  along an outline, never crosses a boundary's heading and never passes through
  a boundary that holds neither of its ends. Lengths are in the route's drawing
  units. Checked in the diff and at the end of the animation; skipped for a
  renderer that routes no links.
- `link-shape` (advice): Every routed link is square runs and quarter turns of
  `routeRadius` (20 px) with no kink, smaller only to meet a turn, its start or
  lead-in, or a brief S. Checked where `link-routes` is. The built-in renderers'
  harness holds them to it, with today's routes listed as known issues.
- `status-glyphs`: Change status is drawn with the kit's change icons
  (`statusIcons`), never a text character. Fails for a glyph (`+`, `−`, `-`,
  `~`, `±`, `→` or `−/+`) drawn before a status word (`− Removed`), and, where a
  change is marked (`data-change`, `del`, `ins`, a status band, cell, tab or
  word, a value's or chip's sign), for a sign drawn alone, a sign and a space
  before what changed (`+ lodash`) and a tilde before a count (`~3`). It also
  fails a change icon drawn filled (its circled badge) outside a status (a
  status part, cell, tab, band or footer): a mark of what changed draws the
  icon's bare variant, not encircled (the kit's `ChangeSign`). Words that state
  the change as a quantity or a before and after (`+9 lines`, `77 → 158 lines`)
  pass without an icon. Checked in the diff and at the animation's last step
  with highlighting (or each held pane); skipped for a single extraction.
- `touching`: No two boxed values in a unit (chips, pills and tags: a box about
  a line tall around text, with an edge on all four sides or a rounded fill) sit
  less than 1.5 px apart or overlap. The two pills of a value change and word
  highlights in a change hue may touch. Checked at full and phone width in the
  diff (or the extraction).
- `repeated-headers`: Table cells shouldn't repeat their headings. Fails when a
  table has column headings and a heading cell on each row, and more than half
  of its cells contain both their row and column heading.
- `status-bands`: A card's change status belongs in one of the kit's status
  primitives, which mark what they draw (`data-projections-surface`): a footer
  band (`EntityCard` with `change`, `ChangeFooter`, a graph card's band, a
  `Group` header), a row's status cell (`ChangeStatus`, `ChangeGlyph`) or a
  chip's status tab. Fails for status words (`pk-status-text`, or
  `pk-svg-status` in SVG) anywhere in a unit that none of them holds.
- `unchecked-surfaces`: Edges, bands and labels are drawn with the kit's marked
  primitives, so the checks that read those markers see them. Fails for an SVG
  line or open path with a visible stroke at least 24 px long outside a marked
  route or card, text on a surface at most 48 px tall across its unit's top or
  bottom outside a marked primitive, and text on any other such surface (a chip
  or pill) outside a marked primitive and outside `pk-label`. A renderer
  declares reviewed exceptions in one place, the kit's
  `MountOptions.uncheckedSurfaces`: CSS selectors, each with the reason. Without
  the kit, put the same map as JSON in `data-projections-unchecked-surfaces` on
  the renderer's root. What they match passes and is listed with its reason.
  Checked at full width in the diff (or the extraction).
- `changes-shown`: In diff mode, every modified item the renderer draws, entity
  or relationship, shows what changed in it, not only that it changed: its old
  and new value, or the members a list gained and lost. Fails when an item whose
  label, kind or data changed (beyond its tolerance) has no visible part of its
  own marked `data-projections-changed-value` (the SDK's `changedValue`, which
  the kit's `ValueChange`, `ValueText`, `SvgValueChange`, `ValueList`,
  `ChangePills`, `MatrixGrid` and graph cards add), nor a `<del>` or `<ins>`. A
  part drawn outside the item, such as a line on a card about a relationship
  into it, names the items it shows with `changedValueOf(ids)`. Items not drawn,
  aggregates and bare marks are passed by, unless drawn apart (`statusOf(ids)`).
- `change-values`: In diff mode, no changed value is serialized JSON or a list
  or object over 80 characters: write values with the kit's `formatValue`.

### Craft notes

Three checks (`adviceChecks`) advise rather than fail. Their findings have
status `advice`: craft notes to review before showing a renderer to anyone.
`projections check` reports them as warnings, and the workbench shows them
separately from failures. They follow the visual craft rules in the authoring
guide, though a renderer may have good reason to break them.

- `chip-density`: Use chips sparingly. Reported when a unit has more than six
  boxed values (excluding change marks, and a route's method pill, the kit's
  `HttpMethod`, which is part of the route), or at least four and one for every
  15 characters of its text. A selectable chip counts as half.
- `mixed-treatments`: One emphasis per line. Reported when a line adds a
  decorative color (a hue other than a change or category color, such as the
  accent) to code or bold, or uses all three. Muted text counts as plain, and
  change marks and status words are excluded.
- `code-font`: Monospace for code, the UI font for words. A run (text laid out
  in one element in one font) is reported when it is in the UI font and holds a
  token that is code:
  - a path: `/api/embeds/{embed}`, `./src`, `.github`, `src/app/main.ts`,
    `a/b/c`, `@scope/name`;
  - a handler or package reference: `EmbedController@getPayload`,
    `actions/checkout@v5`;
  - a flag: `--force`;
  - an identifier: `snake_case`, `SCREAMING_CASE`, a dotted name starting with a
    lowercase word (`user.currentLicenseId`), a call (`getPayload()`),
    `Foo::bar`, `App\Http\Kernel` or `Order#total`;
  - an expression: `throttle:60,1,embeds`, `node:22`, `env=production`;
  - a version standing alone (`1.2.3`, `v4`), or a range (`^18.2.0`) anywhere.

  Code is what a person would type or search for as written; a name people say
  is words, even with a dot or a number in it. So words joined by one slash
  (`and/or`), hyphenated words (`fail-fast`), camelCase, acronyms, names such as
  `Node.js`, a product named for its domain (`fonio.ai`, `cal.com`) and a
  version mentioned among words ("introduced in v5.0") are not code. A run in
  the monospace font is reported when it reads as prose: a sentence of four or
  more plain words (letters only, capitalized at most at the start, and no
  brackets or `=`) with a word such as `the`, `of` or `for` among them, starting
  with a capital or ending in a full stop, or six or more plain words. So a type
  (`timestamp with time zone`), a command (`bundle exec rails server`), an
  expression (`name in (api, web)`) or a list of names between commas
  (`region, group, status`, `email: String!, password: String!`) is not prose. A
  document's own text, quoted as written (`pre`, or text that keeps its spaces,
  as a text diff's lines do), is left out, as is text whose font its renderer
  declared (a kit component's `font`, a `DataTable` column's included, marked
  `data-projections-font`). Set code in monospace (`Code`, `Identifier`,
  `Text variant="code"`, or a component's `font="code"`), and labels, prose,
  counts and descriptions in the UI font. The rule is the SDK's `codeIn` and
  `readsAsProse`. A definition naming a built-in renderer skips `code-font`
  (`ownCraftChecks`); the built-in's harness runs it instead.

The styling checks (`palette`, `type-scale`, `spacing`) measure the diff and,
with a progress mode, progress 0.5, at full and phone width (`palette` in light
and dark). The SDK's style lint (`@githubnext/projections-sdk/vite`) reports the
same problems in the renderer's own CSS at build time.

Checks follow the comparison modes the renderer declares
(`capabilities.comparisonModes`): `neutral-endpoints`, `quiet-endpoints`,
`step-holds` and `highlight-scope` run only with `animated` (a held pane is a
static comparison, with no endpoints), `pane-marks` with `side-by-side` or
`swipe`, and the `diff-*` checks only with `diff`. `affordances`, `rings`,
`legend`, `summary` and `selection` present a comparison in the renderer's
default (first) mode; `phone-overflow` and `stage-overflow` check every declared
mode.

Entities are elements with `data-entity-id`; emphasis is measured by comparing
painted styles, so the checks need no knowledge of your class names. A check
that doesn't apply (no steps, a single extraction) is skipped with a reason.

### Subtrees off the design system

A subtree marked `data-projections-off-system="<reason>"` is passed by the
checks of the design system's look and held to the behavior checks: see
[subtrees off the design system](off-system.md), which lists both groups.

## Pixel tests

`ringGeometry` and `ringPixelReport` (rings in pixels), `opticalInsets` (a
label's optical alignment) and `cornerReport` (rounded corners) judge what a
renderer paints from pictures of it: see [pixel tests](pixels.md).

## Your own assertions

```ts
import {expect, openStage, samples, test} from '@githubnext/projections-sdk/testing'

test('cards never overlap while scrubbing', async ({page, inspector}) => {
  const stage = await openStage(page, inspector, {scenario: 'service-map/payments-split', progress: 0})
  await stage.scrub(samples(40, {roundTrip: true}), async progress => {
    const boxes = await stage.frame.locator('[data-entity-id]').evaluateAll(/* … */)
  })
})
```

- `startInspector({fixtures, renderers?, cli?, port?, cwd?, env?})` starts the
  workbench and resolves with `{url, page(query), close()}`; the `test` fixture
  `inspector` does this per worker from the `projections` option.
  `connectInspector(url)` wraps one started elsewhere. The page answers only its
  own loopback address (`127.0.0.1` or `localhost` and its port) and relays the
  runner's request paths (`/api/`, `/renderers/`, `/custom-renderers/`,
  `/inspector/`) to the backend, keeping the renderer content security policy
  the backend sets.
- `openStage(page, inspector, request)` presents `{scenario}` (a key
  `<source>/<id>`, or a unique ID, with its comparator and presentation) or
  `{renderer, extraction}` /
  `{renderer, before, after, comparison?, comparatorOptions?}` (compared in the
  page with the default comparator). Optional: `comparisonMode` (`'diff'`
  presents one static comparison and sends no progress), `progress`,
  `direction`, `highlighting` (`'auto'`, `'off'` or a number), `selection`,
  `options`, `colorMode`, `reducedMotion`, `locale`, `pane` (`'before'` or
  `'after'`: one held pane of side by side or swipe, as a host presents it at
  progress 0 or 1), `width`, and `height` (a fixed frame height the frame fills,
  as a tab or pane gives one; by default the frame follows the height the
  renderer asks for). It resolves once the renderer has painted. In WebKit,
  which keeps every removed frame until its page navigates, it reloads the stage
  page after it has started 8 frames, so a spec that loads many scenarios in one
  page stays bounded in memory; page state from before is gone. `checkScenario`
  likewise runs WebKit's checks three at a time, each batch in a fresh stage
  page. Both retry once in a fresh page on `net::ERR_NO_BUFFER_SPACE` (Windows).
- The handle: `frame` (the renderer document), `iframe`, `subject`,
  `seek(progress, options?)` (resolves after the renderer acknowledges that
  exact progress), `scrub(progresses, check)`, `select(id)`, `hover(id)`,
  `setOptions`, `action(id)`, `setEnvironment`, `setWidth(px | null)`,
  `measure(call)` (a probe measurement in the renderer document) and `state()`
  (`{bundle, capabilities, progress, rendered, steps, selection, selections, controls, errors, rejected, …}`).
- `checkScenario(page, inspector, key, {checks?, shareLayouts?})` returns the
  results. The frames a check run loads share their graph layouts through the
  check probe, so each picture is laid out once and the frames are the same as
  when each lays out its own; `shareLayouts: false` lays out in every frame. The
  checks also share presentations: a presentation (the same documents, loaded
  the same way) that checks only read is loaded and sampled once, and loaded
  again only when a check seeks, selects, hovers or clicks in it.
  `expectScenarioToPass` asserts that none failed; `checkFailures(results)`
  formats failures. `scenarioKeys(path)` lists a file's keys, and
  `samples(n, {roundTrip})` makes evenly spaced progress values.

`./webkit-wasm` works around a WebKit bug on Apple silicon: Playwright's WebKit
sometimes runs a WebAssembly function's new optimized tier while JavaScriptCore
is still publishing it, so the web process dies of `SIGILL`, a module traps
where its code can't, or a test gets wrong results. WebKit changed that
publication upstream after the latest build Playwright has released, and a test
can't turn tier-up off. `webkitWasmRetries` (1 there, else 0) is a WebKit
project's `retries`. Its default export, a reporter, accepts a test that failed
and then passed on that retry, listing it with its first error on the console
and in the GitHub Actions job summary. It fails the run for a test that timed
out before passing, and for a retry anywhere else; `retryVerdict` is its rule.
Remove both once Playwright's WebKit includes the fix.

Inside this repository, the internal workspace's browser-safe entry
(`@githubnext/projections-renderer-testing`, which the Inspector uses) exports
the checks (`runChecks` over a `CheckDriver`), their titles and the in-document
measurements, such as `affordanceFailures`, which you can also pass to
`frame.locator('body').evaluate`.

## The workbench in a browser

```sh
npx projections-renderer-workbench --fixtures scenarios.json --renderer .   # prints its URL; npm run workbench in a scaffolded renderer
```

opens the same fixtures workbench as **Projections: Open Renderer Scenarios…**
in VS Code, in any browser: the Explorer lists the scenarios, the main view
presents them in every comparison mode with viewport presets, the **Checks**
panel runs these checks, and a changed scenario, fixture, comparator file or
bundle reloads. While the package runs `npm run dev`, the renderer loads from
its development server with hot updates (a VS Code webview can't frame loopback,
so it uses the built bundle). `--port N` picks the port; `--cli` the executable.

## How it works

In fixtures mode the Inspector injects a small probe (`./probe`, built from
`src/probe.ts`) into every renderer document it serves. The checks drive a stage
(a `RendererFrame`, as hosts use) through the renderer protocol and measure the
document through the probe over a `MessagePort`. The probe is never injected
outside fixtures mode.

This package depends only on the SDK's protocol types and the schemas, so
renderer packages can use it without a workspace cycle.
