// The kit's React components' sizes, offsets, timings and limits, each named and documented once, grouped by the module
// that uses them (see `../constants.ts` for the rest).

// react/absent.tsx

/** At most this many missing inputs are named in an absent state. */
export const absentNamed = 3

// react/breakable.tsx

/** Segments at least this long are set whole, cut with an ellipsis where a line is narrower (see `BreakableText`). */
export const longSegment = 12

// react/components.tsx

/** How much of an SVG status line's width lies before its `x`, by its anchor: none at the start, half in the middle, all at the end. */
export const textAnchorShare: Record<'start' | 'middle' | 'end', number> = {start: 0, middle: 0.5, end: 1}

// react/diff-components.tsx

/**
 * How many characters of a word set whole a change shows before where its two values first differ, where they differ
 * inside a word longer than `valueChangeLimit` (`wholeChange`): enough to read the word's end as a continuation, few
 * enough that the difference shows on the narrowest line.
 */
export const changeLead = 4
/**
 * Most characters an SVG changed value shows by default on its one line (`SvgValueChange` `limit`); longer ones end in
 * an ellipsis. `ValueChange` shows its values whole by default, wrapped; pass this as its `limit` to cut a dense row.
 */
export const valueChangeLimit = 48

// react/drag-pan.ts

/** How far, CSS px, a pointer moves before a press on the stage becomes a drag that pans it rather than a click. */
export const dragPanThreshold = 4
/** How far, CSS px, an arrow key pans a stage that pans by dragging. */
export const keyPanStep = 40
/** How long after a drag the click it ends in is swallowed, ms, if the browser hasn't sent it yet. */
export const dragClickSwallowMs = 300

// react/fit.ts

/** How long a paint acknowledgement waits for the frame to take the height asked for, ms: a host may never resize it. */
export const arrivalTimeout = 1000
/** The least height `useFitScale` gives a stage by default, CSS px. */
export const fitMinHeight = 200

// react/components.tsx, react/icons.tsx and react/covered-padding.ts

/** How many measured text widths, and resolved icon mask layers, are kept before the cache starts over. */
export const measuredWidthsLimit = 2000
export const resolvedLayersLimit = 200
/** A highlighted relationship's arrowhead is stroked this wide, past the head's own stroke. */
export const highlightedHeadStroke = 5
/** A drawing scaled more than this many times its fit counts as zoomed in, and scrolls under a host's covers. */
export const scrolledBeyondFit = 1.001

// react/graph-canvas/anchored-scroll.ts

/** How many passes a drawing's scroll anchor makes, each moving it as far as layout let the last, before it stays put. */
export const anchorPasses = 12

// react/graph-canvas/block-tray.tsx

/** The caption's baseline below the tray's top edge: centred in the band above the cards. */
export const captionBaseline = 24

// react/graph-canvas/card-change.tsx

/**
 * The corner radius a graph card's shape is drawn with, in card units, where the theme's radius (`rx` in CSS,
 * `--projections-radius`) doesn't reach: a shape's CSS `rx` wins over it.
 */
export const cardCornerRadius = 6
/** A card's status line's baseline sits this far above its bottom: centred in its footer band. */
export const statusBaselineLift = 5.5

// react/graph-canvas/card-icon.tsx

/** How far a 12px line's cap height is centred above its baseline (Projector Sans's capitals are 0.729 em): an icon's middle sits there. */
export const capMiddle = 4.4
/** The card icons are drawn on a grid this many units square, scaled to an icon's size. */
export const iconGrid = 24
/** A changing card's old icon is drawn until the crossfade is this far through: past it, only the new one shows. */
export const iconCrossfadeEnd = 0.999

// react/graph-canvas/card-lines.tsx

/** How far a renamed card's old name rises out, and its new one rises in from below, as they crossfade. */
export const relabelRise = 8
/** Fewest characters a kind line keeps beside its detail (see `kindText`), and of a note shown: with less room, the note is left to the tooltip. */
export const minimumKind = 6
export const minimumNote = 4

// react/graph-canvas/edge-origins.tsx

/** The radius of an edge's origin dot, in the drawing's units. */
export const edgeOriginRadius = 2.6

// react/graph-canvas/entity-card.tsx

/** The expander a card that opens or closes a group draws in its top-right corner: its size and inset. */
export const expanderMetrics = {size: 14, inset: 10}

// react/graph-canvas/entity-card.tsx, react/graph-canvas/facts.tsx and react/graph-canvas/group-node.tsx

/**
 * A file card's icon path is drawn for a card `cardWidth` wide, centred, so it is moved by half that, less half the
 * card's width, to its left; it sits `fileIconLift` above the first line's baseline.
 */
export const fileIconOrigin = 100
export const fileIconLift = 4
/** A badge's text baseline sits this far below the badge's middle. */
export const badgeTextDrop = 4
/**
 * A boundary card's corner radius, the inset of its heading and status from its left, its heading's baseline below its
 * top and its status line's above its bottom.
 */
export const groupCard = {cornerRadius: 8, inset: 16, headingBaseline: 28, statusLift: 8} as const

// react/graph-canvas/group-node.tsx

/**
 * How far a boundary's heading's halo reaches past its letters and icon, in the drawing's units: the ground the
 * boundary draws there, painted round them over the relationships that cross it, so a line reads as passing behind
 * the words.
 */
export const groupLabelHalo = 3

// react/graph-canvas/framing.ts

/** The bounds a graph canvas frames before it has laid anything out, in layout units. */
export const unframedBounds = {width: 760, height: 420} as const
/** When a scroll places the view, a changed card in it counts this many times an unchanged one. */
export const changedCardWeight = 100
/** A view that can't fit the area it places is given this fraction (a quarter) of its width as slack: the divisor. */
export const placementSlackParts = 4
/** Space between the frame and a fitted graph, CSS px, unless the host sets a `stage-inset` across. */
export const graphPadding = 16
/** Room for strokes, rings and arrowheads past the cards, content units. */
export const strokeRoom = 12

// react/grid-folds.tsx, react/layout-components.tsx and react/shell/reports.ts

/** A folding row's height grows with its presence, to this many `em` when wholly there. */
export const foldedRowHeightEm = 1.5
/** A content aspect ratio is reported rounded to a thousandth, so sub-pixel layout changes don't resend it. */
export const aspectPrecision = 1000

// react/graph-canvas/props.ts

/**
 * The playback pace graph canvases read best at, for `capabilities.pace`:
 * cards travel and fade over most of each step, which needs time to follow.
 */
export const graphCanvasPace = {stepMs: 1800}
/** Most entities a graph lays out; beyond this the canvas asks for a narrower view. */
export const graphEntityLimit = 500

// react/shell/kit-renderer.tsx

/**
 * The height a state drawn in place of the renderer (an absent revision's, or a comparison's without changes) asks a
 * host that sizes its frame to the content for, CSS px.
 */
export const stateHeight = 320

// react/zoom.ts

/** The fraction of a view's extent at its middle: where a view with nothing to scroll keeps its centre. */
export const viewCentre = 0.5

// react/graph-canvas/graph-link.tsx

/** The least opacity at which a card is an obstacle that routes keep clear of: drawn more than half in. */
export const obstacleOpacity = 0.5

/** The fewest relationship kinds joining two cards one way that leave which arrow is which ambiguous (`kindsAmbiguous`). */
export const ambiguousKinds = 2

/** How far along its route, as a share of its length, a label a move keeps sits when the route offers no place. */
export const routeMiddle = 0.5

/**
 * Edge labels (`placeEdgeLabels`): a pill on a relationship's longest straight run, in card units. The pill's text is
 * sans at the theme's extra-small size, so its advance is the kit's prose advance at that size.
 */
export const edgeLabelMetrics = {
  /** Advance of a character of the pill's text, where it can't be measured (outside a browser). */
  advance: 6.6,
  /** The pill's height: one line of text and its padding, at `fontSize`; it grows with the theme's text size. */
  height: 18,
  /** The text size, px, the pill's height and baseline are set for: the theme's extra-small size by default. */
  fontSize: 12,
  /** Space between the pill's sides and its text. */
  inset: 6,
  /** Space a pill keeps from every card and from every other pill. */
  gap: 4,
  /** Space a pill keeps from the ends of the run it sits on, so it never sits on a card's face or an arrowhead. */
  endClearance: 10,
  /** How far a pill slides along its run between the places tried, from the run's middle outward. */
  slide: 8,
  /** How far a cubic's handles may stray from its chord, as a share of the stroke, for it to count as straight. */
  straightTolerance: 0.75,
  /** The cosine above which two consecutive straight segments run the same way, and so form one run. */
  sameDirection: 0.999,
  /** Spacing of the points a route is sampled at, to tell a pill that would sit on another relationship's line. */
  sampleSpacing: 4,
  /** The baseline of the pill's text below its centre. */
  baseline: 4,
  /** How many points a cubic adds to a route's chain (`Spline`): two handles and its end. */
  cubicStride: 3,
  /**
   * How steeply a route must run at a point, as the cosine of its way against the vertical, for a pill to hang from it
   * there, its first letter on the line (`hangPoints`).
   */
  hangSteepness: 0.9,
  /**
   * How far past its box a pill placed off its run (`placeEdgeLabels`' second pass) keeps from every other line, in
   * layout units: a border's width, so a pill drawn off its usual place never reads as touching another arrow.
   */
  borderClearance: 1,
} as const

/**
 * How many lines a `DataTable` heading wraps onto before it ends in an ellipsis, its whole text its tooltip
 * (`DataTableProps.headingLines`, `DataTableColumn.headingLines`): enough for a heading of a few words in a narrow
 * column, so a long one never makes the header taller than the rows it heads.
 */
export const tableHeadingLines = 3

// react/data-table-equal.ts

/** Columns that share one width (`width: 'equal'`) this many CSS pixels apart or less are already equal. */
export const equalWidthSlack = 0.5

// react/layout-fit.ts

/** How far a box's width may move without what is laid out in it being measured again: less than any line's room changes by. */
export const layoutFitWidthSlack = 0.01
/**
 * A tray's change counts, in user units (decision 0044): each count's change icon (`svgIcon`, a bare glyph in an odd
 * 11-unit image at its start) inks from `inkStart` to `inkEnd` across; its count is `markGap` from that ink, and the
 * icon's ink `pairGap` from the words or the count before it.
 */
export const trayCountSpacing = {inkStart: 2, inkEnd: 9, markGap: 2, pairGap: 8} as const

// react/messages.ts

/** The `ch` a wide character (Han, kana, Hangul, fullwidth forms) takes in a status cell's reserved room: two, as in a terminal. */
export const wideCharacterAdvance = 2

/**
 * Where in a card's step one value of its text gives way to another (`valueSwap`): Before's fades out until here and
 * After's fades in from here, so the two are never drawn over each other.
 */
export const valueSwapAt = 0.5
