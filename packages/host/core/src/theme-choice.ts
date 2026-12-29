// A theme as a link (`?theme=`) or a command (`--theme`) gives one (decision 0079): a built-in theme's name, or a theme
// seed that describes one. Both resolve to renderer theme token overrides for the color modes they cover.

import type {ColorMode, ThemeTokenName} from '@githubnext/projections-renderer-sdk/protocol'
import {builtInThemeNames, builtInThemes, isBuiltInThemeName, type BuiltInTheme, type BuiltInThemeName} from './built-in-themes.js'
import {parseThemeSeedText, themeSeedTokens, type ThemeSeed, type ThemeSeedColors} from './theme-seed.js'

/** Renderer theme token overrides, by token name. */
type Tokens = Partial<Record<ThemeTokenName, string>>

/** A theme as a link or a command gives one: a built-in theme's name, or a seed. */
export type ThemeChoice = {name: BuiltInThemeName; seed?: undefined} | {seed: ThemeSeed; name?: undefined}

/** A theme choice, or why the text isn't one. */
export type ThemeChoiceResult = {choice: ThemeChoice; error?: undefined} | {choice?: undefined; error: string}

/** What a theme choice decides: the color modes it covers, and the token overrides each of them draws with. */
export interface ThemeChoiceModes {
  /** The color modes it decides; a mode it leaves out falls through to the next source of a theme. */
  covers: ColorMode[]
  /**
   * Each covered mode's token overrides. A covered mode without any is drawn in the page's own theme (`projector`):
   * the token set's defaults, not a host theme the page detects.
   */
  tokens: Partial<Record<ColorMode, Tokens>>
}

const colorModes: ColorMode[] = ['light', 'dark']

/**
 * A theme from the text of `?theme=` (after the URL's own decoding): a built-in theme's name, else a seed's JSON. An
 * unknown name says which names there are.
 */
export function parseThemeChoiceText(text: string): ThemeChoiceResult {
  const name = text.trim()
  if (isBuiltInThemeName(name)) return {choice: {name}}
  else if (!name.startsWith('{')) {
    return {error: `"${name}" isn't a built-in theme (${builtInThemeNames.join(', ')}) or a theme seed's JSON`}
  }
  const parsed = parseThemeSeedText(text)
  if (parsed.seed) return {choice: {seed: parsed.seed}}
  else return {error: parsed.error}
}

/** A built-in theme's renderer token overrides in `colorMode`: its seed's and its own; none for `projector`. */
export function builtInThemeTokens(name: BuiltInThemeName, colorMode: ColorMode): Tokens {
  const theme: BuiltInTheme = builtInThemes[name]
  return {...(theme.seed ? themeSeedTokens(theme.seed, colorMode) : {}), ...theme.tokens}
}

/**
 * The color modes a theme choice covers and the token overrides each draws with: both modes for a built-in theme
 * (none for `projector`), the modes a seed lists for a seed.
 */
export function themeChoiceModes(choice: ThemeChoice): ThemeChoiceModes {
  const tokens: Partial<Record<ColorMode, Tokens>> = {}
  if (choice.name !== undefined) {
    for (const mode of colorModes) {
      const overrides = builtInThemeTokens(choice.name, mode)
      if (Object.keys(overrides).length) tokens[mode] = overrides
    }
    return {covers: colorModes, tokens}
  }
  const covers = colorModes.filter(mode => choice.seed[mode] !== undefined)
  for (const mode of covers) {
    const overrides = themeSeedTokens(choice.seed, mode)
    if (overrides) tokens[mode] = overrides
  }
  return {covers, tokens}
}

/**
 * A theme choice's font families in `colorMode`: its seed's for that mode (a built-in theme's seed, for a name), which
 * colors a framing page sends over the embedding bridge keep, since they carry none. None for `projector`.
 */
export function themeChoiceFamilies(choice: ThemeChoice, colorMode: ColorMode): Pick<ThemeSeedColors, 'sans' | 'mono'> {
  const theme: BuiltInTheme | undefined = choice.name === undefined ? undefined : builtInThemes[choice.name]
  const colors = (choice.seed ?? theme?.seed)?.[colorMode]
  return {
    ...(colors?.sans === undefined ? {} : {sans: colors.sans}),
    ...(colors?.mono === undefined ? {} : {mono: colors.mono}),
  }
}
