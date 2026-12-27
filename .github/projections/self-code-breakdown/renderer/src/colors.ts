// A segment's color: as CSS for the page, and as one fixed color for the host's legend, which takes no mix.
import {resolveThemeTokens, tokenVar, type ThemeTokenName} from '@githubnext/projections-sdk/renderer'
import {HEX_RADIX, INK, PERCENT, type Segment} from './constants.js'

type Theme = Parameters<typeof resolveThemeTokens>[0]

/** A segment's color as CSS: its token, or that token mixed toward `INK`. */
export const segmentColor = (segment: Segment): string =>
  segment.keep === undefined ? tokenVar(segment.token) : `color-mix(in srgb, ${tokenVar(segment.token)} ${segment.keep}%, ${tokenVar(INK)})`

/** An opaque theme color's red, green and blue, from `#rrggbb` (or `#rrggbbff`) or `rgb()`; undefined for anything else. */
function channels(value: string): number[] | undefined {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(ff)?$/iu.exec(value.trim())
  const rgb = /^rgb\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*\)$/iu.exec(value.trim())
  if (hex) return hex.slice(1, -1).map(part => Number.parseInt(part, HEX_RADIX))
  else if (rgb) return rgb.slice(1).map(Number)
  else return undefined
}

/**
 * A segment's legend swatch: its token, or for a mix the mixed color as a fixed `rgb()`, worked out from the host's
 * theme as `color-mix(in srgb, …)` mixes, since a legend item takes a token or a fixed color, never a mix. The view
 * reports it again when the theme changes. A theme color it can't read falls back to the segment's own token.
 */
export function legendSwatch(segment: Segment, theme: Theme): {token: ThemeTokenName} | {color: string} {
  if (segment.keep === undefined) return {token: segment.token}
  const tokens = resolveThemeTokens(theme)
  const base = channels(tokens[segment.token] ?? '')
  const ink = channels(tokens[INK] ?? '')
  if (!base || !ink) return {token: segment.token}
  const share = segment.keep / PERCENT
  return {color: `rgb(${base.map((value, i) => Math.round(value * share + (ink[i] ?? 0) * (1 - share))).join(', ')})`}
}
