import {otherToken} from '@githubnext/projections-renderer-kit'
import {channelMax, contrastFlare, hexRadix, luminanceChannels, srgbCurve, srgbLinearLimit, srgbLinearScale} from './constants.js'

/** The ink a label inside a filled circle is drawn in: the theme's text color, or its stage color (see `labelInk`). */
export type Ink = 'text' | 'stage'

/** A color as `#rrggbb`, the only form the contrast rules read. */
export const hex = /^#[0-9a-f]{6}$/iu
const tokenPaint = /^var\(--projections-([a-z0-9-]+)\)$/u

/** A circle's CSS paint as `#rrggbb`: a language's own color, or the theme token it names; undefined when neither. */
export function resolvePaint(paint: string | undefined, tokens: Readonly<Record<string, string>>): string | undefined {
  const value = paint ?? `var(--projections-${otherToken})`
  if (hex.test(value)) return value
  const token = tokenPaint.exec(value)?.[1]
  const resolved = token === undefined ? undefined : tokens[token]
  if (resolved !== undefined && hex.test(resolved)) return resolved
  return undefined
}

/** WCAG relative luminance of `#rrggbb`. */
export function luminance(color: string): number {
  const linear = (start: number) => {
    const value = Number.parseInt(color.slice(start, start + 2), hexRadix) / channelMax
    return value <= srgbLinearLimit ? value / srgbLinearScale : ((value + srgbCurve.offset) / srgbCurve.scale) ** srgbCurve.exponent
  }
  return luminanceChannels.reduce((sum, {start, weight}) => sum + linear(start) * weight, 0)
}

/** WCAG contrast ratio of two `#rrggbb` colors. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + contrastFlare) / (Math.min(x, y) + contrastFlare)
}

/**
 * The ink of a label drawn on a circle's fill, so a name or status reads on any fill without a halo: of the theme's
 * text color (`color-fg`) and its stage color (`color-surface-canvas`), whichever contrasts more with the fill (WCAG
 * contrast). The one is dark and the other light in either theme, so a light fill takes the dark one and a dark fill
 * the light one. Text it is when the fill can't be resolved to a color (a host token that isn't `#rrggbb`).
 */
export function labelInk(paint: string | undefined, tokens: Readonly<Record<string, string>>): Ink {
  const fill = resolvePaint(paint, tokens)
  const text = tokens['color-fg']
  const stage = tokens['color-surface-canvas']
  if (!fill || !text || !stage || !hex.test(text) || !hex.test(stage)) return 'text'
  if (contrast(fill, stage) > contrast(fill, text)) return 'stage'
  return 'text'
}
