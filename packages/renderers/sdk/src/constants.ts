// SDK-wide constants: named sizes, thresholds, limits and timings (docs/maintainers/linting.md#rules-of-our-own), grouped
// by the module that uses them.
import {maxRendererNests, maxRendererPaceStepMs, minRendererPaceStepMs} from '@githubnext/projections-schemas'

/** Steps per CSS pixel that coordinates and sizes a renderer reports are rounded to: hundredths of a pixel. */
export const pixelSteps = 100

// client/details.ts

/**
 * Characters kept free for the envelope and a message's other fields when filling one to `rendererLimits.messageBytes`
 * (`fittingDetails`).
 */
export const envelopeRoom = 512

// client.ts

/**
 * The longest a renderer waits for the bundled fonts (Projector Sans and Mono) to load before it connects anyway,
 * drawing in fallback faces, in milliseconds.
 */
export const bundledFontsTimeoutMs = 3000

// icons.ts

/** The longest icon token value a host may send (an SVG data URL), in UTF-16 code units. */
export const iconTokenLength = 4096
/**
 * The stroke every badge glyph is drawn with, in the badge's 24-unit box (its disc a circle of radius 11 at its
 * centre): 1.83px at 16px and 1.6px at 14px, heavy enough that the cut reads at text size and light enough that the
 * counters of the ring arrow and the eye stay open.
 */
export const badgeStrokeWidth = 2.75
/**
 * The stroke of the outline icons (the default UI's Lucide icons, the circle of `info` or `additive` among them), in
 * their 24-unit box. A drawn icon's outline variant draws its glyph and its ring at this stroke, and its bare variant
 * its own glyph (`bareGlyphs` in icons.ts), so either has the weight of the outline icons beside it.
 */
export const outlineIconStrokeWidth = 2.25
/**
 * A bare icon's image in its box (icons.css's bare variant, `iconMaskStyle`): the largest odd number of whole pixels
 * that fits, so a glyph's center, and the center of a straight stroke through it (`bareIconValues`), is a pixel's.
 * Its width; its height follows, the glyph square.
 */
export const bareIconMaskSize = 'calc(round(down, 100% - 1px, 2px) + 1px) auto'
/**
 * The width of a bare glyph's straight strokes, in CSS pixels at any size (`bareIconValues`): one pixel, whole, so that,
 * centered on a pixel, each covers whole rows or columns.
 */
export const bareStraightStrokeWidth = 1
/** Where a bare icon's image sits in its box: centered, rounded down to whole pixels, so it lands on the pixel grid. */
export const bareIconMaskPosition = 'round(down, 50%, 1px) round(down, 50%, 1px)'
/** The radius of a badge's disc, about the centre of its 24-unit box; an outline variant's ring has its outer edge here. */
export const badgeDiscRadius = 11

// change-mark.ts

/** A change mark's box, CSS px: the summary bars draw each change's bare icon this size, the bar text's size. */
export const changeMarkBox = 12
/**
 * How far above the baseline a change mark's center is, CSS px: whole pixels, and half its even box, so the icon's
 * edges snap to pixel rows exactly as the text's baseline does, at about the bar's 12px text's mid-cap.
 */
export const changeMarkRise = 4
/**
 * The margin after a change mark's box, CSS px. Its glyph, in the box's odd 11px image at its start
 * (`bareIconMaskSize`), inks to 3px short of the box's end, so the count after it is 2px from its ink: an icon is
 * clearly nearer its own count than the pair before it (decision 0044).
 */
export const changeMarkGap = -1

// interactions/anchors.ts

/** Most annotated items whose anchors are reported, among those visible. */
export const annotatedAnchorLimit = 200
/** Sustained and burst rate of anchors for annotated items, within the host's message budget. */
export const annotatedAnchorRate = 40
export const annotatedAnchorBurst = 80

// interactions/badges.ts

/** Badge counts above this show as `99+`; the accessible name keeps the exact count. */
export const badgeCountLimit = 99
/** Space between badges that share a corner (an element's own item's and its aliases', see `entityAliasesAttribute`). */
export const badgeGap = 4

// interactions/badge-style.ts

/**
 * A diamond badge's smallest box, in CSS px: square, larger than a round badge's 20px so the turned square inside it
 * (`badgeDiamondInset`) is larger than that disc and draws the eye, a rule violation's mark.
 */
export const badgeDiamondSize = 28
/**
 * How far inside its box a diamond badge's square sits, in CSS px: at the smallest box a 20px square, whose diagonal
 * (28.3px) spans the 28px box once turned 45°. A whole pixel on each side, so the square's own edges are whole.
 */
export const badgeDiamondInset = 4
/** A diamond badge's room on either side of its count, in CSS px: half a digit's height, so a wider count still fits inside its slanted sides. */
export const badgeDiamondPadding = 5
/** The diamond's corner radius, in CSS px: slightly rounded, still a diamond. */
export const badgeDiamondRadius = 3

// interactions/pulse.ts

/** How long the pulse on an item selected in another pane or view lasts, in milliseconds. */
export const pulseMs = 900

// presentation.ts

/**
 * The smallest text, in CSS px, a zoomable canvas (a scroll container marked
 * `data-zoom`) opens with. It opens fitted, everything in view, unless that
 * draws its smallest text below this: then it opens zoomed until that text is
 * this size, at the content's start (its top left, or the top centre of a
 * centred layout), and the person scrolls and pans the rest; a host's focus
 * (`RendererFocus`) opens on what it names instead. Fit to view still
 * shows everything, however small. The kit's `useStageZoom` applies it and the
 * built-in `opens-fitted` check verifies it. Added on 2026-11-10, the day
 * always fitting was adopted, after fitting drew the largest graphs' text at
 * 2-6 px.
 */
export const openingFloorPx = 8

// presentation/code-text.ts

/** The fewest plain words `readsAsProse` reads as a sentence, with a word such as "the" among them. */
export const proseMinimumWords = 4
/** As many plain words as `readsAsProse` reads as prose without a sentence's capital, full stop or function word. */
export const proseCertainWords = 6
/**
 * The last parts of a domain-style name `codeIn` reads as words, not as a dotted identifier: a site or product named for
 * its domain (`fonio.ai`, `cal.com`) is a name people say. Only suffixes code rarely ends a dotted name with: no file
 * extensions (`js`, `sh`, `md`, `cc`, `so`) or common members (`id`, `app`, `run`).
 */
export const domainNameSuffixes: readonly string[] = ['ai', 'co', 'com', 'dev', 'gg', 'io', 'me', 'net', 'org', 'xyz']

// presentation/messages/functions.ts

/**
 * The language of every noun a message words (`:kit:noun`), whose plural rules choose its form: English, the language
 * nouns are declared in until catalogs give them others (decision 0099).
 */
export const nounLocale = 'en'

/** How many items a list has before English puts a serial comma before its last (`:kit:list serial=false` drops it). */
export const serialListLength = 3
/** The items a list's last joining word stands between: its last two. */
export const pairLength = 2

// presentation/progress.ts

/**
 * How a step uses its motion (`stepProgress`, after any reading lead), as
 * fractions of the step's own progress: leaving items fade out first, shared
 * motion (layouts, values, rewiring) happens in the middle, and arriving items
 * fade in last, so nothing that is about to leave or has just arrived is ever
 * caught mid-motion.
 */
export const stepPhases = {fadeOut: [0, 0.3], move: [0.3, 0.7], fadeIn: [0.7, 1]} as const

// protocol/frame.ts

/** Bounds the host enforces on renderer-to-host messages. */
export const rendererLimits = {
  /** Bounds of a declared `pace.stepMs`. */
  paceStepMs: {min: minRendererPaceStepMs, max: maxRendererPaceStepMs},
  /** Largest renderer-to-host message, measured as UTF-16 code units of its JSON. */
  messageBytes: 64 * 1024,
  /** Sustained renderer-to-host messages per second; a burst of this size is allowed. */
  messagesPerSecond: 240,
  /** Longest selection ID, file path or error message. */
  textLength: 4096,
  /** Most step boundaries a renderer may declare. */
  steps: 1000,
  /** Bounds of a reported content `aspect` ratio (width / height). */
  aspect: {min: 0.01, max: 100},
  /** Requested frame height bounds, in CSS pixels. */
  minHeight: 120,
  maxHeight: 20000,
  /** Largest reported content `width`, in CSS pixels. */
  maxWidth: 20000,
  /** Most declared controls, and most choices per control. */
  controls: 32,
  choices: 50,
  /** Most matching IDs a host sends in one `filter`; beyond this it sends `null` and only the query. */
  filterIds: 20000,
  /** Most theme tokens a host may send. */
  themeTokens: 256,
  /** Longest theme token value, except icon tokens (`iconTokenLength`). */
  tokenLength: 512,
  /** Most annotated items in one `annotations` message. */
  annotations: 10000,
  /** Longest annotation label. */
  annotationLabel: 64,
  /** Largest annotation count. */
  annotationCount: 1_000_000,
  /** Most legend items, and the longest legend label or title. */
  legendItems: 24,
  legendLabel: 64,
  /** Most figures in one `summary`, and the longest summary noun or kind. */
  summaryItems: 32,
  summaryNoun: 64,
  summaryKind: 256,
  /** Most item IDs one summary fact filters to. */
  summaryFactIds: 1000,
  /** Longest summary fact description. */
  summaryDescription: 256,
  /**
   * Most sections in one `details` message, most items in a section, and the longest section title or field label. A
   * passage, line or value is at most `textLength` characters.
   */
  detailsSections: 16,
  detailsItems: 200,
  detailsLabel: 80,
  /** Largest absolute anchor or scroll coordinate, in CSS pixels. */
  maxCoordinate: 1_000_000,
  /** Time the host waits for `ready` after the frame loads, in milliseconds. */
  readyTimeoutMs: 10_000,
  /** Time a renderer waits for the host's `document` after a `document-request`, in milliseconds. */
  documentTimeoutMs: 10_000,
} as const

// protocol/frame-messages.ts

/**
 * A frame's words from catalogs (`RendererEnvironment.messages`), as a host may send them: the most locales of one
 * owner (a frame's chain is usually two or three with English, and room is kept for a long tag's whole chain,
 * `de-Latn-DE-1996`, `de-Latn-DE`, `de-Latn`, `de`, `en`, with some to spare), the most entries one catalog has, the longest key (a JSON
 * Pointer into a definition, or a message ID) and text, one noun form's length (as a summary noun's), the longest name
 * of a case, variant, gender or trait, and the most cases, variants or traits one noun has.
 */
export const frameMessageLimits = {
  locales: 8,
  entries: 1024,
  key: 512,
  text: 2000,
  nounWord: rendererLimits.summaryNoun,
  grammarName: 32,
  grammarNames: 16,
}

// schedule.ts

/**
 * Nominal spacing between consecutive step centres (a step's *slot*), and the
 * headroom kept before the first and after the last so entering and leaving
 * entities have room to fade while the host's change highlighting is at full
 * strength. A short sequence keeps the nominal cadence near the midpoint
 * rather than stretching to fill the interval; a long one compresses to fit.
 */
export const STEP_GAP = 0.2
export const EDGE_HEADROOM = 0.16
/**
 * The hold policy: the share of every step's slot in which nothing moves. Host
 * playback is continuous, so a still interval between consecutive windows is
 * what makes shapes visibly settle at each step while progress keeps moving.
 * The headroom before the first and after the last step is at least as long.
 * This is the one place step holds are decided; renderers never add their own.
 */
export const stepHoldShare = 1 / 3
/** Share of a reading part over which emphasis rises; it holds for the rest. */
export const READ_RISE = 0.2
/** Share of a step's motion over which its changes' emphasis rises when travel enters no reading part. */
export const EMPHASIS_RISE = 0.3

// text-diff/align.ts

/** Default upper bound on edit distance × items compared, the work aligning two sequences may do (`budget`). */
export const alignBudget = 40_000_000
/** Default upper bound on the edit distance aligning two sequences searches (`maxDistance`). */
export const alignMaxDistance = 2_000

// text-diff/passage.ts

/** Unchanged sentences a passage diff draws on each side of a change, for context (`passageDiff`). */
export const passageContextSentences = 1
/**
 * The share of the longer side's words a passage diff's change must keep to read word by word (`keptShare`): below
 * it, little of the old wording survives, and the old sentences, then the new ones, read better than an interleave.
 */
export const passageRewriteShare = 0.5
/**
 * Abbreviations whose period never ends a sentence in `sentenceTokens`' default splitting, lowercase and without their
 * last period: each is usually followed by more of its sentence (an example, a name, a figure). Dotted ones ("e.g.",
 * "i.e.", "U.S.") need no entry: `sentenceTokens` reads any dotted acronym or initialism by its shape.
 */
export const sentenceAbbreviations: readonly string[] = ['approx', 'cf', 'dr', 'etc', 'fig', 'mr', 'mrs', 'ms', 'mx', 'prof', 'viz', 'vs']

// text-diff/word-diff.ts

/** The most tokens a passage may have to be word-diffed. */
export const maxTokens = 2000

// presentation/progress.ts

/**
 * Where a crossfade between two revisions turns: below it a step shows its before side, from it its after side
 * (`showsAfter`). Every renderer's crossfades turn here, so one revision never shows a mix of sides.
 */
export const crossover = 0.5

// schedule.ts

/** The middle of a comparison's progress, around which its steps are centred. */
export const timelineMiddle = 0.5

// timing.ts

/** The progress at a window's centre: a window's motion is half done at its time. */
export const windowMiddle = 0.5

// interactions/geometry.ts

/** How far apart, in CSS px, two anchors' edges may be and still be the same anchor: half a pixel. */
export const anchorTolerance = 0.5

// client.ts

/** Sizes a renderer reports are rounded to hundredths of a pixel, and an aspect ratio to thousandths. */
export const reportPrecision = 100
export const aspectPrecision = 1000
/** How long `afterPaint` waits for a frame before it acknowledges anyway, in milliseconds: a hidden frame paints none. */
export const paintFallbackMs = 200

// embed.ts, icons.ts

/** Random bytes in an embed's message token. */
export const tokenBytes = 24
/** Hexadecimal, as a byte or character code is written in a token or a data URL. */
export const hexRadix = 16

// icons.ts

/** The badges' box, in its own units: 24 square, its disc's centre at (12, 12). */
export const badgeBox = 24
/** A computed view box's numbers are rounded to this fraction of a unit, so the SVG stays short and the same everywhere. */
export const viewBoxPrecision = 10_000
/** The one arrow, pointing right: a shaft 9 long and a head whose legs reach 3.5 back and out. */
export const arrowRight: readonly (readonly (readonly [number, number])[])[] = [
  [
    [7.5, 12],
    [16.5, 12],
  ],
  [
    [13, 8.5],
    [16.5, 12],
    [13, 15.5],
  ],
]
/** Quarter turns clockwise that point the right-pointing arrow up. */
export const upwardTurns = 3

// interactions/anchors.ts, interactions/connect.ts

/** Milliseconds in a second, for a rate per second. */
export const msPerSecond = 1000
/** How long a measurement waits for an animation frame before it measures anyway, in milliseconds. */
export const measureFallbackMs = 150

// interactions/badges.ts

/** How much of a badge hangs outside its item's corner, as a share of its size. */
export const badgeOverhang = 0.3
/** Base 36, and the characters of a random overlay scope ID taken after `0.`. */
export const scopeIdRadix = 36
export const scopeIdLength = 8

// interactions/names.ts, interactions/scroll.ts

/** Text nodes read for an element's name, and the longest name, past which it is cut with an ellipsis. */
export const nameParts = 40
export const nameLength = 80
/** The longest path key a scroll position is remembered by. */
export const scrollKeyLength = 256

// presentation/progress.ts

/** The share of a comparison's progress over which emphasis eases up at its start and down at its end. */
export const emphasisEase = 0.1
/** Smoothstep's cubic, 3t² − 2t³: its leading coefficient. */
export const smoothstepCoefficient = 3

// protocol

/**
 * The protocol's own lengths and counts: a control's description, a choice's or a control message's value, a range's
 * unit, the kinds a definition presents and their fields, the `accepts` entries, a manifest's title, `handles` and declared `nouns`,
 * and a label.
 */
export const protocolLimits = {
  description: 300,
  choiceValue: 64,
  unit: 16,
  controlValue: 64,
  kinds: 64,
  /** Most data fields one kind presents (`presentation.kinds.<kind>.fields`), the longest field name, and phrase. */
  kindFields: 16,
  kindField: 64,
  fieldPhrase: 64,
  accepts: 32,
  title: 200,
  handles: 100,
  nouns: 256,
  /** Most built-in renderers one manifest declares it nests (`nests`), as `renderer/v0.json` allows. */
  nests: maxRendererNests,
  label: 80,
}

// schedule.ts

/** A schedule's length is rounded to millionths, and its step times to billionths, so float noise never moves them. */
export const lengthPrecision = 1e6
export const timePrecision = 1e9

// tokens.ts

/** The chart colors the theme has: `chart-1` to `chart-16`. */
export const chartColors = 16

// vite.ts

/** How long a written file must stay unchanged, and how often the watcher polls, before a rebuild, in milliseconds. */
export const watchSettleMs = 10
/** HTTP's Forbidden status. */
export const httpForbidden = 403
/** Build warnings shown at once. */
export const shownWarnings = 20
