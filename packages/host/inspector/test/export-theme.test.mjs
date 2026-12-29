// The theme an exported page takes (`export/theme.ts`): its URL's over the one written into it, mode by mode.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {builtInThemeTokens, themeSeedTokens} from '@githubnext/projections-host'
import {exportPageTheme} from '../dist/ui/export/theme.js'

const seed = {light: {background: '#f7f6f3', sans: 'Inter'}, dark: {background: '#1f1e1c'}}
const written = {seed}
const search = theme => `?${new URLSearchParams({theme: typeof theme === 'string' ? theme : JSON.stringify(theme)})}`
const seeded = (from, mode, families = {}) => ({tokens: themeSeedTokens(from, mode), families})

test('a page takes the theme written into it, and none without one', () => {
  assert.deepEqual(exportPageTheme(written, ''), {modes: {light: seeded(seed, 'light', {sans: 'Inter'}), dark: seeded(seed, 'dark')}})
  assert.deepEqual(exportPageTheme(undefined, ''), {modes: {}})
  assert.deepEqual(exportPageTheme(undefined, '?mode=animated'), {modes: {}})
})

test('a built-in theme covers both modes: github with its radii, projector with the page’s own theme', () => {
  const github = exportPageTheme({name: 'github'}, '')
  assert.deepEqual(github.modes.dark.tokens, builtInThemeTokens('github', 'dark'))
  assert.match(github.modes.dark.families.sans, /Segoe UI/u)
  assert.deepEqual(exportPageTheme({name: 'projector'}, ''), {modes: {light: {families: {}}, dark: {families: {}}}})
})

test("a theme in the page's URL overrides the written one, mode by mode", () => {
  const linked = {dark: {background: '#000000', accent: '#346bf1'}}
  assert.deepEqual(exportPageTheme(written, search(linked)), {
    modes: {light: seeded(seed, 'light', {sans: 'Inter'}), dark: seeded(linked, 'dark')},
  })
  assert.deepEqual(exportPageTheme(undefined, search(linked)), {modes: {dark: seeded(linked, 'dark')}})
  // A name in the URL covers both modes.
  assert.deepEqual(exportPageTheme(written, search('projector')), {modes: {light: {families: {}}, dark: {families: {}}}})
})

test("a theme in the page's URL that isn't valid is ignored whole, saying why", () => {
  assert.deepEqual(exportPageTheme(written, search({dark: {background: 'url(x)'}})), {
    ...exportPageTheme(written, ''),
    ignored: "theme.dark.background isn't a color: use #rgb, #rrggbb, #rrggbbaa, rgb() or rgba()",
  })
  const {modes, ignored} = exportPageTheme(undefined, '?theme=sepia')
  assert.deepEqual(modes, {})
  assert.match(ignored, /isn't a built-in theme/u)
})
