// The lifecycle of a list's opening view (`useOpeningReveal`): it waits for the first paint to place the view on what it
// was asked to focus, places it again for each size its frame settles to, and ends once the view is moved otherwise
// (the host's switch between Changes and All included: its glide moves the view from then on).
import {defineMachine, emit, ignore} from '@githubnext/projections-machine'

/**
 * Where an opening is. `waiting`: for the paint after which the view is first placed; `placed`: the view is placed
 * for the frame's size; `replacing`: the frame has resized, and the view waits for the next paint to be placed for its
 * new size; `ended`: the person scrolled it or moved the focus in it, or the host moved it or switched its scope, so
 * nothing places it again.
 * `paint` counts the paints waited for, so a resize waits for a paint after it, never one it superseded.
 */
export type Opening =
  | {readonly kind: 'waiting'; readonly paint: number}
  | {readonly kind: 'placed'; readonly paint: number}
  | {readonly kind: 'replacing'; readonly paint: number}
  | {readonly kind: 'ended'}

/** What moves an opening on. */
export type OpeningEvent =
  /** The browser painted after the opening asked to wait for a paint. */
  | {readonly type: 'painted'}
  /** The frame, or the view's root, settled to another size. */
  | {readonly type: 'resized'}
  /** The person scrolled the view: a wheel, a pointer, a touch, or a key that scrolls. */
  | {readonly type: 'scrolled'}
  /** A focus moved in the document: the person has taken over. */
  | {readonly type: 'focused'}
  /** The host scrolled the view to mirror another pane, or revealed a selection in it. */
  | {readonly type: 'hostMoved'}
  /**
   * The host switched between Changes and All once the page was painted: the switch's glide moves the view from where
   * it was, and a placement for the page the new scope resizes to would jump the focused item there in one frame.
   */
  | {readonly type: 'switched'}

/** Places the view: from where the opening found it, on what it was asked to focus, for the size it has now. */
export interface OpeningEffect {
  readonly type: 'place'
}

/**
 * What an opening keeps running: a wait for the paint numbered `paint`, and, until it ends, a watch on the frame's size
 * and on what moves the view otherwise.
 */
export type OpeningActivity = {readonly type: 'paint'; readonly key: string} | {readonly type: 'watch'; readonly key: 'watch'}

/** An opening that starts waiting for its first paint. */
export const openingStart: Opening = {kind: 'waiting', paint: 0}

const ended: Opening = {kind: 'ended'}
const watch: OpeningActivity = {type: 'watch', key: 'watch'}
const paint = (count: number): OpeningActivity => ({type: 'paint', key: `paint:${count}`})

/** What ends an opening in any state before it has ended. */
const takenOver = {
  scrolled: (): Opening => ended,
  focused: (): Opening => ended,
  hostMoved: (): Opening => ended,
  switched: (): Opening => ended,
} as const

/** A paint the opening waits for places the view. */
const placing = (state: {paint: number}) => emit<Opening, OpeningEffect>({kind: 'placed', paint: state.paint}, {type: 'place'})

/** A resize while the view isn't placed yet, or again: it waits for a paint after this one. */
const rewait =
  (kind: 'waiting' | 'replacing') =>
  (state: {paint: number}): Opening => ({kind, paint: state.paint + 1})

export const openingMachine = defineMachine<Opening, OpeningEvent, OpeningEffect, OpeningActivity>()({
  states: {
    waiting: {
      on: {painted: placing, resized: rewait('waiting'), ...takenOver},
      activities: state => [paint(state.paint), watch],
    },
    placed: {
      on: {painted: ignore, resized: rewait('replacing'), ...takenOver},
      activities: () => [watch],
    },
    replacing: {
      on: {painted: placing, resized: rewait('replacing'), ...takenOver},
      activities: state => [paint(state.paint), watch],
    },
    ended: {on: {painted: ignore, resized: ignore, scrolled: ignore, focused: ignore, hostMoved: ignore, switched: ignore}},
  },
})
