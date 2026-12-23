// The lifecycle of a list's opening view (`react/shell/opening-lifecycle.ts`): the first paint places it, each settled
// size places it again, and the person scrolling, a focus moving, the host moving the view or switching its scope ends it.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {explore} from '@githubnext/projections-machine/testing'
import {openingMachine, openingStart} from '../dist/react/shell/opening-lifecycle.js'

const events = [{type: 'painted'}, {type: 'resized'}, {type: 'scrolled'}, {type: 'focused'}, {type: 'hostMoved'}, {type: 'switched'}]
const takeovers = new Set(['scrolled', 'focused', 'hostMoved', 'switched'])
const opening = state => state.kind !== 'ended'
const places = effects => effects.length === 1 && effects[0].type === 'place'

test('an opening is placed by the paints it waits for, again for each size, until the view is moved otherwise', () => {
  explore(openingMachine, {
    from: openingStart,
    events,
    // The paints waited for are counted without end: each kind is explored once, from the first time it is reached.
    key: state => state.kind,
    invariants: {
      'an opening counts the paints it waited for from none': state => !opening(state) || state.paint >= 0,
    },
    transitions: {
      'a paint the opening waits for places the view, and asks to place it': ({from, event, to, effects}) =>
        event.type !== 'painted' ||
        !['waiting', 'replacing'].includes(from.kind) ||
        (to.kind === 'placed' && to.paint === from.paint && places(effects)),
      'a paint the opening no longer waits for does nothing': ({from, event, to, effects}) =>
        event.type !== 'painted' || !['placed', 'ended'].includes(from.kind) || (to === from && effects.length === 0),
      'a resize before the first placement waits for a paint after it': ({from, event, to, effects}) =>
        event.type !== 'resized' ||
        from.kind !== 'waiting' ||
        (to.kind === 'waiting' && to.paint === from.paint + 1 && effects.length === 0),
      'a resize once placed waits for a paint after it, to place the view again': ({from, event, to, effects}) =>
        event.type !== 'resized' ||
        !['placed', 'replacing'].includes(from.kind) ||
        (to.kind === 'replacing' && to.paint === from.paint + 1 && effects.length === 0),
      'the person scrolling, a focus moving, the host moving the view or switching its scope ends the opening': ({
        from,
        event,
        to,
        effects,
      }) => !takeovers.has(event.type) || !opening(from) || (to.kind === 'ended' && effects.length === 0),
      'an ended opening stays ended and asks for nothing': ({from, to, effects}) => opening(from) || (to === from && effects.length === 0),
    },
    complete: true,
  })
})

test('a focus moving, the host moving the view and a scope switch each end an opening in any state before it has ended', () => {
  const states = [openingStart, {kind: 'placed', paint: 1}, {kind: 'replacing', paint: 2}]
  for (const state of states) {
    for (const type of ['focused', 'hostMoved', 'switched']) {
      assert.deepEqual(openingMachine.transition(state, {type}).state, {kind: 'ended'}, `${state.kind} --${type}-->`)
    }
  }
})

test('an opening waits for its numbered paint while it is to be placed, and watches the view until it ends', () => {
  const keys = state => openingMachine.activities(state).map(activity => activity.key)
  assert.deepEqual(keys(openingStart), ['paint:0', 'watch'])
  assert.deepEqual(keys({kind: 'placed', paint: 3}), ['watch'])
  assert.deepEqual(keys({kind: 'replacing', paint: 4}), ['paint:4', 'watch'])
  assert.deepEqual(keys({kind: 'ended'}), [])
})
