// GitHub's look for pages GitHub itself shows, such as a pull request's Artifacts tab: the built-in theme `github`
// (built-in-themes.ts), whose seed the app theme (app-theme.ts) derives the rest from, with GitHub's corner radii.

import type {ColorMode, ThemeTokenName} from '@githubnext/projections-renderer-sdk/protocol'
import {builtInThemes} from './built-in-themes.js'
import {builtInThemeTokens} from './theme-choice.js'
import type {ThemeSeed} from './theme-seed.js'

/** GitHub's light and dark default themes, as the built-in theme `github`'s seed. */
export const githubThemeSeed: ThemeSeed = builtInThemes.github.seed

/** Renderer theme token overrides for GitHub's look in `colorMode`: the built-in theme `github`'s. */
export function githubThemeTokens(colorMode: ColorMode): Partial<Record<ThemeTokenName, string>> {
  return builtInThemeTokens('github', colorMode)
}
