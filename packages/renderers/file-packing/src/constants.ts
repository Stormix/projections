// Named sizes, thresholds, limits and timings of this package (docs/maintainers/linting.md#rules-of-our-own).
import {badgeMetrics} from '@githubnext/projections-renderer-kit'

// circles.tsx

/** Most flags drawn on one circle; its accessible name lists them all. */
export const flagLimit = 4
/** Room a dot keeps from its circle's edge, clear of the change ring drawn just inside it. */
export const ringClearance = 1.5

// controls.ts

/** Most top-level folders offered as their own show/hide control. */
export const folderControlLimit = 24

// document.ts

/**
 * Least palette weight one side of an entity gives its category, so an empty file's category still ranks among those
 * that hold bytes.
 */
export const leastCategoryWeight = 1e-9
/** Palette weight of a flag's category: listed, but coloured after every category a file belongs to. */
export const flagCategoryWeight = 1e-12

// files.ts

/** Half a byte: a size difference smaller than this rounds to no bytes, so it is no size change. */
export const byteRounding = 0.5

// labels.ts

/** Fewest characters an abbreviated folder name keeps, ellipsis included; its tooltip has the whole path. */
export const shortestFolderName = 4
/**
 * Smallest radius of a named file with room for a status line below its name, CSS px: its name is lifted to make that
 * room, and a status that doesn't fit the line takes its glyph there instead.
 */
export const statusLineRadius = 30
/** How far a name's line reaches above and below its middle, in ems of the label font. */
export const labelHalfLine = 0.7
/** How far a name along a circle's arc reaches past the arc's ends, in ems: half a character. */
export const arcEndReach = 0.5
/** How far inside a circle's edge the first straight-across name sits, in ems. */
export const edgeInset = 1.1
/** Where the last straight-across name tried sits: this share of the radius from the centre, halfway in. */
export const halfwayIn = 0.5
/** Float rounding kept off a straight-across name's reach, so a line exactly at it stays inside the circle. */
export const labelEpsilon = 1e-6

// pack/arrange.ts

/** Siblings past this many pack with d3's front-chain packing instead of relaxation, which is quadratic. */
export const relaxLimit = 160
/** Float rounding in circle distances: circles within this of touching touch, and coincident centres are this far apart. */
export const distanceEpsilon = 1e-9
/** A warm start places a new circle this share of the spread out, nearer the settled circles than a cold start does. */
export const warmSpread = 0.5

// pack/packing.ts

/** Smallest radius drawn, CSS px, so empty files stay visible and selectable. */
export const minimumRadius = 1.25
/**
 * Space between circles, as a share of the mean radius of the circles it
 * separates: between top-level items, inside folders holding folders and
 * inside folders holding only files. Relative spacing keeps the packing the
 * same shape at every scale, so one layout fits any area.
 */
export const topGap = 0.14
export const folderGap = 0.16
export const fileGap = 0.08
/** Space kept between the packing and the edge of its area, CSS px. */
export const margin = 8
/** Least total value a packing is scaled by, so an empty tree never divides by zero. */
export const leastTotal = 1e-9

// stage.ts

/** The smallest area packed, CSS px. */
export const minimum = {width: 300, height: 220}
/** Height a content-sized host gets, as a share of the width (square on narrow screens). */
export const preferredAspect = 0.62

// transition.ts

/** A circle fainter than this, or smaller than `invisibleRadius` (CSS px), is not drawn. */
export const invisibleOpacity = 1e-6
export const invisibleRadius = 0.05

// view.tsx

/** Most circles drawn; the smallest beyond it are left out with a notice. */
export const circleLimit = 6000

// ink.ts

/** sRGB channel value at or below which the WCAG relative-luminance curve is linear. */
export const srgbLinearLimit = 0.04045
/** The divisor of that linear segment. */
export const srgbLinearScale = 12.92
/** The offset, scale and exponent of the sRGB transfer curve above the linear segment. */
export const srgbCurve = {offset: 0.055, scale: 1.055, exponent: 2.4}
/** The flare WCAG adds to both luminances of a contrast ratio. */
export const contrastFlare = 0.05
/** Largest value of an 8-bit colour channel. */
export const channelMax = 255
/** Red, green and blue in `#rrggbb`: where each starts, and its WCAG relative-luminance weight once linear. */
export const luminanceChannels = [
  {start: 1, weight: 0.2126},
  {start: 3, weight: 0.7152},
  {start: 5, weight: 0.0722},
] as const
/** Radix of a hexadecimal channel. */
export const hexRadix = 16

/**
 * A changed file's change ring, drawn at its edge outside its language fill, and the neutral gap between them (the
 * ground shows through it), CSS px: so the change hue touches only neutral. The width is the ring's stroke in CSS.
 */
export const offsetRing = {width: 3, gap: 2.5}
/** Most of a small circle's radius the offset ring and its gap take, so its fill stays visible. */
export const offsetRingShare = 0.4
/**
 * The least ground color between a changed file's ring and its fill, CSS px: on a circle too small for the full gap the
 * ring keeps its width and this much ground still parts it from the fill.
 */
export const ringUnderlay = 1

// accent.ts

/**
 * How much of its language's color a file's fill keeps, mixed into the folder surface (OKLab, as CSS
 * `color-mix(in oklab)`): a muted background, so its name can be drawn in the language's full color. Approved at 40%.
 */
export const mutedShare = 0.4
/** Least WCAG contrast a label keeps against its fill: AA for small text. */
export const contrastFloor = 4.5
/** Halvings that find the lightness an accent ink reaches the floor at, and the most chroma that stays in sRGB. */
export const lightnessSteps = 24
export const chromaSteps = 16
/** How far outside 0–1 a linear sRGB channel may round and still count as in gamut. */
export const gamutTolerance = 1e-4
/** sRGB transfer below this linear value is linear (the inverse of `srgbLinearLimit`). */
export const linearSrgbLimit = 0.0031308
/** Linear sRGB to LMS, LMS (cube-rooted) to OKLab, and back (Björn Ottosson's OKLab). */
export const linearToLms = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
] as const
export const lmsToOklab = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
] as const
export const oklabToLms = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
] as const
export const lmsToLinear = [
  [4.0767416621, -3.3077115913, 0.2309699292],
  [-1.2684380046, 2.6097574011, -0.3413193965],
  [-0.0041960863, -0.7034186147, 1.707614701],
] as const
/** Characters of a channel in `#rrggbb`. */
export const hexDigits = 2
/** The cube of OKLab's LMS response, and its root. */
export const lmsPower = 3

// changes.ts

/**
 * Most significant digits a weight is written with to tell its old and new values, and a non-zero difference, apart
 * (`0.0001 → 0.0002`): `toLocaleString`'s own limit.
 */
export const maxSignificantDigits = 21

// labels.ts, circles.tsx

/** The fewest characters a cut name keeps, its ellipsis included; fewer, and it is left out. */
export const leastFitted = 3
/**
 * A status line's characters in ems of the label font (sans), and the space between its pieces (its status and the
 * changes a modified item names), CSS px.
 */
export const statusAdvance = 0.56
export const statusPartGap = 8
/**
 * A status's change icon (the kit's `statusIcons`), in ems of the label size: its size, the gap before its word, and
 * the least an icon alone shrinks to where its fill is too small for the whole icon (`loneIconSize`): the kit's
 * smallest icon, a highlight badge's (`badgeMetrics.icon`, 10 px), at the default label size (12 px). Smaller, and the
 * ring alone says the file changed. Drawn bare: the change's own mark (`+`, `−`, `~` as icons), not encircled.
 */
export const statusIcon = {size: 1, gap: 0.3, least: badgeMetrics.icon / 12, variant: 'bare'} as const
/** How much an icon alone shrinks at a time to clear its flag dots, in layout units. */
export const loneIconStep = 0.25
/** A filled circle is named from this radius, the chord measured this many ems below its centre, less this padding. */
export const nameRadius = 20
export const nameChordDepth = 0.6
export const namePadding = 6
/** A folder is named along its outline from this radius, on an arc of 110 degrees: 1.92 of its radius long. */
export const folderNameRadius = 24
export const folderArc = 1.92
/** Room around a status line, and around a status's icons alone, CSS px. */
export const statusLinePadding = 6
export const glyphPadding = 4
/** The least room between a folder's status and a circle inside the folder, CSS px: a folder's status is never drawn over its contents. */
export const folderStatusClearance = 1
/**
 * Where a changed circle's status may go and from what radius: a filled circle's status line (its chord measured
 * `chordDepth` ems down, drawn `y` ems below the centre), a named one's glyph above the name, an unnamed one's glyph at
 * the centre; a folder's status line, then its glyph, inside its bottom edge.
 */
export const statusPlacement = {
  filledLine: {radius: statusLineRadius, chordDepth: 1.3, y: 0.85},
  namedGlyph: {radius: 26, lift: 1.25},
  unnamedGlyph: {radius: 7},
  folderLine: {radius: 40},
  folderGlyph: {radius: 12, inset: 0.85},
}
/** A filled circle wide enough for its status line lifts its name this many ems above the centre. */
export const nameLift = {radius: statusLineRadius, ems: 0.55}
/** Padding a name's box takes beside its text, CSS px. */
export const nameBoxPadding = 4
/** Half a status's box height, in ems. */
export const statusHalfLine = 0.65

// circles.tsx

/**
 * A circle's flag dots: none below `leastRadius`; each dot `share` of the radius, between `least` and `most`; dots
 * `spacing` dots apart, the row within `reach` of the room and `lift` dots above the bottom.
 */
export const flagDotMetrics = {leastRadius: 6, least: 1.5, most: 5, share: 0.16, spacing: 2.5, reach: 0.85, lift: 1.9}
/** How much of its fill a removed circle's ghost loses at full emphasis. */
export const removedGhostFade = 0.6

// controls.ts

/** The depth limit's range, and the longest slug a folder control's ID takes. */
export const folderDepth = {least: 2, most: 32}
export const folderSlugLength = 50

// files.ts

/** The longest flag kept, and the bytes in a kilobyte. */
export const flagLength = 256
export const bytesPerKilobyte = 1024

// pack/arrange.ts

/** FNV-1a's 32-bit offset basis and prime, and the number of 32-bit values, for a stable bearing per key. */
export const fnvOffset = 0x811c9dc5
export const fnvPrime = 0x01000193
export const bearingRange = 0x100000000
/** The aspect a packing is stretched to, within these bounds. */
export const aspectStretch = {least: 0.25, most: 4}
/** Separation passes after d3's packing, and after relaxation at most. */
export const separationPasses = {packed: 40, relaxed: 1000}
/** Relaxation iterations: a warm start's or a square's, else a stretched cold start's. */
export const relaxIterations = {settled: 60, cold: 180}
/** How hard a warm start pulls circles in, as a share of a cold one's. */
export const warmStrength = 0.4
/** The pull toward the centre each iteration, and how far a stretched aspect skews it (at most, and by what power). */
export const gravity = 0.15
export const gravitySkew = {most: 40, power: 3}

// pack/packing.ts

/** The share of the area a packing's circles are estimated to fill, before it is packed. */
export const packedShare = 0.15
/** The smallest slot is aimed at this much more than the least radius, and repacked below this much of it. */
export const smallestSlot = {aim: 1.2, floor: 0.9}

// stage.ts

/** The least fit a stage scales to, the width below which it is square, and the label size before the theme is read. */
export const leastFit = 0.05
export const squareBelow = 600
export const defaultLabelPx = 12

// tooltip.tsx

/** A tooltip flips below its circle nearer the top than this, sits this far from it, and is this far from either side, CSS px. */
export const tooltipFlip = 64
export const tooltipGap = 6
export const tooltipHalfWidth = 90

// transition.ts

/** A circle fainter than this that isn't arriving takes no room, and settling stops after this many passes. */
export const goneOpacity = 0.01
export const settlePasses = 400

// view.tsx

/** The area drawn before the stage is measured, and a label character's width in ems. */
export const unmeasuredArea = {width: 1000, height: 620, fit: 1}
export const labelAdvance = 0.62

/** The ID prefix of the arc a leaving folder's name is set along, apart from the document's own (`fp-arc-`). */
export const leavingArcPrefix = 'fp-arc-leaving-'
