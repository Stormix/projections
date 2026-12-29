// The theme an exported page takes (`projections show|compare --html FILE --theme THEME`, decision 0079): the one the
// CLI wrote into it, a built-in theme's name or a seed, and the one in its URL's `?theme=`, as the viewer's link
// carries one, so one published file can take the colors of each site that links to it.
import {
  parseThemeChoiceText,
  themeChoiceFamilies,
  themeChoiceModes,
  type ThemeChoice,
  type ThemeSeedColors,
} from '@githubnext/projections-host'

type ColorMode = 'light' | 'dark'

/** What the page draws one color mode in. */
export interface ExportPageMode {
  /** Renderer token overrides; none for the page's own theme (`projector`). */
  tokens?: Readonly<Record<string, string>>
  /** The font families colors from a framing page keep, since the embedding bridge carries none. */
  families: Pick<ThemeSeedColors, 'sans' | 'mono'>
}

/** The page's theme for each color mode a theme decides, and why a theme in its URL was ignored, when one was. */
export interface ExportPageTheme {
  modes: Partial<Record<ColorMode, ExportPageMode>>
  ignored?: string
}

/**
 * The page's theme: its URL's (`search`, the page's `location.search`) over the one written into it, mode by mode, so a
 * color mode the URL's theme leaves out (a seed's) keeps the written theme's. A built-in theme covers both modes. A
 * theme in the URL that isn't valid is ignored whole, and the page keeps the theme it was written with.
 */
export function exportPageTheme(written: ThemeChoice | undefined, search: string): ExportPageTheme {
  const text = new URLSearchParams(search).get('theme')
  const linked = text === null ? undefined : parseThemeChoiceText(text)
  const modes: Partial<Record<ColorMode, ExportPageMode>> = {}
  for (const choice of [written, linked?.choice]) {
    if (!choice) continue
    const chosen = themeChoiceModes(choice)
    for (const mode of chosen.covers) {
      const tokens = chosen.tokens[mode]
      modes[mode] = {...(tokens ? {tokens} : {}), families: themeChoiceFamilies(choice, mode)}
    }
  }
  return {modes, ...(linked?.error === undefined ? {} : {ignored: linked.error})}
}
