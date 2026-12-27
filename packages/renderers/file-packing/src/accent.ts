import {
  channelMax,
  chromaSteps,
  contrastFloor,
  gamutTolerance,
  hexDigits,
  hexRadix,
  lightnessSteps,
  linearSrgbLimit,
  linearToLms,
  lmsPower,
  lmsToLinear,
  lmsToOklab,
  mutedShare,
  oklabToLms,
  srgbCurve,
  srgbLinearLimit,
  srgbLinearScale,
} from './constants.js'
import {contrast, hex, luminance, resolvePaint} from './ink.js'

type Vector = readonly [number, number, number]
type Matrix = readonly [Vector, Vector, Vector]

const apply = (matrix: Matrix, [x, y, z]: Vector): Vector => {
  const row = ([a, b, c]: Vector) => a * x + b * y + c * z
  return [row(matrix[0]), row(matrix[1]), row(matrix[2])]
}
const each = ([x, y, z]: Vector, f: (value: number) => number): Vector => [f(x), f(y), f(z)]

function linearOf(color: string): Vector {
  const channel = (start: number) => {
    const value = Number.parseInt(color.slice(start, start + hexDigits), hexRadix) / channelMax
    return value <= srgbLinearLimit ? value / srgbLinearScale : ((value + srgbCurve.offset) / srgbCurve.scale) ** srgbCurve.exponent
  }
  return [channel(1), channel(1 + hexDigits), channel(1 + hexDigits * 2)]
}

function hexOf(linear: Vector): string {
  const channel = (value: number) => {
    const clamped = Math.min(1, Math.max(0, value))
    const encoded =
      clamped <= linearSrgbLimit ? clamped * srgbLinearScale : srgbCurve.scale * clamped ** (1 / srgbCurve.exponent) - srgbCurve.offset
    return Math.round(encoded * channelMax)
      .toString(hexRadix)
      .padStart(hexDigits, '0')
  }
  return `#${linear.map(channel).join('')}`
}

const oklabOf = (color: string): Vector => apply(lmsToOklab, each(apply(linearToLms, linearOf(color)), Math.cbrt))
const linearOfOklab = (lab: Vector): Vector =>
  apply(
    lmsToLinear,
    each(apply(oklabToLms, lab), value => value ** lmsPower),
  )
const inGamut = (linear: Vector) => linear.every(value => value >= -gamutTolerance && value <= 1 + gamutTolerance)

/** `share` of `a` mixed into `b` in OKLab, as CSS `color-mix(in oklab, a share, b)` mixes them. */
export function mixOklab(a: string, b: string, share: number): string {
  const [x, y] = [oklabOf(a), oklabOf(b)]
  const lerp = (index: 0 | 1 | 2) => x[index] * share + y[index] * (1 - share)
  return hexOf(linearOfOklab([lerp(0), lerp(1), lerp(2)]))
}

/** A color at OKLab lightness `lightness` with its hue, keeping as much of its chroma as sRGB can show there. */
function atLightness([, a, b]: Vector, lightness: number): string {
  const scaled = (k: number): Vector => [lightness, a * k, b * k]
  if (inGamut(linearOfOklab(scaled(1)))) return hexOf(linearOfOklab(scaled(1)))
  let [low, high] = [0, 1]
  for (let step = 0; step < chromaSteps; step++) {
    const mid = (low + high) / 2
    if (inGamut(linearOfOklab(scaled(mid)))) low = mid
    else high = mid
  }
  return hexOf(linearOfOklab(scaled(low)))
}

/** A label's ink in its language's accent color, and the WCAG contrast it keeps against its fill. */
export interface AccentInk {
  color: string
  ratio: number
  /** Whether its lightness was moved to reach `contrastFloor`. */
  shifted: boolean
}

/**
 * The ink of a label on a muted language fill: the language's full color where it keeps `contrastFloor` (WCAG AA for
 * small text) against the fill, else the same hue moved in OKLab lightness away from the fill (darker on a light fill,
 * lighter on a dark one) just far enough to reach it, giving up chroma only where sRGB can't show it. Should that
 * direction run out first, the other is taken.
 */
export function accentInk(accent: string, fill: string, floor = contrastFloor): AccentInk {
  const ratio = contrast(accent, fill)
  if (ratio >= floor) return {color: accent, ratio, shifted: false}
  const lab = oklabOf(accent)
  const darker = luminance(fill) > luminance(accent)
  for (const end of darker ? [0, 1] : [1, 0]) {
    if (contrast(atLightness(lab, end), fill) < floor) continue
    let [near, far] = [lab[0], end]
    for (let step = 0; step < lightnessSteps; step++) {
      const mid = (near + far) / 2
      if (contrast(atLightness(lab, mid), fill) >= floor) far = mid
      else near = mid
    }
    const color = atLightness(lab, far)
    return {color, ratio: contrast(color, fill), shifted: true}
  }
  return {color: accent, ratio, shifted: false}
}

/** A file's muted fill and the accent ink of its name and status (`mutedPaint`). */
export interface MutedPaint {
  fill: string
  ink: AccentInk
}

/** What `mutedPaint` worked out, by theme (the tokens object a view keeps while its theme holds) and paint. */
const memo = new WeakMap<Readonly<Record<string, string>>, Map<string, MutedPaint | undefined>>()

/**
 * A file's fill and label ink: its language's color muted into the folder surface (`mutedShare`, mixed in OKLab), its
 * name and status in that language's accent (`accentInk`). One surface for every file, the one most stand on, so a
 * language keeps one fill wherever its files are, as a category must. Undefined when the paint or surface isn't
 * `#rrggbb` (a host token in another form), where the circle keeps its full color and the text ink.
 */
export function mutedPaint(
  paint: string | undefined,
  tokens: Readonly<Record<string, string>>,
  share = mutedShare,
): MutedPaint | undefined {
  // The same for every file of a paint in a theme: worked out once each, as a view redraws every step.
  const known = memo.get(tokens) ?? new Map<string, MutedPaint | undefined>()
  memo.set(tokens, known)
  const key = `${paint ?? ''}|${share}`
  if (known.has(key)) return known.get(key)
  const muted = mutePaint(paint, tokens, share)
  known.set(key, muted)
  return muted
}

function mutePaint(paint: string | undefined, tokens: Readonly<Record<string, string>>, share: number): MutedPaint | undefined {
  const accent = resolvePaint(paint, tokens)
  const surface = tokens['color-surface-raised']
  if (!accent || !surface || !hex.test(surface)) return undefined
  const fill = mixOklab(accent, surface, share)
  return {fill, ink: accentInk(accent, fill)}
}
