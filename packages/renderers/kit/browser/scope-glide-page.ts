// The scope glide page's script (scope-glide.spec.ts bundles it): a page that glides across a switch between Changes and
// All (`useScopeGlide`), with two parts that report whether they are still drawing the new scope (`useScopeLanding`)
// and a subtree that moves its own view (`ownViewChange`), its own move started as the scope changes, and a block only
// All draws, which leaves as the page switches to Changes; and, only All draws them too, a block inside a wrapper that
// draws no box, a block drawn at half size by its own transform, the second of a striped list's items (a fold between),
// a block drawn half transparent, a block clipped by what it sits in, a block in one whose attribute is All's, a drawing
// whose name runs along an arc it defines, and a block at half size by its own transform holding a block of its own;
// and, when crowded, more elements holding no item than a glide measures, then a list too long to look inside with the
// room they leave, which only All gives an item, at its top.
import {createElement as h, useLayoutEffect, useRef} from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import type {RendererClient} from '@githubnext/projections-renderer-sdk/client'
import type {HostMessage} from '@githubnext/projections-renderer-sdk/protocol'
import {ownViewChange, viewChangeAnimationId} from '@githubnext/projections-renderer-sdk/presentation'
import {ScopeLandingContext, useScopeGlide, useScopeLanding} from '../src/react/shell/scope-glide.js'

/** What the test draws: the scope, the host's motion setting, and which parts are still drawing the new scope. */
interface Drawn {
  scoped: boolean
  reducedMotion: boolean
  pending: {a: boolean; b: boolean}
  /** Whether All also draws more blocks than a change draws leaving, out of view, before one in view. */
  many?: boolean
  /** Whether both scopes also draw, below the rest, more elements than a glide measures, holding no item. */
  crowded?: boolean
  /** Whether the page draws the view (`useScopeGlide`'s `opened`) rather than a placeholder for it; drawn unless false. */
  opened?: boolean
}

declare global {
  var scopeGlide: {render: (drawn: Drawn) => void; send: (message: HostMessage) => void; remount: (drawn: Drawn) => void}
}

const listeners = new Set<(message: HostMessage) => void>()
const ignore = () => undefined
/** A client that tells the glide only what the test sends, and reports nothing. */
const client: RendererClient = {
  channel: 'scope-glide',
  subscribe(listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  rendered: ignore,
  select: ignore,
  annotation: ignore,
  legend: ignore,
  summary: ignore,
  scope: ignore,
  drawn: ignore,
  details: ignore,
  height: ignore,
  aspect: ignore,
  width: ignore,
  steps: ignore,
  open: ignore,
  error: ignore,
  hover: ignore,
  anchor: ignore,
  viewport: ignore,
  declareOptions: ignore,
  setControl: ignore,
  requestDocument: () => Promise.resolve(''),
  observeHeight: () => ignore,
  dispose: ignore,
}

/** A part of the picture, still drawing the new scope while `pending`. */
function Part({pending}: {pending: boolean}) {
  useScopeLanding(pending)
  return null
}

/** A drawing that moves its own view: as the scope changes, it starts its own move, as a renderer's canvas would. */
function Own({scoped}: {scoped: boolean}) {
  const moving = useRef<HTMLDivElement>(null)
  const seen = useRef(scoped)
  useLayoutEffect(() => {
    if (seen.current === scoped) return
    seen.current = scoped
    moving.current?.animate([{opacity: 0.5}, {opacity: 1}], {duration: 10_000, id: viewChangeAnimationId})
  }, [scoped])
  return h('div', {...ownViewChange, style: {height: 40}}, h('div', {ref: moving, id: 'own', style: {height: 40}}))
}

/** A block 200 px further down in All than in Changes, so a switch moves it. */
function View({scoped, reducedMotion, pending, many = false, crowded = false, opened = true}: Drawn) {
  const page = useRef<HTMLDivElement>(null)
  const {reportLanding} = useScopeGlide(page, client, scoped ? {} : undefined, {reducedMotion}, opened)
  return h(
    ScopeLandingContext,
    {value: reportLanding},
    h(
      'div',
      {ref: page, className: scoped ? 'page changes' : 'page all', 'data-renderer': 'glide'},
      h('div', {style: {height: scoped ? 0 : 200}}),
      h('div', {id: 'block', style: {height: 40, width: 100}}, 'Block'),
      // Drawn at half size by its own transform: its glide's offset is the screen's, not halved.
      h('div', {id: 'scaled', style: {height: 40, width: 100, transform: 'scale(0.5)', transformOrigin: '0 0'}}, 'Scaled'),
      h(Own, {scoped}),
      h(Part, {pending: pending.a}),
      h(Part, {pending: pending.b}),
      scoped ? null : h('div', {id: 'leaves', 'data-entity-id': 'leaves', style: {height: 40, width: 100}}, 'Leaves'),
      scoped
        ? null
        : h('div', {style: {display: 'contents'}}, h('div', {'data-entity-id': 'wrapped', style: {height: 20, width: 100}}, 'Wrapped')),
      scoped ? null : h('div', {'data-entity-id': 'shrunk', style: {height: 40, width: 100, transform: 'scale(0.5)'}}, 'Shrunk'),
      h(
        'ul',
        {className: 'striped', style: {margin: 0}},
        h('li', {key: 'one', className: 'item'}, 'One'),
        h('li', {key: 'fold'}, '1 more'),
        scoped ? null : h('li', {key: 'two', className: 'item', 'data-entity-id': 'striped'}, 'Two'),
        h('li', {key: 'three', className: 'item'}, 'Three'),
      ),
      scoped ? null : h('div', {'data-entity-id': 'faint', style: {height: 20, width: 100, opacity: 0.5}}, 'Faint'),
      h(
        'div',
        {style: {overflow: 'hidden', width: 50, height: 20}},
        scoped ? null : h('div', {'data-entity-id': 'clipped', style: {width: 200, height: 20}}, 'Clipped'),
      ),
      h(
        'div',
        {style: {overflow: 'hidden', width: 50, height: 20}},
        scoped ? null : h('div', {'data-entity-id': 'own-clip', style: {width: 200, height: 20, clipPath: 'inset(0px 0px 5px)'}}, 'Own'),
      ),
      h(
        'div',
        {style: {overflow: 'hidden', width: 50, height: 20}},
        scoped
          ? null
          : h(
              'div',
              {
                'data-entity-id': 'own-mask',
                style: {
                  width: 200,
                  height: 20,
                  clipPath: 'inset(0px 0px 5px)',
                  maskImage: 'linear-gradient(#000, transparent)',
                  maskPosition: '5px 0px',
                },
              },
              'Masked',
            ),
      ),
      // A region that names nothing itself, holding an item.
      scoped
        ? null
        : h('div', {key: 'region', className: 'region', style: {padding: 2}}, h('div', {'data-entity-id': 'regioned'}, 'Regioned')),
      // A block that closes into the fold presenting it in Changes, 20 px below, inside a box that clips it.
      h(
        'div',
        {style: {overflow: 'hidden', width: 50, height: 40, position: 'relative'}},
        scoped
          ? h(
              'div',
              {key: 'fold', 'data-entity-aliases': '["folded"]', style: {position: 'absolute', top: 20, width: 50, height: 20}},
              '1 more',
            )
          : h('div', {key: 'folded', 'data-entity-id': 'folded', style: {width: 200, height: 20}}, 'Folded'),
      ),
      ...(many && !scoped
        ? [
            ...Array.from({length: 400}, (_, index) =>
              h(
                'div',
                {key: `far${index}`, 'data-entity-id': `far${index}`, style: {position: 'absolute', top: -10_000, height: 4}},
                'Far',
              ),
            ),
            h('div', {key: 'near', 'data-entity-id': 'near', style: {height: 20, width: 100}}, 'Near'),
          ]
        : []),
      h(
        'div',
        {className: 'moded', 'data-mode': scoped ? 'changes' : 'all'},
        scoped ? null : h('div', {'data-entity-id': 'moded'}, 'Moded'),
      ),
      scoped
        ? null
        : h(
            'svg',
            {'data-entity-id': 'arced', width: 100, height: 40},
            h('defs', null, h('path', {id: 'arc', d: 'M 0 30 A 50 50 0 0 1 100 30'})),
            h('text', null, h('textPath', {href: '#arc'}, 'Arced')),
          ),
      scoped
        ? null
        : h(
            'div',
            {'data-entity-id': 'halved', style: {width: 200, transform: 'scale(0.5)', transformOrigin: '0 0'}},
            h('div', {'data-entity-id': 'halved-part', style: {width: 200, height: 20}}),
          ),
      ...(crowded
        ? Array.from({length: 100}, (_, card) =>
            h(
              'div',
              {key: `crowd${card}`, id: `crowd${card}`},
              Array.from({length: 45}, (__, part) => h('span', {key: part}, 'Part')),
            ),
          )
        : []),
      crowded
        ? h(
            'ul',
            {key: 'late', className: 'late', style: {margin: 0}},
            scoped ? null : h('li', {key: 'late', 'data-entity-id': 'late'}, 'Late'),
            Array.from({length: 50}, (_, row) => h('li', {key: row}, 'Row')),
          )
        : null,
    ),
  )
}

const container = document.getElementById('root')
if (!container) throw new Error('The page has no #root')
let root = createRoot(container)
const start: Drawn = {scoped: false, reducedMotion: false, pending: {a: false, b: false}}
flushSync(() => root.render(h(View, start)))
globalThis.scopeGlide = {
  render: drawn => flushSync(() => root.render(h(View, drawn))),
  // Mounted anew, as a renderer just opened: nothing of it painted yet.
  remount: drawn => {
    root.unmount()
    root = createRoot(container)
    flushSync(() => root.render(h(View, drawn)))
  },
  send(message) {
    for (const listener of listeners) listener(message)
  },
}
