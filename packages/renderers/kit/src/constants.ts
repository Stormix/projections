// The kit's sizes, thresholds and limits, each named and documented once (docs/maintainers/linting.md#rules-of-our-own).
import type {Window} from './stages.js'

/**
 * The least share of a passage's word characters a word diff must keep for `proseDiff` to draw it as runs: below it,
 * most of the passage changed, and interleaved fragments read worse than the old passage struck through and the new
 * one after it. Measured against the shorter of the two passages (`isRewrite`).
 */
export const proseKeptShare = 0.45

/**
 * How alike a removed and an added list item must read for `listDiff` to pair them as one reworded item: the share of
 * the shorter item's word characters a word diff of the two keeps (`itemLikeness`).
 */
export const listPairedShare = 0.5

/**
 * The most items either list may have for `listDiff` to align them item by item; past it, the lists are compared as
 * wholes (every item that differs removed or added), since alignment takes time in the product of their lengths.
 */
export const listDiffMaxItems = 1000

/**
 * The most tokens (words, spaces, punctuation) either passage may have for `proseDiff` to align them word by word, as
 * the SDK's `wordDiff` allows; a longer passage is drawn as a rewrite.
 */
export const proseDiffMaxTokens = 2000

/**
 * The most removed and added items `listDiff` compares for rewording (`pairRewords`), each comparison a word diff: past
 * it, the items left are drawn removed and added, so two long unrelated lists never take seconds to draw.
 */
export const listPairComparisons = 4000

/**
 * How much crossing work each routing pass may spend polishing its routes, in samples walked (its run's meter's `walked`:
 * both routes' samples for each pair whose bounds meet): a corridor between cards, tracks ordered to cross least,
 * converging routes untangled, trunks swapped and hidden lines moved off. Each weighs a route against the others it
 * may cross, so around hubs hundreds of long routes share (a module every example calls, a variable every resource
 * reads) the work grows with the square of their routes, and a graph of thousands of relationships took minutes.
 * Past its own budget, a pass leaves the routes as they are: routes it builds take one S where it is clear and ELK's
 * course elsewhere, runs sharing a gap still take tracks of their own in the rule's order, and the gap still grows for
 * them. Every route is drawn, with less polish. Each pass has a budget of its own (`separate` one for each time it
 * runs), so one that spends more never starves the passes after it; together they come to the 300 million samples
 * routing once shared. Each sits well above the most its pass spends drawing any scenario the renderers draw,
 * measured in the browser (in millions: build 10.1, separate 33.6 and corridors 13.2, trunks 10.1 and unhide 5.2 on
 * the large workspace, untangle 100.3 on the hub-heavy module graph; ports none), so they bound only graphs heavier
 * than those.
 */
export const passPolishSamples = {
  ports: 2_000_000,
  build: 20_000_000,
  separate: 45_000_000,
  untangle: 140_000_000,
  corridors: 20_000_000,
  trunks: 15_000_000,
  unhide: 13_000_000,
} as const
/**
 * Every pass's budget together, `separate`'s counted for each of its two runs: what a routing context has outside the
 * pipeline, which gives each pass its own (`passPolishSamples`). The pipeline's test checks the two agree.
 */
export const routePolishSamples = 300_000_000

/** Sample spacing, in layout units, of the routes `separateBundles` counts crossings of. */
export const bundleSampleSpacing = 8

/** How near, in layout units, a crossing of bundled routes may come to a point they share before it counts. */
export const bundleCrossingRadius = 6

/** The cell, in layout units, crossings of bundled routes are counted in: crossings this close are one place. */
export const bundleCrossingCell = 4

/** The least presence (`rowPresence`) a table row or a group's heading is drawn at; at or below it, it is absent. */
export const tablePresentFrom = 0.01

// policy/emphasis.ts

/**
 * The emphasis a change needs to be drawn (`isDrawn`, above `drawn`) and to be said to assistive technology
 * (`isAnnounced`, from `announced`), and the opacity below which a fading item isn't drawn at all (`isShown`, above
 * `present`).
 */
export const emphasisThresholds = {drawn: 0.01, announced: 0.05, present: 0.001} as const

// arrowhead.ts

/**
 * The one arrowhead every kit renderer draws: an equilateral triangle with
 * slightly rounded corners. Its rounded tip touches the target exactly, and
 * the relationship's shaft ends at the middle of its flat base, so the stroke
 * never reaches the point. Every unit is in the drawing's own coordinates, so
 * heads scale with the graph's zoom like its strokes.
 */

/** From the rounded tip to the flat base, along the head's axis. */
export const arrowHeadLength = 8.5
/** Radius of the head's rounded corners. */
export const arrowHeadCornerRadius = 1.25
/**
 * Shrinking an equilateral triangle by a distance on every side shortens its height by this many times it: the
 * arrowhead's inner outline is the head shrunk by its corner radius.
 */
export const insetHeightFactor = 3
/** √3: an equilateral triangle's height is √3/2 of its side, and its half base its height over √3. */
export const rootThree = Math.sqrt(3)
/** The side of `arrowheadPath`'s arrowhead by default. */
export const arrowheadSide = 7

// card-icons.ts

/**
 * A card icon's box, in card units: `size` square, `gap` before the kind line's text, and `ink`, Lucide's margin
 * inside its 24-unit box at that size, which the box is pulled left by so the glyph lines up with the text below it.
 */
export const cardIconMetrics = {size: 14, gap: 5, ink: (14 * 2) / 24} as const

// card-text.ts

/**
 * Graph card text in card units at the type scale's default extra-small size (12); a theme with another size scales
 * the advances (`textScale`, its size over 12). Advances are rounded up from Projector Mono's 0.62 em (7.44) and
 * Projector Sans's average (6.1 regular, 6.3 semibold), so text never needs more room than a card makes for it.
 */
export const cardTextMetrics = {
  /** Space between a card's sides and its text. */
  inset: 16,
  /** Space a comparison's centred status keeps from the card's sides; a status wider than the rest is cut short. */
  footerInset: 8,
  /** Where a file card's text starts, after its icon. */
  fileInset: 40,
  /** Baselines from a card's top: its first line (the kind line, or a file's path), and the label under a kind line. */
  firstBaseline: 21,
  labelBaseline: 41,
  /** Space between the baselines of a label wrapped onto more lines (see `GraphCanvasProps.labelLines`). */
  labelLine: 16,
  /** Advance of a character of code (identifiers, versions, paths), of human text, and of a semibold label in sans. */
  monoAdvance: 7.5,
  proseAdvance: 6.6,
  labelAdvance: 7,
  /** Space between a kind line (and its note) and the detail at the card's right. */
  detailGap: 8,
  /** Most characters of a detail (a version) a card shows; longer ones end in an ellipsis. */
  detailLength: 14,
} as const
/**
 * How a label drawn in runs is cut short on one line (`cutRuns`): its ellipsis takes the place of this many characters
 * of the run the cut lands in, in that run's font, and the label keeps at least this many of its own graphemes.
 */
export const labelCutMetrics = {
  ellipsisCharacters: 1,
  leastKept: 1,
} as const
/**
 * The narrowest and widest graph card, in card units (the widest grows by an icon's room on a card with an icon, see
 * `GraphCanvasProps.icon`). A graph's cards share one width, what its longest card text needs between the two (see
 * `graphCardWidth`), so a graph of short names packs densely and its layers stay aligned;
 * text longer than the widest card holds is cut short with an ellipsis, and the card's tooltip has it whole.
 */
export const cardWidthRange = {min: 112, max: 216} as const
export {httpMethodPill, svgMethodMetrics} from './constants/http-method.js'
export {drawsWindow, freeEndRuns, squareSlope} from './constants/square-routes.js'
/** A recessed card section: room for a leading icon, rows, and overlapping system discs. */
export const bandMetrics = {
  width: 320,
  leading: 22,
  top: 8,
  bottom: 10,
  row: 20,
  gap: 7,
  groupGap: 12,
  disc: 20,
  stride: 15,
  labelGap: 5,
  glyph: 12,
} as const
/**
 * A card's subtitle (see `GraphCanvasProps.subtitle`): human text under the label, `line` apart, its first baseline
 * `gap` under the text above it, on at most `lines` lines.
 */
export const subtitleMetrics = {line: 16, gap: 17, lines: 3} as const
/** Most characters of a kind line a boundary's heading shows; longer ones end in an ellipsis. */
export const kindLineLength = 25
/**
 * The wrap-before-truncating rule's line limit for a title (a graph card's label, a group's title): a title longer
 * than its line wraps between words onto up to this many lines, its box growing to hold them, and is cut only past
 * them (`cutKeepingEnd`). Three lines hold a sentence-long task name or a long dotted package ID
 * (`Microsoft.Extensions.DependencyInjection.Abstractions`) whole on the widest card, which stays wider than tall.
 */
export const titleLines = 3

// diff/values.ts and diff/lines.ts

/**
 * The most characters a list or an object written as a literal may take (`valueLiteral`: `["web", "api"]`,
 * `{ cpu: 2, memory: "4Gi" }`): past it, the value is named by its shape (`list of 40 items`), and a change between two
 * such values by the paths that changed in it (`changedDetails`), never drawn as JSON or as an unbounded string.
 */
export const changeValueLength = 80

/** The most paths within a value a change names (`changedDetails`) before it counts the rest (`and 3 more`). */
export const changedPathLimit = 3

// card-text.ts, react/graph-canvas/canvas.tsx and react/graph-canvas/entity-card.tsx

/** The type scale's default extra-small size, CSS px: card text's advances are measured at it, and a theme's scales them. */
export const defaultTextSize = 12
/** Room beside an expander on a card, past its own size. */
export const expanderGap = 4

// content-start.ts and react/graph-canvas/framing.ts

/** How far from the view's edge, CSS px, content opens by default (`contentStart`). */
export const contentStartMargin = 12

// cut.ts

/**
 * The most of a cut line the end `cutKeepingEnd` keeps may take, the ellipsis aside: the rest is the text's start, so
 * a cut line still reads from where the text starts and ends where it ends.
 */
export const keptEndShare = 2 / 3

// content-start.ts

/** Room left between a view's edge and a card it no longer cuts, content units. (`content-start.ts`, `react/graph-canvas/framing.ts`). */
export const cutCardMargin = 8

// edge-arrows/boxes.ts

export const clearance = 12

// diff-card/lines.ts and diff-card/metrics.ts

/** A changed value's excerpt keeps at most `most` characters of context either side, and at most a quarter of its budget. */
export const excerptContext = {most: 12, budgetParts: 4} as const
/** Excerpt budgets shrink by `shrink` each try while the change doesn't fit, down to `least` characters. */
export const excerptBudget = {least: 4, shrink: 0.75} as const
/**
 * A diff card's spacing in card units: its line pitch, the extra space above the label and above the field changes,
 * the space under its last line, and how many lines a field and a field value take before the detail panel shows them.
 */
export const diffCardSpacing = {line: 14, labelGap: 6, fieldsGap: 6, bottom: 15, fieldLineLimit: 3, valueLineLimit: 6} as const

// emphasis.ts and zoom.ts

/** Values written into CSS or a style (an emphasis's stroke weight, the dot grid's opacity) are rounded to a thousandth. */
export const cssPrecision = 1000
/** A `color-mix` share is a percentage of this whole, and a `vh` length a hundredth of the viewport's height. */
export const percentWhole = 100

// emphasis.ts

/** How much heavier than a border a graph's relationship line is drawn, at rest: every graph renderer's edges. */
export const graphEdgeWeight = 1.4

// motion.ts

/** The easing polynomials' coefficients, by term: smoothstep is 3t² − 2t³ (`two` is literal), settle 6t² − 8t³ + 3t⁴, smootherstep 6t⁵ − 15t⁴ + 10t³. */
export const smoothstepTerms = {t2: 3} as const
export const settleTerms = {t2: 6, t3: 8, t4: 3} as const
export const smootherstepTerms = {t5: 6, t4: 15, t3: 10} as const

// stages.ts

/**
 * How a step's window is shared out (`stepWindows`). A step that removes and adds at once fades out over its first
 * `fade` and in over its last, `fadeAt` of the window from its middle, and moves over the middle `move`. A step that
 * only removes or only adds fades for `fade` at its start or end and moves for `move` at the other.
 */
export const restructureWindow = {fadeAt: 0.8, fade: 0.2, move: 0.6} as const
export const oneWayWindow = {fadeAt: 0.65, fade: 0.35, moveAt: 0.35, move: 0.65} as const

// summary.ts, surfaces.ts, svg-status.ts, table-controls.ts and wrap.ts

/** Room a summary message keeps for its envelope, under the protocol's message limit, in bytes. */
export const summaryEnvelopeBytes = 512
/** How far apart a route is sampled to find the cards it crosses: well under a card's height, so a route through one has samples inside it. */
export const crossedSampleSpacing = 8
/**
 * Icon size, gap after an icon, gap between parts of an SVG status line, and the estimated advance of a status word's
 * character at the type scale's default size (12), in user units.
 */
export const svgIcon = 12,
  svgIconGap = 2.5,
  svgPartGap = 10,
  svgWordAdvance = 6.5
/** How far a status line's icon reaches below its text's baseline, so it sits on the line as its words do. */
export const svgIconDrop = 2
/**
 * A status that fits its explanation (`StatusFit` `fit`): a card widens for it on one line up to `widest` units (the
 * widest a label makes a card, `cardWidthRange.max`), then breaks it between words onto at most `lines` lines, each
 * `line` units below the last.
 */
export const statusFitMetrics = {lines: 2, line: 14, widest: cardWidthRange.max} as const
/** The most columns `tableSortControls` offers sorts by, and the longest a sort's label is before it is shortened. */
export const tableSortLimits = {columns: 24, label: 80} as const
/** The balanced wrap search is exhaustive, so it runs only on rows of at most `widths` items wrapped onto at most `lines` lines. */
export const balancedWrapLimits = {widths: 40, lines: 6} as const

// fit.ts

/** The least a content-sized stage that pans and zooms is capped at, CSS px, however short the window. */
export const contentMinimumCap = 360
/** The space kept between a fitted drawing and a cover above it, CSS px. */
export const coverGap = 8

// fit.ts (continued)

/** The padding `fitPadding`, `fitPaddingDown` and a fit keep round content by default, CSS px. */
export const defaultFitPadding = 16
/** A stage cover is written as four numbers: x, y, width and height. */
export const coverRectValues = 4
/** How many times `coveredPadding` raises the padding at both ends before it keeps it: it settles in a few. */
export const coveredPaddingSteps = 4

// graph-canvas/badges.ts

/** The widest a badge makes a graph's cards: this many times the card range's most. */
export const badgeWidthGrowth = 1.5
/** A card's width, sized to its text or widened for a badge, is rounded up to a multiple of this. */
export const cardWidthStep = 4

// graph-canvas/edges.ts

/** A card's drawn scale at its presence: `least` at none, growing by `growth` to full size at full (`cardBox`). */
export const presenceScale = {least: 0.9, growth: 0.1} as const
/** The points that move together at a route's target end as its card scales: the arrowhead's lead-in segment and the handle before it. */
export const leadInPoints = 5
/**
 * A pill around one line of card text at the type scale's default size (12), aligned optically rather than by its box:
 * the space above a capital E's top, below its baseline, left of its stem and right of a last capital H's right stem is
 * about the same (to within a card unit: the pill is a whole number of them wide), with every edge on a whole card unit. The text's baseline is `baseline` under the
 * pill's top: Projector Sans's cap height is about 8.75 card units, which leaves about 4.25 above it and 4 below. Its
 * `padding` beyond the text's advance on each side is 3, which the glyphs' own side bearings (about 1 card unit) make
 * about 4 to their stems. Measured from rendered pixels with the renderer testing package's `opticalInsets`. See
 * `textPill`.
 */
export const pillMetrics = {height: 17, baseline: 13, padding: 3} as const
/**
 * Badge geometry: a pill's height, its text's inset, the gap between pills and the pitch of their rows; a highlight's
 * icon and the space after it; the gap between quiet tags; and the space after a caption.
 */
export const badgeMetrics = {height: 16, inset: 6, gap: 4, row: 20, accent: 4, icon: 10, iconGap: 4, tagGap: 10, captionGap: 6}

// graph-canvas/compact-card.ts

/**
 * A compact card (see `compactCard`), in card units: one line `height` tall, its icon and its expander `inset` from
 * its sides, and `gap` between its text and its expander.
 */
export const compactCardMetrics = {height: 28, inset: 10, gap: 6} as const

// graph-canvas/fan-in.ts

/** The least room between two ports on a hub's in face, so each arrowhead stands apart from the next. */
export const hubPortSpacing = 12
/** The most a hub grows, as a multiple of its width: past that its ports close up again. */
export const hubGrowth = 4

// graph-canvas/focus.ts

/** Room around a focused item (its strokes, rings and arrowheads), in content units. */
export const focusMargin = 24

// graph-canvas/view-change.ts

/** The shortest a view change takes, ms: a card's short hop (see `viewChangeDuration`). */
export const viewChangeShortestMs = 400
/** The longest a view change takes, ms: the whole graph rearranging (see `viewChangeDuration`). */
export const viewChangeLongestMs = 1000
/** A view change's duration before its travel, ms (see `viewChangeDuration`). */
export const viewChangeBaseMs = 300
/** How much longer a view change takes per square root of its farthest card's travel in CSS px, ms. */
export const viewChangeMsPerRootPx = 10
/** The least mix a view change's frame draws: its first frame is already under way, never exactly at its start. */
export const firstFrameMix = 1e-6
/** Where in a view change (0 to 1) a card only the old view draws has faded out, where it was. */
export const viewChangeLeft = 0.45
/** Where in a view change (0 to 1) a card only the new view draws starts to fade in, where it goes. */
export const viewChangeArrives = 0.45
/**
 * The part of a view change (0 to 1) over which a card opening out of a fold fades in as it moves out of the fold's
 * card. A card folding back into one fades out over the mirror of it (1 minus each end), so closing a fold draws the
 * frames opening it does, backwards.
 */
export const viewChangeOpening = {start: 0.1, end: 0.7} as const
/** Where in a view change (0 to 1) a relationship between two cards both views draw, that only one view has, has faded. */
export const viewChangeRewired = 0.6
/** How long the view rests after a scroll or resize before the cards in it are read again, ms. */
export const cardsInViewSettleMs = 120

// scope-glide.ts

/** The least a block of a page moves in a view change, CSS px: less is rounding, drawn in place. */
export const glideLeastMovePx = 0.5
/** How many frames a block's glide is written as, evenly spaced in time, for a player that interpolates between them. */
export const glideKeyframes = 24

// react/view-morph.ts

/** The fewest frames a renderer's own view change is drawn in: a slow frame advances it by at most this share of it. */
export const viewMorphLeastFrames = 8

// graph-transition/collisions.ts

/** How far two boxes may overlap, in layout units, before they collide: touching faces don't. */
export const collisionTolerance = 0.5

// graph-transition/held-union.ts

/**
 * Frames read across each move into or out of the held union (plus one), to tell whether a card kept in it has a
 * relationship drawn through a card.
 */
export const heldUnionSamples = 12
/** How many times the held union drops the cards whose routes cross a card or run along another, and tries again. */
export const heldUnionAttempts = 6
/** The most cards the held union keeps between their ends: a few cards moving away and back, not a whole new layout. */
export const heldUnionMost = 12
/** How far inside a card's edges a route must reach to pass through it, layout units: touching its border doesn't. */
export const heldCardInset = 2
/** The least opacity at which a card or relationship counts as drawn, for the held union's check. */
export const heldVisible = 0.5
/** How near two routes' courses come, layout units, to run along one another (their strokes overlap). */
export const heldLineApart = 3
/** How far, layout units, a kept card's route may run along a route drawn differently: past it, one hides the other. */
export const heldLineRun = 12
/** How far apart, layout units, a route's points are read for the held union's checks: within `heldLineApart`. */
export const heldTraceSpacing = 2
/**
 * The furthest a card may move, layout units, between two frames the held union's check reads: under the interior of
 * the shortest card (a compact one's, less `heldCardInset` each side), so none passes a route between two unseen.
 */
export const heldSweepStep = 20
/** The steepest a move's easing gets (`smootherstep`'s 1.875), as a multiple of its mean speed, rounded up. */
export const heldEaseSlope = 2
/** The most frames read across one move: a move whose cards travel further (over 1,200 units) isn't held at all. */
export const heldSweepMost = 120
/**
 * The most frames read across one move to follow the routes moving near a held relationship, `heldLineApart` apart
 * (`heldEaseSlope` allowing): a move whose routes there sweep further (over 360 units) holds no relationship.
 */
export const heldLineSweepMost = 240
/**
 * Two mixes inside a morph, either side of its middle, at which `linesTravel` reads a route: interpolation is linear in
 * the mix, so their difference over the mixes between them is each control point's whole move.
 */
export const heldTravelMixes = [0.25, 0.75] as const

// graph-transition (several)

/** A scrubbed transition is checked at every fortieth of its move: a route that clips a card for that long is seen doing it. */
export const scrubSamples = 40
/** How far apart a morphed route is sampled to check it against cards. */
export const morphSampleSpacing = 4
/** A morph may turn this many degrees more than either end does, and slant a run this much longer, before it counts as wiggling. */
export const wiggleSlack = {degrees: 5, slant: 12} as const
/** While cards close a gap, a morphed route's bend keeps at least this much of the span straight. */
export const bendRoom = 4
/** A redrawn route fades out over the first `share` of the move and back in from `inFrom`, absent in between. */
export const redrawFade = {inFrom: 0.65, share: 0.35} as const
/** A straight stretch slanted by more than this many degrees off both the axis and across it is a diagonal (`longestDiagonal`). */
export const diagonalDegrees = 3

// morph-clearance.ts

/** The fewest frames a morph is checked at, evenly through its move: each must keep the route clear of every card. */
export const morphSamples = 32
/**
 * How far, CSS px, any point of a morphing route may move relative to a card between two checked frames, and how far
 * apart along the route each frame is sampled: every card but the route's own is checked grown by this, so nothing the
 * route passes through between two samples can reach a card.
 */
export const morphStep = 4
/** How far inside its own two cards' edges, CSS px, a morphing route may not pass: its ports sit on the edges themselves. */
export const morphClearance = 1

// graph-transition/turn-morph.ts

/** How far, layout units, a route rebuilt from its corners may stray from the route itself before it's not the same drawing. */
export const cornerFidelity = 1
/** The side, layout units, of the square cells a route's course is indexed in to measure how near another runs: four samples. */
export const cornerCell = 16

// graph-transition/crossing.ts

/** The side of the square cells cards are found in by where they go, in layout units: about a card's width. */
export const crossingCell = 256

// graph-transition/frame-edges.ts

/**
 * The widest a fade's window reaches either side of its moment, as a share of progress: an item fades in or out over
 * at most this, however long its step's window (`stages.ts`, `graph-transition/frame-edges.ts`).
 */
export const fadeRadius = 0.055
/** How far, in layout units, a redrawn route may be dragged with its cards before it has faded out. */
export const redrawReach = 4

// graph-transition/geometry.ts

/**
 * Below this an entity is invisible, so it is omitted from the frame. The
 * threshold also keeps presence free of floating-point boundary artefacts,
 * which would otherwise make a transition and its mirror disagree by one frame.
 */
export const VISIBLE = 1e-6
/** Halvings `moveProgress` takes to find where a move reaches a mix: to a millionth of the move's window. */
export const moveProgressSteps = 20

// layout (several): what counts as the same position, and how a corner is drawn

/**
 * Two route or corner positions, lengths or offsets within this many layout units are the same one: a leg this short is
 * no leg, and a point this far off a line is on it.
 */
export const positionTolerance = 0.01
/** A quarter circle's cubic handles are this share of its radius (4/3 · tan(π/8)): how routes and self-loops round a corner. */
export const quarterCircleHandle = 0.5523
/** The index of a list's second-to-last item, for `Array.prototype.at`. */
export const penultimate = -2
/** A polyline needs this many points (two legs) to have a corner to round. */
export const cornerPoints = 3

// layout/back-edge-ports.ts

/** `slots` scans offsets over up to this many times a face's half breadth; it leaves the face, and stops, well before. */
export const slotScanSpan = 4

// layout/back-edge-runs.ts

/** Space between a back edge's runs or lanes and another route beside it. */
export const laneSpacing = 8
/** Space a back edge's run keeps from a card it passes. */
export const runClearance = 10
/** A boundary's heading band (see `boundaryPadding`), which back edges keep clear of. */
export const headingBand = 52
/** A run with more than this many of another route's course samples beside it runs along that course, not across it. */
export const onCourseSamples = 3
/** The most places `runPast` steps through looking for a run clear of cards and courses. */
export const runPastAttempts = 64

// layout/blocks.ts

/** The fewest siblings wrapped into a block: fewer stand in their layer's row, as wide as a few cards. */
export const blockMinimum = 6
/** Space between the cards in a block, and between them and its edge. */
export const blockGap = 16
/** A block's padding round its cards: room for its caption above them. */
export const blockPadding = {top: 40, side: 16, bottom: 16}
/** How much wider than deep (across the layers, then along them) a block's grid aims to be. */
export const blockAspect = 3
/** A block's ID writes its hash in base 36: digits and lowercase letters. */
export const blockIdRadix = 36

// layout/elk-run.ts

/** An empty boundary's height: its heading band and its footer. */
export const emptyBoundaryHeight = 52 + 24

// layout/layout-graph.ts

/** Above this many cards, a graph with boundaries grows its layer gap only once (see `layOutFitting`). */
export const compoundGrowthLimit = 80
/** Crowding, in pixels, a layout lets be rather than grow its layer gap for. */
export const redoneAbove = 0.5
/** How many recent layouts are kept by input, so a new step order or direction reuses them instead of laying out again. */
export const recentLayouts = 24

// layout/model.ts

/** The width of a card laid out without one of its own; `GraphCanvas` sizes cards to their text (`graphCardWidth`). */
export const cardWidth = 200
/** The band at the bottom of every card in a comparison reserved for its change status, so status never resizes a card. */
export const cardFooterHeight = 18
/** A card's text height (`cardHeight`): one line for a file, a kind line and a label otherwise. */
export const cardTextHeight = {file: 36, other: 56} as const

// layout/placement.ts

/** Most a layout grows its layer gap to fit parallel runs that share one. */
export const layerGapGrowth = 60
/** How many times a layout grows its layer gap: a grown gap can move routes so that they need a little more. */
export const layerGapAttempts = 3
/**
 * Above this many cards, a growth of the layer gap that leaves crowding as it was stops the growing (see
 * `layOutFitting`). A small graph's next growth may still relieve it, and costs little to try.
 */
export const unrelievedGrowthLimit = 80
/** Space a route keeps from a card it passes (ELK `spacing.edgeNode`). */
export const edgeNodeSpacing = 20
/**
 * Space ELK keeps between cards in a layer (ELK `spacing.nodeNode`), and between a card with no relationships and what
 * it is placed beside (see `placeUnlinked`). ELK's placement at this spacing decides each card's layer, order and
 * column; a graph on a grid then spreads its columns to `columnGap` (see `snapToGrid`), which leaves those decisions
 * as they are.
 */
export const nodeSpacing = 24
/** The root's padding on every side. */
export const rootPadding = 32
/**
 * Graphs with more relationships than this are placed in one ELK run, with Brandes–Köpf's balanced placement and no
 * ordering pass (see `layOut`), so the largest graphs open as fast as they did before the tidier placement.
 */
export const alignedEdgeLimit = 300
/** Room `columnGap` leaves to spare between two columns' route clearances, so columns read apart. */
export const columnGapSpare = 8
/**
 * Space ELK keeps between parallel stretches of its courses (ELK `spacing.edgeEdge`). Only routes around cards follow
 * ELK's course (see `elkCourse`), one S per jog, so this keeps their jogs a full turn's room apart.
 */
export const edgeEdgeSpacing = 14

// layout/routing (several)

/** The narrowest open stretch between rows of cards a route may make its turn in. */
export const openGapLeast = 12
/** A route's tail, before it turns, is at most this fraction (a quarter) of its span: the divisor. */
export const tailSpanParts = 4
/** Sample spacing, in layout units, of routes checked for crossings: routes keep a track (10) apart, so 6-unit samples find every crossing. */
export const crossingSampleSpacing = 6
/**
 * How near a crossing may come to a route end two routes share before it counts: routes from the same source leave
 * one port together, so a crossing near their start is theirs; other routes only share their ends.
 */
export const sharedEndRadius = {sameSource: 6, other: 3} as const
/** Neighbouring bundles are swapped for at most this many rounds, and only in a bundle of at most `most` runs. */
export const bundleSwaps = {rounds: 4, most: 16} as const
/**
 * Parallel runs overlapping by more than this many layout units lie on one another (`spansOverlap`): drawn differently,
 * one hides the other; drawn alike, they crowd one track.
 */
export const hidingOverlap = 2
/** An S that jogs less than this many layout units across the axis has no run across its gap to separate or align. */
export const runJogLeast = 2
/** Two crossing runs within this many layout units of each other run on one line. */
export const sameRunReach = 1.5
/** The most corridor positions tried for a route, nearest its ends first. */
export const corridorCandidates = 8
/** A corridor's first jog keeps this much more than a turn's radius from the route's start. */
export const firstJogRoom = 8
/** Without a crossing or a hidden line at stake, only the few least crowded jog and turn pairs are tried. */
export const crowdedPairsTried = 6
/** The tracks either side a corridor is also tried at when a route drawn differently already takes its lane, in turn. */
export const sharedLaneShifts: readonly number[] = [1, -1, 2, -2]
/** The tracks either side a corridor's jog and turn are tried at, nearest first. */
export const jogShifts: readonly number[] = [0, -1, 1, -2, 2]
/** A run placed within this many layout units of the position asked for is at it. */
export const runPositionTolerance = 0.05
/** The most places a trunk is tried at, each failing, before it stays where it is. */
export const trunkMoveFailures = 6

// layout/routing/clearance.ts

/** Room kept between a direct S and any card it passes. */
export const routeClearance = 8
/** The side of the square cells cards are indexed in, in layout units: about a card's width. */
export const routingCellSize = 256
/**
 * Cells are keyed by one number: the column and row each shifted by the offset, so negative ones stay positive, and the
 * column times the stride, which leaves room for every row.
 */
export const cellKeyOffset = 0x100000
export const cellKeyStride = 0x200000
/** Sample spacing, in layout units, of a route checked for clearance from cards, and how many samples each bounded run holds. */
export const clearanceSampleSpacing = 4
export const clearanceRunSamples = 16

// layout/routing/converge.ts

/** Staggers tried per route converging on one card; ordinary cards settle well within it. */
export const staggerBudget = 3
/** The most staggers one card gets, however many routes converge on it. */
export const staggerLimit = 48

// layout/routing/unhide.ts

/** The most places a route's run is tried at to move it off another's. */
export const unhideAttempts = 12

// layout/self-loops.ts

/** How far a card's first self-loop's ends lie either side of its middle. */
export const loopHalf = 8
/**
 * How far apart a card's self-loops are: each further one's ends lie this much further either side of the middle and it
 * reaches this much further out, so its stubs, arrowhead and arc stay clear of the loops inside it.
 */
export const loopSpacing = 6
/** Space a self-loop keeps from a neighbouring card. */
export const loopClearance = 10
/** How far a self-loop's ends stay from its card's corners. */
export const loopInset = 4
/** A card's first self-loop reaches this much past its arrowhead before it turns back: room for its lead-in. */
export const loopLeadIn = 3

// layout/wraps.ts

/**
 * The most columns a row of a wrapped layer takes. Six is where a layer of alike cards already wraps into a block
 * (`blockMinimum`), and keeps a row of the kit's widest graph cards (`cardWidthRange`), a column gap apart, about 1,600
 * units wide. It is a count, not a width, so a card keeps its cell when the other revision's cards are a different width.
 */
export const wrapAcross = 6

// layout/unlinked.ts and layout/unlinked-columns.ts

/** Each later layer costs this fraction (a third) of what one more row of cards across the layout would add: the divisor. */
export const layerCostParts = 3
/** How many passes `alignColumns` makes moving unlinked cards into the columns of the rest. */
export const columnPasses = 3

// mass-fold/model.ts

/**
 * The fewest sibling items removed (or added) together that fold into one card: twice a sibling block's
 * `blockMinimum`, two full lines of its tray, past which more cards add height without saying more than their count.
 * It is also where a stack of removed database tables alone outgrows a frame: on one schema, 48 removed tables drew a
 * frame 81,546 px tall, about 1,700 px a table, so a dozen pass the 20,000 px most hosts render.
 */
export const massFoldMinimum = 12

// change-groups/model.ts

/**
 * The fewest identical changes that group into one card (`identicalChangeGroups`): below it, the cards are as quick to
 * read one by one as one card is to open, and a group of two or three would hide which items changed behind a click.
 * The default comparator's `groups::MINIMUM` (`packages/comparators/default/src/groups.rs`), which makes a comparison's
 * own groups, is the same number; keep them equal.
 */
export const identicalGroupMinimum = 4

// palette.ts

/** How many colors the generated palette has to choose from. */
export const paletteSlots = 16
/** How far (OKLab ΔE) a palette slot keeps from the language colors in use. */
export const paletteClearance = 0.06
/** How near (OKLab ΔE) two language colors are to read as one: TSX drawn as TypeScript, not Python's blue beside it. */
export const paletteAlike = 0.02
/** How far (OKLab ΔE) a calm slot must stand from the colors in use before the change-hued slots are considered. */
export const paletteDistinctClearance = 0.09

// diff-card/metrics.ts and diff-card/lines.ts

/**
 * The most lines a diff card's changed field value takes, its old and new sides together, by the wrap-before-truncating
 * rule: a change wraps whole onto up to this many, the card growing to hold them, then onto the part that differs whole
 * (what both sides share at their start and end left out), and only past that is the part that differs cut. Twice a
 * value's `valueLineLimit` (6), so a long expression with a condition added at its end (a Terraform `count` gate) shows
 * the condition.
 */
export const changedValueLines = 12

// wrap.ts

/**
 * The fewest hexadecimal digits a segment is that `isOpaqueHash` reads as a hash (a digest, a commit, a checksum): an
 * MD5 is 32, a Git commit 40 and a SHA-256 digest 64. Shorter runs (a short commit, a color) are ordinary words.
 */
export const hashMinLength = 32
/**
 * How many of a hash's digits show when it doesn't fit whole even on a line of its own, before its ellipsis: its start
 * identifies it, and a stable length reads the same at every width (`wrapText`, and `BreakableText`'s `pk-hash`).
 */
export const hashShownLength = 12

// version-roll.ts

/**
 * A changed version's roll on a card (`versionRollFrame`): each part that changed rolls like an odometer, its old
 * digits rising out as they fade and its new ones rising in from below, while the room it takes opens or closes.
 */
export const versionRoll = {
  /** How far a digit travels as it rolls out above, or in from below, its baseline, in card units. */
  rise: 10,
  /** The share of the card's step one part's roll takes: two thirds of the first cut's 0.8, a roll 1.5 times as fast. */
  span: 0.8 / 1.5,
  /** How much later each changed part starts rolling than the one before it, as a share of the card's step. */
  stagger: 0.08,
  /** A glyph's position and opacity are rounded to multiples of one over this, so a frame's markup is the same however it was reached. */
  rounding: 10_000,
} as const

// routes/courses.ts

/** How far, in layout units, two routes may run so before one hides the other: a crossing or a meeting is shorter. */
export const hidingLength = 12

// routes/crossings.ts

/** Segments per run when a route is tested against another: each run's bounds rule it out at once. */
export const crossingChunk = 16
/** Runs per group, with the group's bounds: long routes are mostly far from each other. */
export const crossingGroup = 8
/** How far route bounds are widened: samples along one line (a track two routes share) differ by rounding, and must still meet. */
export const crossingBoundsMargin = 1e-6

// routes/ports.ts

// Where routes meet one side of a card.

/** Most space between the ports of neighbouring routes on one side of a card. */
export const portSpacing = 16
/** The port spacings `freePorts` tries in turn: `portSpacing`, then closer ones when a face can't fit its bundles. */
export const portSpacings: readonly number[] = [portSpacing, 12, 8, 6]
/** Least distance from a port to the corners of its side. */
export const portInset = 16

// routes/crossings.ts

/** Each segment's bounds take this many slots in a sampled route's `bounds`, in this order. */
export const boundsStride = 4
export const boundsSlot = {left: 0, right: 1, top: 2, bottom: 3} as const

// routes/s-bend.ts

/**
 * The largest radius of a route's turns, in drawing units (CSS px at a zoom of 1): wide enough to read as one
 * drafted S, tight enough that layers stay close (see `layerGap`).
 */
export const routeRadius = 20
/** Shortest straight stub leaving a source before a route turns. */
export const routeTail = 8
/**
 * Shortest stretch a route draws, in drawing units: a shorter stub, run or span (the slivers floating-point joins
 * leave) has no direction to read, so it is absorbed into its neighbour.
 */
export const shortestStretch = 0.5

// routes/tracks.ts

/** Space between the crossing runs of S routes that share a gap and would otherwise lie on one another. */
export const trackSpacing = 10

// routes/s-bend.ts (arcs) and routes/turns.ts

/**
 * A circular arc turning by an angle is drawn as a cubic whose handles are (4/3) · tan(angle / 4) of its radius: the
 * standard approximation.
 */
export const arcHandleFactor = 4 / 3
export const arcAngleParts = 4
/** The most room an S's middle keeps from either end of its band, so both turns fit however far a track moves it. */
export const sBendMargin = 4
/** Degrees in a half turn, to read a turn in radians as degrees. */
export const halfTurnDegrees = 180
/** Runs of turns smaller than this many degrees in all are the imperceptible bends of a nearly straight stretch (`inflections`). */
export const inflectionThreshold = 3

// splines.ts

/** Fractions of a route's length closer than this are the same breakpoint. */
export const cutTolerance = 1e-6

// stages.ts

// zoom.ts

/** A wheel's `deltaY` is divided by this before it becomes a zoom factor (`Math.exp(-deltaY / wheelZoomScale)`). */
export const wheelZoomScale = 400
/**
 * Zoom as a multiple of the fitted scale: 1 fits everything (the minimum, and
 * the opening view unless that draws text below `openingFloorPx`), each Zoom in or out multiplies or divides by `step`, and
 * the most is `max` times the fit or `readable` (CSS px per content unit),
 * whichever is larger, so a fit too small to read can always be zoomed to a
 * legible size.
 */
export const zoomLimits = {max: 4, step: 1.5, readable: 2}
/** Rounding slack in a measured text size, CSS px: the opening check's tolerance. */
export const floorTolerancePx = 0.05
/**
 * The dot grid behind zoomable content (the kit's `pk-dot-grid` class on the scroll container): a dot every `units`
 * content units, so it is drawn `units * scale` CSS px apart and moves with the content as it pans and zooms; it fades
 * out between `fade.from` and `fade.to` CSS px apart, before it is dense enough to be noise.
 */
export const dotGridSpacing = {units: 16, fade: {from: 10, to: 5}}
/** A zoom is rounded to a millionth, so stepping in and back out lands exactly where it began. */
export const zoomPrecision = 1e6

/**
 * How near a shared point two routes converging on one card may pass without crossing there (`routesCross`'s
 * `radius`), px: two routes from one source part from one port, so they may run close for longer than routes from two.
 */
export const convergeSharedSourceRadius = 6

/** How near a shared point two routes from different sources may pass without crossing there, px (see above). */
export const convergeRadius = 3

/** How far a route's first point may lie from its segment's start and still leave from that port, px (`keepsPort`). */
export const portTolerance = 0.5

// tolerance.ts

/**
 * Half a layout unit (half a CSS pixel at scale 1): two positions, widths or offsets closer than this are the same
 * one, apart from layout's rounding.
 */
export const pixelTolerance = 0.5
/** Float rounding in layout arithmetic: a sum within this of a bound counts as on it. */
export const layoutEpsilon = 1e-6
/**
 * Float rounding in quantities near one: a segment's parameter, a turn's cross product of unit vectors, a palette score.
 * A difference within this is rounding, not a real one.
 */
export const roundingEpsilon = 1e-9

// layout/back-edge-ports.ts

/** How finely back-edge port offsets are tried, in layout units. */
export const portSlotStep = 0.5

// layout/routing/trunk-moves.ts

/** How far apart, in layout units, the places a trunk is tried at step out from where it is. */
export const trunkMoveStep = 0.5

// splines.ts

/** The parameter halfway along a cubic segment, where `splitSpline` cuts it in two. */
export const curveMiddle = 0.5

// graph-transition/crossing.ts

/** The sharpest turn, in degrees, a morph may make at a joint between its curves and still read as one smooth line. */
export const smoothKinkDegrees = 0.5

// stages.ts

/** Window for rows a comparison does not place in any step. */
export const unscheduledWindow: Window = {time: 0.5, radius: 0.16}

// palette.ts

/**
 * Preferred palette slots for common non-language categories, so JSON, YAML
 * or Markdown is usually the same color from one repository to the next.
 * Others prefer a slot from a hash of their key.
 */
export const preferredSlots: Record<string, number> = {
  JSON: 2,
  'JSON with Comments': 2,
  JSON5: 2,
  YAML: 3,
  Markdown: 7,
  MDX: 7,
  TOML: 9,
  XML: 6,
  SVG: 14,
  Text: 16,
  'Ignore List': 12,
  '.png': 12,
  '.jpg': 12,
  '.jpeg': 12,
  '.gif': 12,
  '.webp': 12,
  '.ico': 12,
  '.lock': 15,
  '.wasm': 5,
  none: 13,
}
/** FNV-1a's 32-bit offset basis and prime, for a stable slot per key. */
export const fnvOffset = 0x811c9dc5
export const fnvPrime = 0x01000193
/** sRGB's transfer curve, from an encoded channel to linear light: the linear segment's end and slope, then the curve's offset, scale and gamma. */
export const srgbTransfer = {threshold: 0.04045, slope: 12.92, offset: 0.055, scale: 1.055, gamma: 2.4}
/** Where each channel's two hex digits start in `#rrggbb`, and a channel's largest value. */
export const hexChannels = [1, 3, 5] as const
export const channelMax = 255
/** Hexadecimal, as a color's channels are written. */
export const hexRadix = 16
/** OKLab's matrices (Björn Ottosson's): linear sRGB to cone responses, then the cube-rooted responses to L, a and b. */
export const oklabCone = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
] as const
export const oklabFromCone = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
] as const
/** The calm chart slots a category prefers before the brighter rest. */
export const calmSlots = [1, 2, 3, 4, 5, 6, 7, 8]
/** Categories a palette's legend lists with their swatches before the rest are one item. */
export const legendLimit = 14

// splines.ts

/** A cubic's degree: its Bernstein coefficients are 1, 3, 3 and 1, and a straight one's handles a third of the way along. */
export const cubicDegree = 3
/** Points each segment adds to a chain of cubics (two handles and its end), and a lone cubic's points (with its start). */
export const segmentPoints = 3
export const cubicPoints = segmentPoints + 1
/** Path data's coordinates are written to hundredths. */
export const pathPrecision = 100
/** How far apart `sampleSpline` samples a chain by default. */
export const sampleSpacing = 3
/** Straight steps a segment's length is measured in. */
export const lengthSteps = 8
/** Points of a chain of three segments or more, whose first and last (a tail stub and an arrowhead's lead-in) move wholly with their cards. */
export const endsPoints = 3 * segmentPoints + 1
/** Points of a chain of two segments or more, which may already end in a straight run along an arrowhead's axis. */
export const runPoints = 2 * segmentPoints + 1
/** How far off an arrowhead's axis a run's points may lie and still be on it. */
export const onAxisTolerance = 0.25

// change-arrow.ts

/**
 * The change arrow's glyph (`ChangeArrow`, `changeArrowPaths`), in CSS px: its width is the theme's `space-3` (12), the
 * room it takes between a replacement's two values; its stroke is `border-width` (1), the weight of a pill's edge, so its
 * hard lines land on whole pixels as the pills' do.
 */
export const changeArrowWidth = 12
/** The change arrow's stroke, `border-width`: one pixel, as a pill's edge is. */
export const changeArrowStroke = 1
/**
 * How far each of the arrowhead's arms reaches back from its tip, across and up or down: `space-1` (4) less half the
 * stroke, so the head is a whole `space-2` (8) tall, ink included, and its arms meet the shaft at a right angle.
 */
export const changeArrowHeadReach = 3.5

/**
 * Most entities a graph opened on one item (`RendererFocus.id`) lays out: the item and those nearest it (`graphCap`).
 * About what an image's frame holds at a readable size, a few layers of a few cards each, with room for the view to
 * centre on the item; a picture of more would draw the item's neighbours too small to read or cut most of them off.
 */
export const focusedEntityLimit = 40

/**
 * How far, in CSS px, a card may run past the edge of a view opened on one item and still count as shown: the width of
 * a stroke or a ring, not a card cut short.
 */
export const shownCardSlackPx = 4

/** How far down (and across) its scroll container a list opened on a focused row puts it: a fifth, so the rows before it give it context. */
export const openingRevealDepth = 0.2
