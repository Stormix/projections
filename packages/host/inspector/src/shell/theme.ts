import {useCallback, useState} from 'react'
import {useColorMode} from '@githubnext/projections-host/ui/components'
import type {Command} from './palette.js'
import {useHostTheme} from '../host.js'

/** The person's color mode choice: the system's (the embedding host's, where it has one), light or dark. */
export type ColorModePreference = 'system' | 'light' | 'dark'
const storageKey = 'projections-inspector-color-mode'
/** Where the choice was kept before it was named a color mode; read once when there is no choice under `storageKey`. */
const formerStorageKey = 'projections-inspector-theme'

/** The choice kept in this browser, or the one kept under its former key: light or dark, else system. */
function savedPreference(): ColorModePreference {
  try {
    const saved = localStorage.getItem(storageKey) ?? localStorage.getItem(formerStorageKey)
    return saved === 'light' || saved === 'dark' ? saved : 'system'
  } catch {
    return 'system'
  }
}

/**
 * The person's color mode choice, remembered in this browser, and the color mode it resolves to. System follows the
 * embedding host's color mode when it has one (an editor's color theme), else the operating system's. `themeTokens` are
 * the host's renderer token overrides while the page shows the host's color mode (they are that mode's colors), or the
 * host's overrides for the other mode when it has them (`InspectorHostTheme.modes`).
 */
export function useColorModePreference(): {
  preference: ColorModePreference
  setPreference: (value: ColorModePreference) => void
  colorMode: 'light' | 'dark'
  themeTokens: Record<string, string> | undefined
  commands: Command[]
} {
  const [preference, set] = useState<ColorModePreference>(savedPreference)
  const setPreference = useCallback((value: ColorModePreference) => {
    set(value)
    try {
      localStorage.setItem(storageKey, value)
    } catch {
      /* storage may be unavailable */
    }
  }, [])
  const host = useHostTheme()
  const system = useColorMode(preference === 'system' ? 'auto' : preference)
  const colorMode = preference === 'system' && host ? host.colorMode : system
  const themeTokens = host?.colorMode === colorMode ? host.tokens : host?.modes?.[colorMode]
  const commands: Command[] = (
    [
      ['system', 'System'],
      ['light', 'Light'],
      ['dark', 'Dark'],
    ] as const
  ).map(([value, label]) => ({
    id: `colorMode.${value}`,
    group: 'Color mode',
    label: `Color mode: ${label}${preference === value ? ' (current)' : ''}`,
    keywords: 'theme appearance',
    run: () => setPreference(value),
  }))
  return {preference, setPreference, colorMode, themeTokens, commands}
}
