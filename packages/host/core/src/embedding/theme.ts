// The theme handshake: an embedding page's light or dark mode and, optionally, its colors by design token names such as
// `fgColor-default`, mapped onto a theme seed (theme-seed.ts), from which the app theme derives every renderer token.
// Only colors are taken, each a single CSS color (`singleColorText`) resolved to sRGB numbers (`themeColor`), and never
// as CSS text: the seed holds the numbers, written as `rgb()`, and the app theme writes colors of its own from them.
import type {ColorMode} from '@githubnext/projections-renderer-sdk/protocol'
import {parseColor, type Rgba} from '../color.js'
import {srgb} from '../app-theme.js'
import {parseThemeSeed, type ThemeSeedColors} from '../theme-seed.js'
import {cssWideKeywords, themeColorFunctions, themeColorKeys, themeColorRefusals} from './constants.js'
import type {EmbeddingThemeColors} from './protocol.js'

/**
 * The token names the theme reads, by the theme seed color each sets (with or without a leading `--`, as CSS variables
 * name them). Others are ignored, so an embedder may send its whole palette.
 */
export const embeddingThemeTokens = {
  'bgColor-default': 'background',
  'fgColor-default': 'text',
  'fgColor-muted': 'muted',
  'borderColor-default': 'border',
  'fgColor-accent': 'accent',
  'focus-outlineColor': 'focus',
} as const satisfies Readonly<Record<string, keyof ThemeSeedColors>>

type ThemeTokenName = keyof typeof embeddingThemeTokens

/** The theme an embedding page asks for: its color mode and, when it sent its background, its colors. */
export interface EmbeddingTheme {
  colorMode: ColorMode
  colors?: ThemeSeedColors
}

const isThemeToken = (name: string): name is ThemeTokenName => Object.hasOwn(embeddingThemeTokens, name)

/** `color` written from its numbers at their full precision, so the seed derives from exactly the color resolved. */
const colorText = ({r, g, b, a}: Rgba) => (a === 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${a})`)

/**
 * Whether the browser takes `value` as a color, where there is one (`CSS.supports`): `parseColor` reads some text no
 * browser would, such as `rgb(12 34 56 1)` without the `/` before its alpha. Outside a browser, `parseColor` decides.
 */
const cssColor = (doc: Document | undefined, value: string) => {
  const css = doc?.defaultView?.CSS
  return !css || css.supports('color', value)
}

/** One of `themeColorFunctions` around numbers, percentages, keywords and separators: no nested function. */
const colorFunction = new RegExp(`^(?:${themeColorFunctions.join('|')})\\([a-z0-9.%+\\-\\s,/]*\\)$`, 'u')

/**
 * Whether `value` is written as one CSS color: `#` hex, a named color, or one of `themeColorFunctions` with nothing
 * nested in it, and none of `themeColorRefusals` (`var()`, `url()`, `attr()`, `env()`, `calc()`, `currentcolor`) nor a
 * CSS-wide keyword (`inherit`, `initial`, `unset`, `revert`). Whether
 * it is a color the browser knows is the browser's call (`themeColor`).
 */
export function singleColorText(value: string): boolean {
  const text = value.trim().toLowerCase()
  if (themeColorRefusals.some(refused => text.includes(refused))) return false
  if (cssWideKeywords.some(keyword => text === keyword)) return false
  return /^#[0-9a-f]{3,8}$/u.test(text) || /^[a-z]+$/u.test(text) || colorFunction.test(text)
}

/**
 * The color `value` names, as sRGB numbers, or `undefined` when it isn't a single color (`singleColorText`): `#` hex,
 * `rgb()` and `rgba()` parsed here, and any other form the browser supports (`CSS.supports`) painted on a pixel of `doc`
 * and read back, which maps an out-of-gamut color into range. Without a document (outside a browser), only the parsed
 * forms.
 */
export function themeColor(
  value: string,
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): Rgba | undefined {
  if (!singleColorText(value) || !cssColor(doc, value.trim())) return undefined
  const parsed = parseColor(value)
  if (parsed) return parsed
  const resolved = doc && srgb(doc, value.trim())
  return resolved === undefined ? undefined : parseColor(resolved)
}

/**
 * The theme of `colors`, each one resolved and written as `rgb()`: a seed for the mode, or only the mode without a
 * `background`; `undefined` when the seed is refused.
 */
function seeded(colorMode: ColorMode, colors: EmbeddingThemeColors): EmbeddingTheme | undefined {
  if (colors.background === undefined) return {colorMode}
  const mode = parseThemeSeed({[colorMode]: colors}).seed?.[colorMode]
  return mode ? {colorMode, colors: mode} : undefined
}

/**
 * The theme a `theme` message asks for, or `undefined` when a token the theme reads isn't a color (the whole message is
 * refused, never half applied). Each color is resolved to numbers (`resolve`, `themeColor` by default) and kept as
 * `rgb()` written from them at full precision, never as the text sent. Without `bgColor-default` there is no seed, so only the color mode changes.
 */
export function embeddingTheme(
  colorMode: ColorMode,
  tokens: Readonly<Record<string, string>> = {},
  resolve: (value: string) => Rgba | undefined = themeColor,
): EmbeddingTheme | undefined {
  const colors: EmbeddingThemeColors = {}
  for (const [given, value] of Object.entries(tokens)) {
    const name = given.startsWith('--') ? given.slice(2) : given
    if (!isThemeToken(name)) continue
    // Each is resolved as it comes, so one that isn't a color refuses the message even when another spelling of the
    // same token (with or without `--`) follows it, and written out at once, so a resolver that gives the same object
    // again can't change it.
    const color = resolve(value)
    if (!color) return undefined
    colors[embeddingThemeTokens[name]] = colorText(color)
  }
  return seeded(colorMode, colors)
}

/**
 * The theme a `theme` message's `colors` ask for, keyed as a theme seed's mode is (`background`, `text`, …), or
 * `undefined` when one isn't a color (the whole message is refused). Each is resolved and kept as `embeddingTheme`
 * keeps the colors its tokens name. Without a `background` there is no seed, so only the color mode changes.
 */
export function embeddingThemeColors(
  colorMode: ColorMode,
  given: Readonly<EmbeddingThemeColors> = {},
  resolve: (value: string) => Rgba | undefined = themeColor,
): EmbeddingTheme | undefined {
  // A key the bridge would refuse (a seed's `sans`, say) refuses the theme here too.
  if (!Object.keys(given).every(key => (themeColorKeys as readonly string[]).includes(key))) return undefined
  const colors: EmbeddingThemeColors = {}
  for (const key of themeColorKeys) {
    const value = given[key]
    if (value === undefined) continue
    const color = resolve(value)
    if (!color) return undefined
    colors[key] = colorText(color)
  }
  return seeded(colorMode, colors)
}
