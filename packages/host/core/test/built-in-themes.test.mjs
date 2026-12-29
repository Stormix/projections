import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  builtInThemeNames,
  builtInThemeTokens,
  githubThemeTokens,
  parseThemeChoiceText,
  parseThemeSeed,
  themeChoiceModes,
  themeSeedTokens,
} from '../dist/index.js'

test("every built-in theme is one the page accepts, and none is a color mode's name", () => {
  assert.deepEqual(builtInThemeNames, ['projector', 'github', 'claude', 'chatgpt', 't3code'])
  for (const name of builtInThemeNames) {
    assert.ok(!['light', 'dark', 'system'].includes(name), name)
    if (name === 'projector') continue
    // Each built-in seed is one a link could carry: both modes, as parseThemeSeed checks them.
    const {choice} = parseThemeChoiceText(name)
    assert.deepEqual(choice, {name})
    const modes = themeChoiceModes(choice)
    assert.deepEqual(modes.covers, ['light', 'dark'])
    for (const mode of modes.covers) assert.ok(Object.keys(modes.tokens[mode]).length, `${name} ${mode}`)
  }
})

test("github is GitHub's seed with its corner radii, as a pull request artifact draws it", () => {
  const tokens = builtInThemeTokens('github', 'dark')
  assert.deepEqual(githubThemeTokens('dark'), tokens)
  assert.equal(tokens['color-surface-canvas'], '#0d1117')
  assert.equal(tokens.radius, '6px')
})

test('projector covers both modes with no overrides: the page draws its own theme in each', () => {
  assert.deepEqual(themeChoiceModes({name: 'projector'}), {covers: ['light', 'dark'], tokens: {}})
  assert.deepEqual(builtInThemeTokens('projector', 'light'), {})
})

test("a link's theme is a built-in theme's name or a seed, and a seed covers only the modes it lists", () => {
  assert.deepEqual(parseThemeChoiceText(' claude ').choice, {name: 'claude'})
  const text = JSON.stringify({dark: {background: '#000000'}})
  const {choice} = parseThemeChoiceText(text)
  assert.deepEqual(choice, {seed: parseThemeSeed({dark: {background: '#000000'}}).seed})
  assert.deepEqual(themeChoiceModes(choice), {covers: ['dark'], tokens: {dark: themeSeedTokens(choice.seed, 'dark')}})
  assert.match(parseThemeChoiceText('sepia').error, /^"sepia" isn't a built-in theme \(projector, github, claude, chatgpt, t3code\)/u)
  assert.match(parseThemeChoiceText('{"dark": {}}').error, /needs a "background"/u)
})
