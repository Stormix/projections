# Renderer kit: graph canvas and geometry

This page covers the shared graph canvas, ELK layout pipeline, card sizing,
orthogonal/S-bend edge routing, spline interpolation, and arrowheads used across
the kit's graph-based renderers.

**Graph canvas (`GraphCanvas`).** The graph, DAG, architecture, infrastructure,
and dependency graph renderers share `GraphCanvas` and pass it `RendererProps`.

**What the canvas draws.** Every renderer says what it draws with every paint
(the renderer message `drawn`), and `GraphCanvas` says it for its graph: the
cards and boundaries of the frame it settles on, after its mass folds, the
Changes scope and its cap, and how many are drawn as changes (a card holding
changes, `holdsChanges`, is one, and so is a card a changed relationship joins,
`changedEnds`). So a renderer that folds items before handing the canvas its
model, as the dependency graph folds transitive packages into the cards that
pull them in, is measured by its folded picture. The kit's other components
report themselves the same way (`EntityCard`, a `DataTable`'s rows, a `Group`
that presents an item, `Fold`, a card grid's fold and `MatrixGrid`'s values);
report what a renderer lays out otherwise with `useDrawnItem(changed)` for one
thing or `useDrawnPart(drawnSize(rows, holdsChanges))` for many, and the shell
sends the total of every part.

In diff mode, `GraphCanvas` renders one static union of both revisions (see
[Diff mode](renderer-kit.md#diff-mode)): every card and relationship sits where
the union layout places it and carries its change mark, while the host's summary
bar handles the change counts (see
[Presentation helpers and components](renderer-kit-components.md#presentation-helpers-and-components)).
For modified cards, `changedFields(row)` supplies the field-level changes drawn
inline. A modified relationship's changes (a dependency's version requirement, a
call's weight) are drawn on the card it points to, each led by the card it comes
from in the field's declared phrase (`checkout requires 2.3.1 → 2.4.0`), else by
its name, and its kind where more than one joins the two cards
(`← webfrontend (waits for) conditional`): every changed data field
(`relationshipLines`), or `changedRelationshipFields(row)`. A change the card's
detail already shows isn't repeated, and a relationship whose ends changed is
drawn as its old and new routes. Diff cards show their data in full
(`diffCardText`), wrapped with `wrapText`, the card expanding to hold it. Lines
break only between words: after a space or one of `, . _ / - :`, or before a
capital inside a camelCase name or a `(`, `[` or `<` that opens an argument
list, index or generic. Only a word longer than a line is cut with an ellipsis
(a title breaks it inside, `wrapTitle`), whole in the card's tooltip; past six
lines, the card says the full value is in the detail panel.

**Edge labels**: see [Renderer kit: edge labels](renderer-kit-edge-labels.md).

Several props tailor how cards look and behave:

- `compound` accepts `true` for module boundaries, or a list of entity kinds
  that can be boundaries; a contained card is placed in their nearest boundary,
  which is at least as wide as its heading, so a long name stays inside it.
- `kindLine` replaces a card's kind line (and a boundary's heading prefix) with
  renderer-supplied text—drawn in monospace when it is an identifier, with an
  optional sans `note`. The kind is the more important label: when the two don't
  fit, the note gives way first (to the card's tooltip), and a kind still too
  long is cut at its end, never its start.
- `icon(entity)` names a subject icon before a card's kind line (and a
  boundary's heading): one of the SDK's subjects, drawn from the host's icon
  token as everywhere else, or one of the kit's Lucide card icons
  (`cardIconNames`). Any other name draws nothing, so data may name it; either
  revision's icon keeps the kind line's room. See
  [subject icons](renderer-kit-type.md#subject-icons).
- `describeStatus` expresses a row's change in domain terms using `StatusPart`s
  (glyph, word, matching change color), drawn as one icon and one string
  (`statusLine`), keeping the comparison's standard wording in its accessible
  name (`Modified, Replace`).
- `focus` brings selected rows forward (`ids`), recedes everything else, and
  announces its `label` in the caption. Passing `focus` (even as `undefined`)
  reserves the caption strip up front so focusing never refits the graph. When
  selection is disabled (`RendererEnvironment.selectable: false`), no pane draws
  the caption strip. The graph gets that extra space, and clicks and hover do
  not select anything.
- `detail(entity)` draws a short monospace identifier at the right edge of the
  kind line (such as a package version) that crossfades between revisions.
- `metrics(entity)` returns `CardMetric` values like
  `[{value: 14, unit: 'tests', icon: 'flask-conical'}]`. The icon is optional.
  Each metric reserves its wider value's width and shows both values in Diff.
- `prose(entity)` marks human-language labels so they render in sans instead of
  monospace.
- `method(entity)` draws a route's method as a pill; band items take `method`.
- `synthetic(id)` marks presentation-only summary cards and links for collapsed
  items, giving them `data-graph-synthetic` instead of a selection ID.
- `compact(row)` draws a card as one quiet line (`compactCard`): its icon, its
  label in sans and its expander, with no kind line or status footer, on the
  stage's fill with muted text; a long label wraps after its words, dots and
  hyphens onto up to three lines before it is cut. It stands for items with no
  change of their own, such as the Changes scope's `2 unchanged packages`, and
  is laid out at its own size (`compactCardMetrics`), so its relationships meet
  its border. It is asked of the row a card is drawn from, so a card fading out
  of a view that no longer has it stays as it was drawn there. Renderers drawing
  their own SVG cards use `CompactCard` (a button at a given centre) or
  `CompactCardFace` (its surface and line) from the kit's React entry.

`GraphCanvas` fills the frame height with its caption pinned at the bottom. By
default, it scales the graph down (never above 1×) and centers it to fit both
dimensions. If that fit would shrink text below the 8 px opening floor
(`openingFloorPx`), it opens at the floor instead, anchored to the top row
(`contentStart`)—centered horizontally for top-to-bottom graphs, or at the
drawing's top-left corner for left-to-right graphs (`'top-left'`) so the first
layer is in view—and scrolls. The top row takes priority: when the first layer's
top card and the drawing's left edge can't both fit, it opens on the top row,
and the first layer can start past the left edge. When a focus request arrives
(`RendererProps.focusRequest`, from the host's `InitPayload.focus` or its
"changes only" filter), the canvas opens on that region (`focusArea`): fitted at
up to 1× and never below the floor unless the request specifies `fit`, centered
or anchored to its reading start when it overflows. A focus on changes frames
the changed cards and relationships with the cards at their ends; in the Changes
scope, it adds the context cards one relationship away from a changed card, not
the rest of the scope's context, which can be far wider than the change (a long
path that pulls in a dependency, say). In diff mode, if the whole graph does not
fit at the floor, the view opens on the changed region at the floor so a
content-sized frame still matches the content's height. Where the changed region
is larger than the view, it opens on the part that holds the most changed cards
whole, then the most of the cards their changed relationships join, in the room
the host's bands leave; its edges then move off cards they would cut, but never
so far that a changed card it showed leaves the view.

**Changing scope.** Switching between Changes and All moves the cards to the
other layout, slowing as they land, longer the farther they go
(`viewChangeDuration`; at once with reduced motion), the card in view both
scopes draw kept in place at the scale drawn. A fold's members open out of its
card and fold back into it; a relationship only one draws fades with its cards.

Hubs widen automatically to provide a separate port for each incoming
relationship (`fanInWidths`). Routes from a sibling block are counted once
rather than once for each card. A hovered, focused or selected relationship is
drawn over the others, and a selected or hovered card's relationships over the
rest, so each can be traced whole into a hub. Every relationship has an origin
dot where it leaves its source (`EdgeOrigins`, one dot per shared start), and
while it is ringed its line, origin dot and arrowhead all take the ring's color,
synthetic relationships included. A held pane lays out only its own revision
(`GraphTransitionOptions.held`). Fit is always the minimum zoom level:
`useStageZoom` multiplies the fitted scale, Fit resets it, and scroll positions
keep their center point across zoom changes. The canvas finishes layout before
its first paint and holds the shell's `rendered` acknowledgement via
`usePaintGate` so the host never reveals an unlaid-out frame. If layout takes a
while, a delayed status message appears; when step order changes, the previous
layout stays on screen until the next one is ready. Framing is computed across
all layouts so the view never zooms while scrubbing.

Cards carry `data-entity-id`; links carry it too (the relationship ID), with
`data-edge-key`, `data-from`, `data-to` and `data-end` (the arrow tip in SVG
units); the scroll container carries `data-projections-scroll="graph"` and
`data-zoom`. People zoom with `graphCanvasControls` (`zoom-in`, `zoom-out`,
`zoom-fit`), Ctrl/⌘-wheel or pinch, and pan by scrolling. A DAG of `job`s routes
each shared-prerequisite stage through one junction with a menu of its
dependencies. Past `graphEntityLimit` (500) entities, the changes then the most
connected are drawn, and a `Notice` says what was left out. Opened on an item it
presents (`focus.id`, as `--entity` sends), it lays out the item and up to 40
entities nearest it, centred on it, and until zoomed or panned draws only the
cards wholly in view and the lines between them.

**Graph layout.** Calling
`layoutGraph(nodes, edges, {orientation, compound, junctions, hints})` runs
ELK's layered algorithm (top-to-bottom or left-to-right) to position cards,
turning containment-only modules—or the kinds specified by `compound` (see
`boundaryKinds`)—into compound boundaries (`moduleGroups`). Disconnected
subgraphs share layers, and cards within a layer align along the edge where
their incoming relationships arrive (top or left) so each layer forms a clean
baseline. By default ELK picks each card's layer to keep relationships short, so
a card can sit next to the cards it leads to rather than right after the ones it
follows. `layering: 'depth'` instead puts every card in the layer of its longest
chain from a card with no incoming relationships, so each layer is a stage, the
way github.com draws a workflow run's jobs by `needs`. Cards with no
relationships go in the first layer, and `junctions` is ignored, since each
junction would take a layer of its own.

**Cycles.** ELK lays out a graph with no cycle: before it runs, `breakCycles`
takes out each relationship that returns to a card still on its path in a
depth-first search from the sources, and every relationship from a card to
itself. A step of a transition takes out the relationships its union laid out
against the layers, so each step breaks its cycles the same way. Once the rest
is placed and routed, `routeCycles` draws them round it. A **back edge** leaves
its source's exit face as that card's other relationships of its bundle do, runs
through the gap after the source's layer to a lane beside every card the layers
between hold, back along it, and through the gap after its target's layer into
the target's exit face, near its corner toward the lane, with its arrowhead
pointing against the layers. Back edges from one card drawn alike share their
run and part at their lanes; one spanning fewer layers takes the inner lane. A
**self-loop** is a small arc on its card's far side across the layers (the
right, top to bottom; the bottom, left to right), leaving and re-entering that
face with its arrowhead pointing back in. Off the top-to-bottom column grid,
whose route channels hold it, ELK lays a looped card out with room beside it for
its loop.

**Mass changes.** In a comparison, a dozen or more sibling cards
(`massFoldMinimum`, twice `blockMinimum`) removed together fold into one card
(`foldMassChanges`): cards of one kind with the same status in the same
container, or at the top level, whose container stays. The card takes their kind
and status, so it is drawn in the removed style, and counts them with the
definition's noun (`presentation.kinds.<kind>.noun`, else the renderer's
`nouns`): "48 tables removed". With neither, it writes the kind exactly as
extracted with the count after it, "table (48) removed": the kit never derives a
plural from a kind's name (`kindCountText`). A renderer that draws cards under
kinds of its own, other than the kinds the summary bar counts (the dependency
graph draws an npm workspace's `external-package`s as packages), provides its
words for them around the canvas with `KindNouns`, built from the frame's
(`useKindNoun`, which gives `undefined` for a kind nothing declares words for).
The Changes scope's folds and neighbour groups ("3 unchanged packages", else
"package (3) unchanged") and a sibling block's tray ("11 tools", else "tool
(11)") count the same way. It stands for the cards, the parts they contain and
their relationships: a relationship to a card that stays is drawn once from the
fold for each other end, kind and direction, and the fold and its links join the
first step that changes any of them. Additions fold the same way. The card keeps
a `data-entity-id` of its own (`pk-mass:`, its status, kind and container, or
for top-level cards the first it folds, so two folds of one kind never share it)
and lists everything it stands for in `data-entity-aliases`, so the host's
selection, hover, filter and annotations of a folded item find it; the canvas
moves a selection, focus request (`--entity`) or `focus` of a folded item onto
the card. Activating the card, or one of its links, opens its cards in place;
the card stays, labeled "Hide 48 removed tables", as the way to fold them again,
until the document changes. `CardGrid` folds its `EntityCard`s the same way, and
folds a run of a dozen or more unchanged cards with nothing between them into a
`Fold` band across the grid ("14 unchanged services", else "service (14)
unchanged": `Fold` takes the plural `noun`, or the `kind` as written), except
under the Changes scope, which shows its unchanged cards as context. A grid
reads each card's status and kind from its `change` row, and a card a fold takes
keeps its place, hidden. A single revision folds nothing. `Fold` takes an `id`
and the IDs it `presents` for a fold the host can find its items on.

A renderer that lays out its own model, as the database renderer does, folds the
same way with `useMassFolds(props)`: it returns the props to draw (`model` and
`schedule` folded, emphasis, selection and focus request moved onto the cards,
and `onSelect` of a fold's card or link opening it) and, for each card (an
entity row whose ID `isMassFold`), the items it presents (`aliases`). Draw the
card in its status's style with its `label`, `data-fold`,
`data-projections-action` and `data-entity-aliases`, and draw a fold's links
without a `data-entity-id`, since they stand for no item of the host's. Pass
`{byNeighbours: false}` as its third argument when the top-level items share one
namespace, as a schema's tables do, so they fold by status and kind alone rather
than only when they share their neighbours.

**Identical changes.** In the Changes scope, the canvas draws each group of
identical changes as one card that counts them and opens in place: see
[Renderer kit: identical changes](renderer-kit-change-groups.md).

**Sibling blocks.** When six or more cards (`blockMinimum`) share every
relationship, they wrap into a block instead of stretching their layer into one
long row. Sharing every relationship means having the same sources and targets,
of the same kinds, drawn the same way (`LayoutEdge.bundle`). ELK places the
block as a single node. Its cards fill lines in reading order inside a tray
about three times as broad as it is deep; in a top-to-bottom graph, the cards
sit on the column grid. One route runs from each source into the tray, entering
directly across from the source where possible, and one route runs from the tray
to each target. Each relationship keeps its own link on the shared route so it
can still be selected and marked. Links into or out of a tray carry
`data-to-block` or `data-from-block`. The canvas draws each tray under its cards
with a caption that counts the cards and, while changes are emphasized, shows
how many each change touches (`11 tools +11`). `GraphLayout.blocks` lists each
block's tray and cards. Within a frame, each block in `blocks` is as visible as
its most visible card. Each step of a transition keeps the union's blocks
(`GraphLayoutOptions.blocks`) so the same cards stay together through the
animation.

**Wrapped layers.** In a top-to-bottom graph without boundaries, a layer of more
than six columns (`wrapAcross`) wraps into rows instead of one long row: as few
rows as hold six columns each, about as full (22 cards in rows of 6, 6, 6 and
4), in the layer's order, every row starting at the block's first column on the
column grid. A card counts its columns as the grid does, and a sibling block
counts the columns it spans. Six matches `blockMinimum`, where a row of alike
cards already wraps, and keeps a row of the kit's widest cards about 1,600 units
wide. It is a count rather than a width, so a card keeps its cell when the other
revision's cards are a different width. Each row is a layer of its own, a layer
gap apart. ELK places the block with each column held together and the layer's
relationships entering its columns' top cards and leaving their bottom ones, so
nothing runs through the rows while the cards are placed; the kit's router then
routes every relationship to its own card. Relationships into the layer come in
from above, down the channels between the columns and the rows' gaps, and those
out of it leave from below the same way, around every card. `GraphLayout.wraps`
gives each wrapped card's cell (its row and column). Each step of a transition
keeps the union's cells (`GraphLayoutOptions.wraps`) and moves its block back
onto the union's columns, so a card keeps its cell from Before to After and
never moves sideways. Left-to-right graphs, graphs with boundaries and graphs of
more than 300 relationships keep each layer in one row: rows of a left-to-right
graph sit too close for a route between them, and the largest graphs would pay
many times their layout cost for the routes between rows.

For flat graphs with relationships and 300 or fewer nodes, ELK first orders
cards to minimize crossings and then places them with one centered port per face
using the narrowest of the four Brandes–Köpf alignments rather than their
balanced average. That keeps linked cards directly in line whenever possible
(parents over children, chains in neat columns). The chosen alignment is
recorded on `GraphLayout.alignment` based on which edges came out straight. Each
step of a transition inherits the union's order and alignment
(`GraphLayoutOptions.alignment`) and shifts onto it as a unit so the graph never
swings sideways between steps. Graphs with boundaries, graphs with no
relationships, and graphs over 300 nodes use ELK's balanced placement in a
single pass.

Because browsers funnel every ELK call through one Worker, ELK runs are the main
layout cost: a standalone layout takes two runs, a transition step takes one,
and each layer-gap expansion adds one more. Hinted layouts preserve the hint's
layers and in-layer order using interactive layering from each card's hinted
corner (and since ELK ignores interactive layering inside compound graphs,
hinted compound layouts pin each card directly to its hinted layer and in-layer
slot instead). Layout is deterministic—identical graphs always produce the same
geometry regardless of input order (see also `compareIds`). Browsers execute ELK
in a Worker built from a `blob:` URL (allowed by the renderer policy's
`worker-src`), falling back to the main document if Workers are blocked; Node
runs it in-process.

Nodes can declare their own `width` and `height` (`LayoutNode`), defaulting to
`cardWidth` (200) and `cardHeight` (56 for a kind line and label, 36 for a file,
plus 18 units for the comparison status footer). Cards in a layer are spaced
`nodeSpacing` (24) apart, and cards of varying widths in a left-to-right layer
align on their entry edge. Cards in a layer also share a uniform depth
(`layerBands`): every card in a top-to-bottom layer matches the tallest card in
that layer (or the widest in left-to-right), giving the layer shared top and
bottom edges. Transitions take these band depths from the union layout (single
extractions use their own) so cards never resize while scrubbing; graphs with
boundaries keep their individual sizes, and so does the diff (`bandsLayers`),
where a card grown for its field lines would leave the unchanged cards beside it
tall and empty: they still start at the layer's top (or left) edge.

Across layers, cards snap onto a shared column grid (`snapToGrid`) with column
lines spaced `nodeSpacing` beyond the standard card width starting from the root
padding, placing every card's leading edge on a grid line. Each layer preserves
ELK's ordering while assigning cards to the nearest free columns to their
Brandes–Köpf positions, keeping vertical chains aligned while allowing wide hubs
to span multiple columns. Junctions sit centered between the cards they join,
and transition steps shift by whole columns so cards stay locked to the union's
grid. Routes then navigate between the snapped cards using a direct S or a
corridor between columns, falling back to routing around cards when ELK's
original path no longer fits. Graphs with boundaries and left-to-right graphs
with mixed card heights keep ELK's placement directly.

**Dense text-driven card sizing.** `graphCardsWidth` takes the widest
`graphCardWidth` in either revision, including the kind, note, detail, label and
status footer. `cardWidthRange` limits this to 112–216 units plus room for
icons, metrics and expanders. A long label wraps onto up to `titleLines` (3)
lines (`labelLines`, `cardLabelLines`), growing the card vertically. Only the
widest line of its balanced block counts toward the shared width (the
[wrap-before-truncating rule](renderer-kit-type.md#wrap-before-truncating)).
`cardTextMetrics` holds the insets, baselines, and character advances used to
measure text (monospace at 0.6 em and the sans average, rounded up at the
theme's extra-small size; `GraphCanvas` scales these by the theme size divided
by 12 so VS Code's 11 px type yields slightly narrower cards). A label past its
three lines is cut keeping its end (`cutKeepingEnd`), and a kind line or detail
longer than its one line is cut at its end (`kindText`, `cutText`), each with
the full string in the tooltip. Because width is fixed across all progress
values, cards never resize during playback. Single-revision views have no change
status, so they omit the footer and are 18 units shorter.

**Centered comparison footers.** In a comparison, the footer band centers its
status icon and wording together at every scale and opacity so text never
jitters during fades or zooms. If a status exceeds the band width, it truncates
with an ellipsis (trimming the last word first) and puts the full text in its
tooltip (`SvgChangeStatus` with `anchor: 'middle'` and `room`). Additional
footer lines center on the same axis: `SvgFooterRow` renders change details
(such as `Lifetime Scoped → Singleton` or gained/lost links) inside
`cardFooterRoom(width)` (card width minus horizontal text insets), wrapping onto
extra centered lines when needed so text never crowds the card edges while
keeping each row's vertical position stable. The HTML footer in `EntityCard`
uses the same band—same rule, tint, centered layout, and ellipsis truncation.
Its space is reserved, and it fades with `emphasis`. Don't place status text in
a card yourself; the `status-bands` check fails on status text outside the kit's
bands and status cells, which mark what they draw (`data-projections-surface`).

**Card change marks (`CardChangeMarks`).** `CardChangeMarks` draws the standard
visual treatment for a changed SVG card: a soft change-colored fill, a strong
border, and a ruled status band across the bottom with centered status text.
Custom SVG renderers—such as the dependency injection renderer—reuse it to match
graph cards directly, passing `fill: false` when child parts tint their own
slices. Cards that display internal changes (old/new values or changed fields)
and cards marked `pk-holds-changes` (`GraphCanvas`'s `holdsChanges`, for a card
presenting changed items folded into it) stay visually neutral—no fill, neutral
border and band—so change colors never nest. Their status words keep their
change's hue: they say what happened to the card, beside what changed in it
rather than around it. Boundaries containing changed cards or links stay neutral
in the same way (`boundariesHoldingChanges`).

**Edge routing.** Across every graph view (graph, DAG, architecture,
infrastructure, dependencies) as well as dependency injection arrows and
database links, each relationship is **drafted as one clean S** (`sBend`): a
perpendicular stub leaves the source (at least `routeTail`, 8 units), a quarter
circle turns sideways, a straight run crosses the gap perpendicular to the
layers, a second quarter circle turns back, and a straight stub enters the
target perpendicular to its face, finishing with the arrowhead's lead-in
(`arrowHeadReach`). Straight segments are never diagonal, every join is
tangent-continuous, and routes have a single inflection without doubling back.
Every turn uses `routeRadius` (20), with one exception: when the lateral offset
is smaller than two radii, the straight run disappears and the two arcs meet
directly at less than 90° as a gentle wave rather than two tight hooks. (`sTurn`
computes this geometry without rendering it.)

A route prefers to turn in the gap immediately after its source (its band to the
next layer) so edges leaving the same card in the same direction share a single
trunk before fanning out straight to their targets. If that band is blocked, it
tries the full span or uses `gappedBend` in the widest gap between
rows—whichever clears every card by at least 8 units. Its horizontal run stays
centered in the band, shifted only for track separation and only as far as both
turns keep their full radius. Only when no single S can reach the target does a
route fall back to ELK's orthogonal path around cards, smoothing each jog with a
centered S (`smoothRoute`); ELK keeps jogs spaced a full turn plus the arrowhead
lead-in from each layer so those turns keep the full radius as well.

Outgoing edges from a card share a single centered port on the exit face—unless
the card has just one outgoing edge whose target port sits directly across on
the exit face (clear of the corners), in which case it leaves straight across.
Incoming edges distribute evenly across the entry face (two enter at the thirds)
in the order of their source positions, inset at least `portInset` (16) from the
corners so arrowheads stay well separated; a lone incoming edge enters at the
center (`spreadPorts`, also used by dependency injection arrows and database
rows at up to `portSpacing` (16) apart to fan links cleanly around a row's
anchor).

When multiple runs would overlap in the same gap, `routeTracks` assigns separate
tracks `trackSpacing` (10) apart (`RouteOptions.track`), one trunk per track,
ordered to minimize crossings (between two edges heading the same way, the one
leaving later turns first) and kept clear of around-card routes. The default
layer gap is `layerGap` (64.5: one tail, two full turns, and the lead-in). If
tracks need more room, layout re-runs with the gap expanded by the deficit—up to
three times, or once for compound graphs (`GraphLayout.layerGap`)—preserving
card order and alignment. Transitions reuse the union's gap across every step
(`GraphLayoutOptions.layerGap`) so cards never jump between steps.

Converging routes are prevented from crossing: one turns earlier or later in its
band, shifts to a later gap, or routes around via a card corridor or ELK's
course. Corridor routes leaving one port the same way jog as one trunk, as
direct routes do, so routes drawn differently out of the same card keep tracks
of their own. Corridors are re-solved after sibling moves, crossing trunks swap
runs, and ports swap only as a last resort; routes leaving the same card never
cross either (`routesCross` and `routeCrossings` treat routes sharing a start or
end point as touching only there). A card with one incoming route that cannot
arrive straight takes it at the center. `GraphLayout.ports` stores each edge's
ports and, for a single S, its band and track (`RoutePorts`), while `tidyRoute`
strips floating-point slivers. Diff mode renders its union layout with the same
routing pipeline.

That polish has a budget for each pass (`passPolishSamples`): each routing pass
weighs routes against the others they may cross only until it has walked its own
budget of route samples testing for crossings. Around hubs hundreds of long
routes share, that work grows with the square of their routes; past its budget,
a pass leaves the rest of its routes as they are: routes it builds take one S
where it is clear and ELK's course elsewhere, and runs sharing a gap still take
tracks of their own in the rule's order. A pass that spends its budget never
starves the passes after it. Every route is still drawn, and ordinary graphs
stay well within every budget.

**Splines and transition morphing.** The spline utilities—`splinePath`,
`interpolateSpline`, `withSegments`, `followEndpoints`, `arrowEnding`,
`inwardNormal`, `sampleSpline`, `cubicPoint`, `lineSpline`, `joinSplines`,
`roundedSpline`, `inflections` (visible changes in turning direction), and
`largestTurn`—drive smooth per-frame edge routing. At every progress value, a
route that is a single S in both endpoints is recomputed live with `sBend`
between the moving cards, carrying its ports, band, and track along. Other
routes morph segment-by-segment by arc position while preserving tangent
continuity; if morphing would clip a card, wiggle, bend further than either
endpoint, or slant a straight run, the route crossfades out and in instead while
anchoring its tail stub and lead-in to its cards so their lengths never distort.
A route between still cards keeps one course that fits every layout instead.
`drawnEdge` and `cardBox` expose a frame's rendered edge and card geometry.

**Arrowheads.** Every kit renderer draws the same arrowhead via
`arrowHead(tip, direction)` and `arrowHeadStyle(color)`: an equilateral triangle
with gently rounded corners (`arrowHeadLength` 8.5 from tip to base,
`arrowHeadCornerRadius` 1.25, drawn as an inner outline with round joins so the
painted tip lands squarely on `tip`). The tip **touches** the outer edge of the
target card's painted border without overlapping it. Because kit cards stroke
their border centered on the box, the tip stops half a border width outside the
box (`cardBorderOutset`, passed to `arrowEnding(points, box, outset)`,
`drawnEdge(…, outset)`, and `boxEdge(…, outset)`, defaulting to the theme stroke
width). Thicker change borders are inset by the difference (`emphasisInset`) so
the border never expands into the arrowhead; `useBorderWidths(ref)` reads the
theme's `--stroke` and `--stroke-strong` widths. Renderers whose cards use an
outer ring pass that ring's width instead (for example, database tables pass the
strong ring width for changed tables in diff mode and zero for a removed table's
inset outline). In diff mode, an SVG item's strong change edge (`pk-diff-shape`)
is inset by `emphasisInset` the same way.

Each head points along the inward normal of the face it meets, and the shaft
stops at the center of the flat base after a collinear straight lead-in
(`arrowHeadLeadIn`, as long as the head itself); routes curve into that lead-in
via `arrowEnding`, never directly into the head, so no route bends right behind
its arrowhead. `GraphCanvas` layers shafts beneath cards and arrowheads in their
own top layer (`.graph-arrowheads` > `.graph-link-head[data-edge-key]` >
`.graph-arrowhead`, carrying `data-direction` and `data-base`) so tightly packed
cards never clip an arrowhead. Change emphasis is applied directly to the shaft
stroke and head fill, never as a duplicate line.

**Card-to-card arrows (`boxEdge`).** For renderers that position cards
themselves, `boxEdge` and `edgeArrowHeadLength` produce card-to-card arrows that
stop at the arrowhead base after the same straight lead-in, with
`EdgeArrowMarker` drawing the matching SVG marker. Downward arrows follow the
same S-bend discipline as graph routes: a single S turning in the gap below the
source (sharing a trunk with sibling arrows), or an S into the nearest clear
corridor between cards, straight down, and an S above the target. The result's
`turns` (and `boxEdgeTurn`) report the turn positions so a renderer can assign
tracks with `routeTracks` and re-route with `tracks`, just as dependency
injection's `routeLinks` does.

**Boundaries round cards.** A renderer that draws regions round its cards (a
dotted outline with a heading, say) passes them to `boxEdge` and `routeBoxEdge`
as `boundaries`, in an options object in place of `style`
(`boxEdge(from, to, obstacles, {style, ports, boundaries})`). Draw each with
`boundaryAround(members, {heading})`, which pads its cards by `boundaryPadding`
(room for an arrowhead, its lead-in and `boundaryGutter` inside the outline) and
reserves the heading's row above them, and returns the outline and heading boxes
to draw and to route by. Arrows then keep to them: they cross an outline only to
leave their source's boundaries or enter their target's, square to it and at
least `boundaryCornerClearance` from its corners; never run along an outline
within `boundaryGutter`; never cross a heading; and go round a boundary that
holds neither end. The renderer checks' `link-craft` measures the same rules in
the drawn document, for any renderer that marks its regions
`data-projections-surface="group"`.

**Gap centring.** Where an arrow runs through the gap between two boundaries'
facing outlines (`boundaryGaps`: one's right side and another's left, or one's
bottom and another's top, with nothing between them), the run lies on the gap's
centre line (`gapCentre`), as far from one outline as the other. Arrows drawn
together that share a gap would lie on one another there. `boxEdge` reports each
arrow's runs through gaps as `gaps`. Pass them to `gapLanes`, which spreads runs
that overlap along a gap evenly about its centre line, `trackSpacing` apart
(closer where the gap is narrower), ordered so their legs in and out cross each
other least. Then re-route each arrow with its lanes as `gapLanes`:

```ts
const gaps = boundaryGaps(boundaries)
const first = wires.map(w => boxEdge(w.from, w.to, obstacles, {ports: w.ports, boundaries}))
const lanes = gapLanes(first.map(edge => edge.gaps), gaps)
const edges = wires.map((w, i) => boxEdge(w.from, w.to, obstacles, {ports: w.ports, boundaries, gapLanes: lanes[i]}))
```

An arrow that drops down a gap onto a card below it should end on the gap's line
too, or it jogs once it leaves the gap. Ports are the renderer's to choose, so
`boxEdge` never moves one, and keeps the legs they fix: an arrow between ports
in line keeps its straight shaft through a gap, centred only by aligning its
ports. `gapAlignedPort(edge.gaps, target)` gives the point on the target's
facing side in line with the arrow's last run through a gap, where that line
meets the side at least `portInset` from its corners. Re-route with it as
`ports.end`, after the lanes:

```ts
const ends = edges.map((edge, i) => gapAlignedPort(edge.gaps, wires[i].to))
```

ELK ([elkjs](https://github.com/kieler/elkjs), EPL-2.0) is roughly 1.6 MB of
JavaScript. Because each renderer bundle is a self-contained single document,
every bundle using `GraphCanvas` embeds a copy as a string executed in the
Worker, with its license and source recorded in the bundle's
`THIRD_PARTY_NOTICES.txt`.
