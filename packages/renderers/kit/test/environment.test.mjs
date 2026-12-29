// The environment a kit renderer presents in (`react/shell/environment.ts`): what the host sent, with only the fields
// that say something, so `useMedium()` and the frame's sizing read the same values the host set.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presentedEnvironment} from '../dist/react/shell/environment.js'

const base = {theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en'}

test('the presented environment keeps a static medium and drops an interactive one, which is the default', () => {
  assert.equal(presentedEnvironment(undefined), undefined)
  assert.deepEqual(presentedEnvironment({...base, medium: 'static'}), {...base, medium: 'static'})
  assert.deepEqual(presentedEnvironment({...base, medium: 'interactive'}), base)
  assert.deepEqual(presentedEnvironment({...base, selectable: true, sizing: 'content'}), {...base, sizing: 'content'})
  assert.deepEqual(presentedEnvironment({...base, selectable: false}), {...base, selectable: false})
})

test("the environment a kit renderer presents in carries the host's words from catalogs", () => {
  const messages = {definition: {pl: {'/title': 'Przepływy'}}}
  assert.deepEqual(presentedEnvironment({...base, messages}).messages, messages)
})
