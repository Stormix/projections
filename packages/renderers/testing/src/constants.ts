// The testing package's sizes, thresholds and tolerances, named once and grouped by the module that uses them.

/**
 * The frames `stage-overflow` measures, CSS px: a desktop window (Playwright's Desktop Chrome) and the renderer gallery's
 * stage beside its list of examples and its notes at a 1440px window.
 */
export const stageOverflowWidths: readonly number[] = [1280, 748]
/** How many characters of a value a report shows before the separator it is about (`…References|,`). */
export const separatorContext = 12
/** CSS px a box's content may run past its width, from rounding, before the box counts as cutting it short. */
export const overflowSlack = 0.5

/** Milliseconds in a second, for saying a wait in seconds. */
export const MS_PER_SECOND = 1000

// measure/text-cuts.ts

/**
 * The wrap-before-truncating rule's line limit for a title, as the kit's `titleLines` states it: text cut short on
 * fewer lines than this, where it could break onto more, is reported by `wrap-before-cut`.
 */
export const titleLines = 3
/**
 * The fewest lines a changed value's old and new sides, together, take before a cut of either is allowed: a diff card
 * wraps a change whole onto up to twice this (the kit's `changedValueLines`), and a change cut on fewer had room to
 * grow. Twice `titleLines`, a title's limit for each side.
 */
export const changeCutLines = 2 * titleLines
/** Most cut texts `textCuts` reports in one view: enough to show the pattern, few enough to read. */
export const cutTextReported = 20

// measure/covered.ts

/** Most covered texts `coveredText` reports: enough to show the pattern, few enough to read. */
export const coveredReported = 10
/** How much of a covered text a report quotes, in characters. */
export const coveredQuoted = 40

// measure/card-insets.ts and checks/frame/card-insets.ts

/**
 * CSS px a card's top and bottom insets may differ by before `card-insets` reports them unequal: its first and last
 * lines of text are of different styles, whose line boxes sit up to a pixel or so off the box edges that place them.
 */
export const cardInsetSlack = 2
/** Steps per CSS px `cardInsets` rounds its insets to: tenths of a pixel. */
export const cardInsetSteps = 10
/**
 * CSS px a block's content height may be off a whole number of its lines and still count as lines of one height, and a
 * block's edge may be off the place its first or last line could be and still be taken as that line's (`cardInsets`):
 * the layout rounds text boxes and block edges to its own units.
 */
export const uniformLineSlack = 0.5
/**
 * The furthest a block's edge may be from where a first or last line's box would end, grown about its text, and still be
 * taken as that line's edge (`cardInsets`), as a fraction of the line height: far enough for text set off its line's
 * middle by its face's metrics, not so far that a block held taller than its line (a `min-height`) has its blank foot
 * taken as its line's.
 */
export const lineEdgeReach = 0.5

// measure/frames/merged.ts

/** The smallest box, CSS px either way, whose edge can lie against its frame's: smaller is an icon or a mark. */
export const mergedEdgeLeast = 8
/** Closer than this, CSS px, a box's edge lies against its frame's inside, and they read as one line. */
export const mergedEdgeReach = 1

// measure/frames/padding.ts

/**
 * Closer than this, CSS px, a line of text touches the side of the box that frames it (a group, a card): nothing pads
 * it. The kit sets content in by a space step or more, so a pixel of rounding never reaches it.
 */
export const framePaddingFloor = 2
/** How many characters of a text touching its frame a report quotes. */
export const framePaddingQuote = 40
/** Steps per CSS px a report rounds that text's inset to: tenths of a pixel. */
export const framePaddingSteps = 10

// checks (several): the progresses a check presents a comparison at, and how it quotes numbers

/** Halfway through a transition, where change emphasis and status are on screen. */
export const midProgress = 0.5
/** A transition's start, quarters and end: where the status check presents an animated comparison. */
export const quarterProgresses: readonly number[] = [0, 0.25, midProgress, 0.75, 1]
/** A progress a report quotes is rounded to a thousandth, and a length to a hundredth of a CSS px. */
export const progressQuoteScale = 1000
export const pxQuoteScale = 100
/** Most step ends a step or status check seeks to, spread evenly through them; the highlight check also takes the last. */
export const sampledSteps = 12

// checks/accents.ts

/** Most step ends the accent check presents an animated comparison at, spread evenly through them. */
export const accentViews = 8

// checks/comparison/scales.ts

/** Decimals a report gives a scale factor to. */
export const factorDecimals = 3

// checks/comparison/status.ts

/** Most settles the status check waits for the frame to reach the height the renderer asked for. */
export const sizeAttempts = 60
/** After this many settles without a height request, the frame the renderer has counts as the one it keeps. */
export const noHeightAttempts = 4

// checks/comparison/steps.ts

/** Step positions are rounded to a millionth, so the positions either side of a step end don't drift from it. */
export const stepPrecision = 1e6
/**
 * How far either side of a step end `step-holds` seeks: at most `largest`, and at most the closest two ends' spacing
 * divided by `spacingParts`, so it stays inside the hold.
 */
export const holdOffset = {largest: 0.003, spacingParts: 12} as const
/** How long `step-holds` waits at a step end before sampling it again, to see it holds still. */
export const holdStillMs = 250

// checks/comparison/support.ts

/** How much of a text, and of a paint description, a difference quotes, in characters. */
export const quotedText = 60
export const quotedPaint = 300

// checks/craft.ts

/**
 * When a unit's chips are too dense: more than `boxes` chips, or at least `someBoxes` with fewer than `textPerBox`
 * characters of text for each.
 */
export const chipDensity = {boxes: 6, someBoxes: 4, textPerBox: 15} as const

// checks/frame/content.ts and checks/frame/summary.ts

/** The legend and summary messages travel beside the paint acknowledgement; a check gives them this long to arrive. */
export const besideAcknowledgementMs = 50
/** CSS px the content's top may sit below its allowance, from rounding, before it counts as starting too low. */
export const contentTopSlack = 0.5

// checks/frame/opening.ts

/** The frame a zoomable renderer must open fitted in: about a VS Code tab at full width, and a phone. */
export const openingFrame = {height: 650, phoneHeight: 700}
/** Rounding slack in a measured text size, CSS px. */
export const floorTolerance = 0.05
/**
 * How far above the floor a canvas opened at it may draw its smallest visible text: the floor also counts text that
 * fades in later (a status tab, say), which can be a little smaller than what is drawn as it opens.
 */
export const floorReach = 1.25
/** Most entities the opening measure lists as outside the view or cut at its start; a report of this many says "at least". */
export const openingListed = 5

// checks/style.ts

/** Theme tokens a smaller text may never go below; `font-size-xs` and labels are 12px, and existing kit text uses 11px. */
export const textFloor = 11
/** How far apart two colors may be (RGB distance, 0–255 channels) and still be the same theme token's. */
export const colorTolerance = 4
/** A styling check lists up to this many times `limit` findings: one line for each kind of element. */
export const styleFindingsFactor = 3
/** The largest value of a color channel (0–255), and the radix of its hex digits. */
export const channelMax = 255
export const hexRadix = 16
/** The radix of a decimal integer a CSS property holds, such as a z-index. */
export const decimalRadix = 10
/** Alpha below which a color paints nothing, and above which it is opaque. */
export const invisibleAlpha = 0.01
export const opaqueAlpha = 0.99
/** How much more opaque than its token a faded token color may measure. */
export const fadeSlack = 0.02
/** Two tokens closer than this (RGB distance) are too alike to tell a mix of them from either. */
export const mixSpanLeast = 8
/** A mix within this weight of either token counts as that token, not a mix. */
export const mixWeightEdge = 0.02
/** How far, in CSS px (or weight units), a measured value may be from a token and still be it. */
export const styleSlack = {fontSize: 0.25, fontWeight: 0.5, space: 0.5, radius: 0.5, border: 0.25} as const

// checks/support.ts

/** Most problems a check reports one by one; the rest are counted (`… and n more.`). */
export const limit = 10

/** Most IDs one problem names; the rest go unnamed. */
export const namedIds = 3

/** Most items one problem names; the rest are elided (`…`). */
export const namedItems = 5
/** How long `until` waits for its predicate by default, and how often it asks. */
export const untilTimeoutMs = 1500
export const untilPollMs = 30

// checks/runner.ts

/** Most entities the affordance check hovers and selects, by default (`CheckOptions.maxEntities`). */
export const defaultMaxEntities = 14
/** The phone viewport's width, CSS px, by default (`CheckOptions.phoneWidth`): a current iPhone's. */
export const defaultPhoneWidth = 390

// measure (several): what paints, and what rounding allows

/** An alpha or opacity at or below this paints nothing a person sees. */
export const paintedAlpha = 0.01
/** A CSS length (an offset, blur, spread or radius) at or below this is none: float noise. */
export const noLength = 0.01
/** CSS px two edges may be apart, from a client rect's rounding, and still count as meeting. */
export const roundingSlack = 0.5
/** The index of each side in a `[top, right, bottom, left]` list, the order CSS gives them in. */
export const sideIndex = {top: 0, right: 1, bottom: 2, left: 3} as const
/** What a CSS percentage is divided by to read as a fraction. */
export const percentScale = 100
/** A fill, border or stroke at or below this alpha is too faint to read as a surface or a line. */
export const faintAlpha = 0.05
/**
 * The scale some reports round a gap or position by, as `Math.round(value * scale) / scale`: 10 rounds it to a tenth of
 * a CSS px, enough to tell one gap from another.
 */
export const roughPxQuoteScale = 10
/** How much of an element's text a report quotes, in characters. */
export const quotedWords = 40
/** How much of a control's accessible name a report quotes, in characters. */
export const quotedName = 60
/** How much of a line of text a craft report quotes, in characters. */
export const quotedLine = 80
/** An opacity a report quotes is rounded to a hundredth. */
export const opacityQuoteScale = 100
/** Two font sizes within this, CSS px, are the same size. */
export const sameSize = 0.01
/** Most findings a text probe (`textBreaks`, `subjectIcons`, `labelLines`) lists: enough to show the pattern. */
export const listedFindings = 20

// measure/accents/edges.ts

/** A border accent is drawn on at least this many sides in one family: a table row may leave one to the cell beside it. */
export const accentBorderSides = 3

// measure/frames/sides.ts

/** A box needs at least this many rows flush in it before its sides are read as drawn by its rows. */
export const leastRows = 3
/** A cell draws its row's side when it is at least the row's height less this, CSS px: borders and rounding. */
export const rowCellSlack = 2.5

// measure/growing.ts, measure/interaction.ts, measure/overflow.ts and measure/select-controls.ts

/** Most moved elements `growingShifts` reports, by default. */
export const growingReported = 12
/** `clickBackground` tries the points of a grid this many cells across and down the viewport. */
export const backgroundGrid = 16
/**
 * Most elements cutting off their content `overflow` names, and most clipped contents `clippedContent` reports (and
 * cut texts `cutText` finds for it).
 */
export const overflowOffenders = 5
export const clippedReported = 10
/** Most items `hoverPaint` hovers and reports, and most pointer targets in each, by default. */
export const hoverPaintLimits = {items: 40, targets: 8} as const

// measure/craft.ts and measure/craft/*

/** A selectable chip counts as half a box toward its unit's density: it is a control as much as a value. */
export const selectableBoxWeight = 0.5
/** How many of a unit's chips a craft report gives as examples. */
export const craftExamples = 3
/** A pill is at most this many times its font size tall (a line and its padding), and narrower than this share of its unit. */
export const pillLines = 2.6
export const pillWidthShare = 0.9
/** The least font weight that reads as bold. */
export const boldWeight = 600
/** Runs of text are on one line when their middles fall in the same bucket this many CSS px tall. */
export const lineBucketPx = 2
/** A line with this many treatments (code, bold, color), or color and one more, is overdone. */
export const mixedEmphases = 3
/** A text color whose channels spread at least this far apart (0–255) is a hue, not a neutral. */
export const huedTextChroma = 24

// measure/dashes.ts

/** A CSS `dashed` border or outline draws dashes this many times its width long. */
export const cssDashLength = 3

// measure/entities.ts

/** Most texts in a proportional font `entities` names. */
export const proportionalReported = 10

// measure/text-breaks.ts

/** How many characters either side of a line break a report quotes (`…before|after…`). */
export const breakContext = 12

// measure/accents/hues.ts

/** Least chroma (0–255, scaled by alpha) a color needs to read as a hue rather than a neutral. */
export const leastChroma = 10
/** How far, in degrees of hue, a color may be from an accent family's hue and still be that family's. */
export const hueTolerance = 30
/** A hue is read in degrees: a full turn, in six sectors of 60, green's starting at sector 2 and blue's at 4. */
export const fullTurn = 360
export const hueSectors = 6
export const sectorDegrees = 60
export const blueSector = 4

// measure/craft/boxes.ts

/** Closer than this, in CSS px, two boxes touch. */
export const touchingGap = 1.5
/** Box sides must overlap by more than this, in CSS px, to face each other. */
export const facingOverlap = 4

// measure/entities.ts

/** The renderer kit's stage padding when the host sends no `stage-inset`, CSS px: the space content may start below the top. */
export const stagePadding = 12

// measure/growing.ts

/** How far, CSS px, an element's box may move or resize when growing marks widen and still count as unmoved. */
export const growingTolerance = 0.5

// measure/hidden-lines.ts

/** Colors further apart than this (in any 8-bit channel) tell two lines apart: a change hue and the neutral edge, say. */
export const lineColorsApart = 48
/** A shared stretch longer than this (CSS px) hides one: shorter is where two lines meet or cross. */
export const hiddenLineLongest = 12
/** Line points are grouped by the cell of this size, CSS px, they lie in, to find another line's points near them. */
export const lineCell = 4
/** A line fainter than this (its opacity and its color's alpha together) isn't checked for being hidden. */
export const faintLine = 0.2
/** A color's red, green and blue channels: how many lead its `[r, g, b, a]`. */
export const rgbChannels = 3

// measure/in-view.ts

/** A name this much in view shows whole: a hundredth less allows for edges that fall between pixels. */
export const wholeInView = 0.99
/**
 * The least share of an item's label (its letters) a run of its painted text must draw to be its name (`status-text`):
 * a title cut short in an ellipsis keeps most of it; a word the label happens to share (`title` of `a card title`) doesn't.
 */
export const nameCoverage = 0.5
/** A status this little in view shows none of itself: a hundredth allows for an edge pixel's antialiasing. */
export const noneInView = 0.01

// measure/labels.ts

/** The tallest a chip, bar or button is, in CSS px: anything taller is a panel, whose text isn't centred in it. */
export const centredLabelTallest = 48
/**
 * How far apart the room above and below the capitals may be, in CSS px: half a pixel, the capitals a quarter pixel
 * off centre (half a device pixel at 2×), with room for layout's rounding to 1/64px.
 */
export const labelTolerance = 0.55
/** A surface taller than this many of its label's line heights is stretched by its row, not sized to the label. */
export const stretchedSurface = 1.5

// measure/pane-marks.ts

/** How far, in CSS px, an edge's box may lie inside or outside its item's and still be that item's edge. */
export const edgeSlack = 4
/** The tallest a chip, pill or tag is, in CSS px (its status tab included): anything taller is a card. */
export const tallestChip = 48

// measure/pixels.ts

/** The tallest (or, across, widest) box whose centred contents are held to whole pixels: a bar, chip or button. */
export const wholePixelLargest = 48
/** The widest gap a centred child keeps from the box's edge: farther, it isn't centred in a control but laid out. */
export const widestGap = 16
/** How far from a whole pixel a gap may be and still be on one, and how far apart two gaps may be and still be equal. */
export const wholePixelSlack = 0.02
/** A child narrower or shorter than this, CSS px, isn't held to whole pixels: too small for a half pixel to show. */
export const centredLeast = 4

// measure/region-insets.ts

/**
 * The least room, in CSS px, between a region's edge and the line boxes of text of several lines inside it: above and
 * below, and before its lines, where a block of text reads as set in from the tint (a card's own inset is more).
 */
export const regionInset = {block: 2, inline: 4}
/** How far an outline's offset may sit short of its width and still count as drawn inside its box: float noise. */
export const offsetSlop = 0.01
/** How far a line's box may reach past its region's and still count as inside it: a client rect's rounding. */
export const rectSlop = 0.5
/** How far short of `regionInset` a gap may fall and still pass: half a device pixel's antialiasing at 2x. */
export const insetSlop = 0.25

// measure/rings

/** Most descendants of a unit the ring checks look through for one painting over its ring or drawing another edge. */
export const ringScanLimit = 400
/** Most descendants of a unit the ownership check looks through for an edge drawn inside it. */
export const innerEdgeScanLimit = 300
/** A positioned child this close to a unit's edge, CSS px (at it, or just inside a 1px border), covers the ring there. */
export const ringCoverReach = 1.5
/** A card a bare wrapper holds takes at least this share of the wrapper's width and of its height. */
export const heldCard = {width: 0.85, height: 0.6} as const
/** How many ancestors the ownership check climbs looking for an edged one around the unit. */
export const edgedAncestorDepth = 8
/** An edge this close around or inside a unit's, CSS px, reads as a second edge beside its ring. */
export const concentricGap = 8
/** An edge inside a unit counts as a second one only this far in, CSS px, past `roundingSlack`: closer, it is the unit's. */
export const innerEdgeLeast = 3
/** A closed SVG shape covering at least this share of a unit's box is the unit's outline, which its ring follows. */
export const ringShapeShare = 0.6

// measure/stage-insets.ts

/** A fill more opaque than this, unlike the stage, makes a box a card standing on it. */
export const solidFill = 0.5

// measure/styles.ts and measure/styles/box.ts

/** The weight `normal` text has, for a font weight that doesn't read as a number. */
export const normalWeight = 400
/** Browsers lay text out in units of 1/64 CSS px; a trimmed label's line box and inset are in them. */
export const layoutUnit = 64

// measure/styles/edges.ts

/** The least alpha a fill, border, outline or shadow needs to draw a hard edge: fainter, it's a wash with no edge to see. */
export const hardEdgeAlpha = 0.01
/** How many of a flex or grid container's items must draw hard edges for its gaps to fall between two of them. */
export const hardEdgedItems = 2

// measure/subject-icons.ts

/** How many ancestors up an icon's word may be: past a wrapper that holds only the icon, to the line it leads. */
export const wordReach = 3

// measure/surfaces.ts

/** Lines shorter than this in both directions, in CSS px, are an icon's or a swatch's, not an edge. */
export const surfaceEdgeShortest = 24
/** The tallest a band or label surface is, in CSS px: anything taller is a panel. */
export const surfaceTallest = 48

// measure/surfaces/strokes.ts

/** Points sampled along a shape to tell whether it encloses any area. */
export const enclosureSamples = 16
/** How far, in user units, a sampled point may stray from a straight line through the others. */
export const straightnessTolerance = 0.5

// measure/surfaces/text.ts

/** How far, in CSS px, a band's sides may fall short of its unit's inner sides. */
export const bandReach = 1.5

// measure/host-selected.ts

/**
 * Animation frames a probe call waits once the host's selection has reached the renderer and been drawn: the SDK
 * reveals it in the first, and the second has painted what that changed.
 */
export const settleFrames = 2

// checks/frame/stage-frame.ts and measure/stage-frame.ts

/** The stage padding, CSS px, when the host sends no `stage-inset`: the kit's (`--projections-space-3`). */
export const stagePaddingFallback = 12
/** CSS px of rounding an edge or a scroll length may take before it counts as reaching the frame or scrolling. */
export const frameSlack = 1
/** The frame height, CSS px, `stage-frame` measures in: a pane a host sizes, as `opens-fitted` opens in. */
export const stageFrameHeight = 650

// checks/frame/foot-clear.ts and measure/foot-clear.ts

/**
 * The floating summary bar a host lays over the frame's foot, CSS px, as the Inspector viewer and the gallery do
 * (`StageFoot`): its height and how far it floats above the frame's bottom edge. The host sends the band from its top,
 * less as much again as it floats, to the frame's bottom edge as `stage-inset-bottom` (its height and twice its lift).
 */
export const footBar = {height: 40, lift: 8}
/**
 * The frames `foot-clear` measures in, CSS px: a desktop window's width by a pane's height, and at phone width a
 * phone's height (as `opens-fitted` opens in).
 */
export const footFrame = {width: 1280, height: 650, phoneHeight: 700}
/** Most times `foot-clear` zooms a fitted drawing in for it to scroll down. */
export const footZoomSteps = 8

/**
 * How far, CSS px, a grid's tracks and every gutter between them may run past its content box and still count as
 * fitting it (`columnEnd` in measure/stage-insets.ts): tracks resolve to fractions of a pixel.
 */
export const gridTrackSlack = 0.5

/**
 * The fewest hexadecimal digits a run is that the probe reads as an opaque hash, which breaks nowhere inside: the kit's
 * `hashMinLength` (an MD5 is 32, a Git commit 40 and a SHA-256 digest 64).
 */
export const hashMinLength = 32

/** How many digits of a hash too long for a line the kit shows before its ellipsis: the kit's `hashShownLength`. */
export const hashShownLength = 12

/** Most characters of a renderer's alert a stage's arrival diagnostics quote (`frameState`). */
export const alertLength = 160

// measure/dashes.ts

/** The least alpha a stroke shows with: fainter, it draws nothing a reader sees, in a dash's gaps or anywhere. */
export const strokeShownAlpha = 0.01
/**
 * How much more than the opacity around them a dashed edge and a stroke under it may be drawn with together, before
 * the stroke counts as showing in the dashes' gaps rather than fading out as they fade in (`dashUnderlays`).
 */
export const dashCrossfadeSlack = 0.01
/** How many points along each outline `dashUnderlays` compares two strokes' geometry at. */
export const outlineSamples = 64
/** The share of a stroke's outline that must run within a dashed edge's reach for it to show along that edge's gaps. */
export const outlineShare = 0.9
/** CSS px two outlines' matching points may lie apart and still be one outline drawn twice, its dashes in one place. */
export const outlineCoincidence = 0.01
/** The least alpha a fill hides what is under it with: a dashed shape filled this opaque covers a stroke inside it. */
export const opaqueFillAlpha = 0.99

// checks/comparison/legible.ts

/**
 * The most characters a changed value drawn as a list or an object (text in brackets or braces) may take, as the kit's
 * `changeValueLength` writes one (`valueLiteral`): a longer one is a structure drawn whole, past what reads on a line.
 */
export const changeValueLength = 80
/** How many characters of a changed value a `change-values` failure quotes. */
export const changeValueQuoted = 60

// playwright/transient.ts

/**
 * Network errors a stage page's request can meet that say nothing about the page or its renderer: Windows Server 2025
 * and Windows 11 sometimes refuse a loopback connection with WSAENOBUFS while their randomized ephemeral port choice
 * collides, with ports to spare, which Chromium reports as `net::ERR_NO_BUFFER_SPACE` (crbug.com/572515601).
 */
export const transientNetworkErrors: readonly string[] = ['net::ERR_NO_BUFFER_SPACE']

// measure/motion.ts and checks/frame/scope-switch.ts

/** How many viewports above and below the view a motion recording reads items in: one moving into view starts there. */
export const motionBand = 1
/** The least an item's corner moves across a scope switch, CSS px, for the `scope-switch` check to read how it moved. */
export const motionLeastMovePx = 8

/** A recorded box's width and its height, by their index in it (`[x, y, width, height]`): the sides `scope-switch` reads. */
export const boxSides = [2, 3] as const
/** The part of its path an item is drawn in for a frame to count as part-way along it: strictly between its ends. */
export const motionBetween = {from: 0.05, to: 0.95} as const
/**
 * Most time between two frames for a step from one to the other to show that nothing was drawn between, ms: an item
 * that crosses its path between two frames this close jumped; between frames further apart (a machine painting few
 * frames), it can't be told, and isn't read. Room for the long frame a renderer lays out a new scope in, and less than
 * the kit's quickest view change (400 ms, `settle`d) takes to cross most of its path (about 260 ms).
 */
export const motionJumpMs = 200
/** The least a label moves in one frame, CSS px, for `scope-switch` to read it as hopping along its arrow. */
export const motionLabelHopPx = 24
/**
 * How many times faster than in the frames either side a label moves in one frame to hop, rather than travel with its
 * arrow: speeds, so a frame a slow machine paints late isn't read as a hop.
 */
export const motionHopRatio = 3
/** The least speed, px per ms, a hop is measured against: a label at rest either side moves this slowly at least. */
export const motionHopFloor = 0.05
/** How far, CSS px, a label may move in a frame and still count as not drawn anew: a frame its renderer hadn't drawn yet. */
export const motionStillPx = 0.5
/**
 * How long, ms, a moving label may stay put and still be read as stalled, not stopped: its next step catches up with
 * the frames it missed, a busy machine's late drawing rather than a hop, and is timed from where it last moved.
 */
export const motionStallMs = 100
/**
 * The most an item's opacity (its own times its ancestors') may be drawn at and count as fading, in or out: an item
 * that fades out where it was and back in where it goes, drawn in no frame between, is drawn again rather than moved.
 */
export const motionFadingOpacity = 0.99
/**
 * How long a scope switch's view must draw nothing new, after it lands or last moved, ms, for its move to be over: the
 * view change itself is read as it goes, so this is only room for a renderer to start its move after the new scope
 * lands, or to pause in it. Over the built-in renderers' 502 switches (December 2026, a workstation running four
 * workers), none started later than 161 ms after landing or paused longer once started; this is about three times that.
 */
export const motionQuietMs = 500
/**
 * How long a scope switch may draw the new scope busy, laying it out in the background, before the check calls it a
 * switch that never lands, ms: a large graph takes seconds to lay out on a slow machine.
 */
export const scopeLandingTimeoutMs = 30_000
/** How many frames running a scope switch's recording draws every item in the same place for the view to be at rest. */
export const motionStillFrames = 3
/**
 * The most a scope switch is watched once the new scope lands, for its view to come to rest (`motionQuietMs`), ms: a
 * machine that draws few frames steps a view change on for more of them (`viewMorphLeastFrames`), so it ends later than
 * its duration.
 */
export const motionRestTimeoutMs = 10_000
/**
 * The frame a scope switch is watched in, CSS px: a desktop window's, fixed, as a host that sizes its frames gives it.
 * A frame that followed the renderer's height would grow and shrink with the scope, and refit what it draws.
 */
export const motionFrame = {width: 1280, height: 800} as const

// checks/frame/drawn.ts

/** Most entity kinds the `drawn-reported` check names when a renderer drew nothing it reports for them. */
export const undrawnKindsNamed = 6
/** Longest SDK version a renderer bundle records that the `drawn-reported` check trusts and prints, characters. */
export const sdkVersionLength = 64
