// The built-in themes, by name (decision 0079): what Projections looks like in both color modes when a link
// (`?theme=NAME`) or a command (`--theme NAME`) names one. One registry serves the pages and the CLI, which reads
// its generated copy (packages/cli/src/view/built-in-themes.generated.json, written by
// packages/cli/scripts/built-in-themes.mjs). This module holds data alone, so that script can import it as it is.

import type {ThemeTokenName} from '@githubnext/projections-renderer-sdk/protocol'
import type {ThemeSeed} from './theme-seed.js'

/** A built-in theme: what it matches, and the seed and token overrides it draws with. */
export interface BuiltInTheme {
  /** What it matches, in a few words, for help text and docs. */
  readonly description: string
  /** The seed it derives its colors and font families from; none for `projector`, the token set's own defaults. */
  readonly seed?: ThemeSeed
  /** Renderer token overrides beyond what its seed derives, the same in both color modes (GitHub's corner radii). */
  readonly tokens?: Readonly<Partial<Record<ThemeTokenName, string>>>
}

const githubSans =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji"'
const githubMono = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace'

/**
 * The built-in themes, by name:
 *
 * - `projector`: the default, the token set's own values, which a page draws in when nothing else themes it.
 * - `github`: GitHub's light and dark default themes, by their design-token names (`bgColor-default`,
 *   `fgColor-default`, `fgColor-muted`, `borderColor-default`, `fgColor-accent` and `borderColor-accent-emphasis`, the
 *   focus outline), its sans-serif and monospace stacks without Mona Sans, which a page without GitHub's fonts doesn't
 *   have, and its corner radii: what a pull request artifact on GitHub shows.
 * - `claude`: Claude Code's Preview pane, matched to the Claude app's own panes beside it (Files, Terminal), sampled
 *   from the app and checked against its design tokens: their surface, rules, text, secondary text and link blue, and
 *   the system families its own fonts fall back to, since a seed loads none. The pane's 6 px backdrop either side of
 *   the page is the app's chrome.
 * - `chatgpt`: the ChatGPT and Codex desktop apps, sampled from their own windows: the ChatGPT theme's background and
 *   foreground as its Appearance settings give them, the chat surface in dark, their secondary text, hairline rules and
 *   the blue they ring a selection with, and the system families they use.
 * - `t3code`: T3 Code's in-app browser, in its default theme, sampled from the app's own window: the canvas the chat
 *   and the browser panel share, its primary and muted text and the rules between its panes (each also its source's
 *   value: zinc and neutral greys, and white at 8% on black). Its primary blue, which a screenshot doesn't show, comes
 *   from its source. The families are the system ones its fonts fall back to. Light or dark follows the app, which
 *   tells the pane which it shows.
 *
 * No built-in theme is named `light`, `dark` or `system`, which name color modes.
 */
export const builtInThemes = {
  projector: {description: "Projections' own theme, the default"},
  github: {
    description: "GitHub's, as a pull request artifact shows it",
    seed: {
      light: {
        background: '#ffffff',
        text: '#1f2328',
        muted: '#59636e',
        border: '#d1d9e0',
        accent: '#0969da',
        focus: '#0969da',
        sans: githubSans,
        mono: githubMono,
      },
      dark: {
        background: '#0d1117',
        text: '#f0f6fc',
        muted: '#9198a1',
        border: '#3d444d',
        accent: '#4493f8',
        focus: '#1f6feb',
        sans: githubSans,
        mono: githubMono,
      },
    },
    // GitHub's corner radii, its `borderRadius-small`, `-medium` and `-large`.
    tokens: {'radius-sm': '3px', radius: '6px', 'radius-lg': '12px'},
  },
  claude: {
    description: "Claude Code's Preview pane",
    seed: {
      light: {
        background: '#ffffff',
        text: '#1a1a1a',
        muted: '#737373',
        border: '#e5e5e5',
        accent: '#0a3c98',
        sans: 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        mono: '"SF Mono", ui-monospace, Menlo, Consolas, monospace',
      },
      dark: {
        background: '#191919',
        text: '#efefef',
        muted: '#9c9c9c',
        border: '#303030',
        accent: '#8bc4ff',
        sans: 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        mono: '"SF Mono", ui-monospace, Menlo, Consolas, monospace',
      },
    },
  },
  chatgpt: {
    description: "The ChatGPT and Codex apps' browser panes",
    seed: {
      light: {
        background: '#ffffff',
        text: '#1a1c1f',
        muted: '#57585b',
        border: '#ececec',
        accent: '#1557c0',
        sans: 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
        mono: 'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace',
      },
      dark: {
        background: '#181818',
        text: '#ececec',
        muted: '#a3a3a3',
        border: '#303030',
        accent: '#6ea8fe',
        sans: 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
        mono: 'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace',
      },
    },
  },
  t3code: {
    description: "T3 Code's in-app browser",
    seed: {
      light: {
        background: '#fcfcfc',
        text: '#18181b',
        muted: '#71717b',
        border: '#e4e4e7',
        accent: '#1b4ed8',
        sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        mono: 'ui-monospace, "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
      },
      dark: {
        background: '#000000',
        text: '#f5f5f5',
        muted: '#a1a1a1',
        border: '#141414',
        accent: '#346bf1',
        sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        mono: 'ui-monospace, "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
      },
    },
  },
} as const satisfies Readonly<Record<string, BuiltInTheme>>

/** A built-in theme's name. */
export type BuiltInThemeName = keyof typeof builtInThemes

/** Whether `name` is a built-in theme's name. */
export function isBuiltInThemeName(name: string): name is BuiltInThemeName {
  return Object.hasOwn(builtInThemes, name)
}

/** The built-in themes' names, in the registry's order. */
export const builtInThemeNames: BuiltInThemeName[] = Object.keys(builtInThemes).filter(isBuiltInThemeName)
