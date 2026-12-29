// The embedding bridge: lets a page that frames a self-contained Projections artifact (an `--html` page) in a
// sandboxed, cross-origin frame comment on its items and theme it, over `postMessage`, without any access to the frame
// (docs/contracts/embedding-bridge.md). It is inert until the framing page says `hello`; it takes messages only from
// `window.parent`, only as `parseEmbedderMessage` reads them, and only acts through the view's own public operations
// (selecting a target, drawing annotation markers, a validated theme), so nothing the embedder sends can run as code.
import {createActor} from '@githubnext/projections-machine'
import type {AnnotationActivation, ProjectionController} from '../projection.js'
import type {ProjectionTarget, TargetAnnotation} from '../targets/target.js'
import {decodeAnchor} from './anchor.js'
import {connectionMachine, type ConnectionActivity, type ConnectionEffect} from './connection.js'
import {inboundMessagesMax, inboundWindowMs, selectionAnchorsMax} from './constants.js'
import {embeddingCapabilities, envelope, type ArtifactMessage, type EmbedderMessage, type EmbeddingAnnotation} from './protocol.js'
import {parseEmbedderMessage} from './parse.js'
import {embeddingTheme, embeddingThemeColors, type EmbeddingTheme} from './theme.js'
import {anchorStatus, outboundAnchor, placedAnnotations, selectionMessage, withDigests} from './view.js'

/** A value that changes, for `useSyncExternalStore`. */
export interface EmbeddingStore<T> {
  get: () => T
  subscribe: (listener: () => void) => () => void
}

/** The artifact's window, as much of it as the bridge uses. */
export type EmbeddingWindow = Pick<
  Window,
  'parent' | 'addEventListener' | 'removeEventListener' | 'requestAnimationFrame' | 'cancelAnimationFrame'
>

/** The projection the artifact presents, as the bridge reads and drives it. */
export interface EmbeddingView {
  /** The presented projection's ID and title, once known. */
  projection: () => {id: string; title: string} | undefined
  /** The commits it presents: `after` for one revision, `before` and `after` for a comparison. */
  revisions?: () => {before?: string; after?: string}
  /** The presented view's controller, or `null` while none is presented. */
  controller: () => ProjectionController | null
  /** Calls `listener` whenever the controller changes (its selection, where things are drawn). */
  subscribe: (listener: () => void) => () => void
  /** The digests of targets in the presented extractions (`subjectDigests`); without it, `query` answers have none. */
  digests?: (targets: readonly ProjectionTarget[]) => Promise<readonly (string | undefined)[]>
}

/** What `createEmbeddingBridge` runs in and drives. */
export interface EmbeddingBridgeOptions {
  /** The artifact's window. */
  window: EmbeddingWindow
  view: EmbeddingView
  /** The clock the inbound rate cap counts with, ms. */
  now?: () => number
}

/** What a host wires into its view: the embedder's annotations and theme, and its annotation activations. */
export interface EmbeddingBridge {
  /** The markers the embedder asked for, for the presented projection (`ProjectionOptions.annotations`). */
  annotations: EmbeddingStore<readonly TargetAnnotation[]>
  /** The theme the embedder asked for, `undefined` until it asks. */
  theme: EmbeddingStore<EmbeddingTheme | undefined>
  /** Tells the embedder someone activated an annotation marker (`ProjectionOptions.onAnnotationActivate`). */
  annotationActivated: (activation: AnnotationActivation) => void
  /** Stops listening. */
  dispose: () => void
}

function store<T>(initial: T): EmbeddingStore<T> & {set: (value: T) => void} {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next) {
      value = next
      for (const listener of Array.from(listeners)) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * Starts the bridge in an artifact's page. It listens from the start, so a `hello` sent as soon as the frame loads is
 * heard, and answers it with `ready` once a projection is presented. A page that isn't framed (`window.parent` is
 * itself) never listens.
 */
export function createEmbeddingBridge({window: win, view, now = Date.now}: EmbeddingBridgeOptions): EmbeddingBridge {
  const raw = store<readonly EmbeddingAnnotation[]>([])
  const theme = store<EmbeddingTheme | undefined>(undefined)
  let placed: {items: readonly EmbeddingAnnotation[]; projection: string | undefined; annotations: readonly TargetAnnotation[]} | undefined
  const annotations: EmbeddingStore<readonly TargetAnnotation[]> = {
    get() {
      const items = raw.get()
      const projection = view.projection()?.id
      if (placed?.items !== items || placed.projection !== projection) {
        placed = {items, projection, annotations: placedAnnotations(items, projection)}
      }
      return placed.annotations
    },
    subscribe: raw.subscribe,
  }
  const parent = win.parent
  const framed = parent !== win

  const post = (origin: string, message: ArtifactMessage) => {
    // An embedder with an opaque origin (itself sandboxed) can only be reached with '*'; nothing sent is sensitive.
    parent.postMessage(envelope(message), origin === 'null' ? '*' : origin)
  }
  const projectionId = () => view.projection()?.id
  // The running tracker's way to send the selection again, for a `ready` answering a repeated hello.
  let replaySelection: (() => void) | undefined

  const actor = createActor(connectionMachine, {
    state: {kind: 'inert', presenting: false},
    effects: {
      ready({origin}: ConnectionEffect) {
        const projection = view.projection()
        if (!projection) return
        post(origin, {
          type: 'ready',
          capabilities: [...embeddingCapabilities],
          projection: {id: projection.id, title: projection.title},
          revisions: view.revisions?.() ?? {},
        })
        // A first `ready` is followed by the tracker that starts with it; a later one, by the selection as it is now.
        replaySelection?.()
      },
    },
    activities: {
      watch(_activity: Extract<ConnectionActivity, {type: 'watch'}>, {send}) {
        let presenting: boolean | undefined
        const check = () => {
          const shown = view.controller() !== null && view.projection() !== undefined
          if (shown === presenting) return
          presenting = shown
          send({type: shown ? 'presented' : 'withdrawn'})
        }
        const stop = view.subscribe(check)
        check()
        return stop
      },
      track({origin}: Extract<ConnectionActivity, {type: 'track'}>) {
        let last = ''
        let frame = 0
        const update = () => {
          frame = 0
          const message = selectionMessage(view.controller(), projectionId())
          const key = JSON.stringify(message)
          if (key === last) return
          last = key
          post(origin, message)
        }
        replaySelection = () => {
          last = ''
          update()
        }
        const schedule = () => {
          if (!frame) frame = win.requestAnimationFrame(update)
        }
        const stop = view.subscribe(schedule)
        win.addEventListener('scroll', schedule, {capture: true, passive: true})
        win.addEventListener('resize', schedule)
        update()
        return () => {
          replaySelection = undefined
          if (frame) win.cancelAnimationFrame(frame)
          stop()
          win.removeEventListener('scroll', schedule, {capture: true})
          win.removeEventListener('resize', schedule)
        }
      },
    },
  })

  const openOrigin = () => {
    const state = actor.getState()
    return state.kind === 'open' ? state.origin : undefined
  }

  const handle = (message: EmbedderMessage, origin: string) => {
    if (message.type === 'hello') {
      actor.send({type: 'hello', origin})
      return
    }
    // Everything else needs a hello first.
    if (actor.getState().kind === 'inert') return
    if (message.type === 'annotations') {
      raw.set(message.items)
      return
    }
    if (message.type === 'theme') {
      let asked: EmbeddingTheme | undefined
      if (message.colors) asked = embeddingThemeColors(message.colorMode, message.colors)
      else {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the bridge still takes `tokens` until its removal (#1956).
        asked = embeddingTheme(message.colorMode, message.tokens)
      }
      if (asked) theme.set(asked)
      return
    }
    const answerTo = openOrigin()
    const controller = view.controller()
    if (answerTo === undefined || !controller) return
    const id = message.id === undefined ? {} : {id: message.id}
    if (message.type === 'focus') {
      const status = anchorStatus(message.anchor, controller, projectionId())
      const decoded = status.present ? decodeAnchor(message.anchor) : undefined
      if (decoded) controller.selectTarget(decoded.target)
      post(answerTo, {type: 'anchorStatus', ...id, items: [status]})
      return
    }
    const statuses = message.anchors.map(anchor => anchorStatus(anchor, controller, projectionId()))
    void withDigests(statuses, view.digests).then(items => {
      if (openOrigin() === answerTo) post(answerTo, {type: 'anchorStatus', ...id, items})
    })
  }

  let windowStart = 0
  let taken = 0
  const receive = (event: MessageEvent) => {
    // Only the page that frames the artifact speaks to it; a message from anywhere else (a frame of its own, another
    // window) is ignored before it is read.
    if (event.source !== parent) return
    const at = now()
    if (at - windowStart >= inboundWindowMs) {
      windowStart = at
      taken = 0
    }
    if (++taken > inboundMessagesMax) return
    const message = parseEmbedderMessage(event.data)
    if (message) handle(message, event.origin)
  }

  if (framed) {
    win.addEventListener('message', receive)
    actor.start()
  }
  return {
    annotations,
    theme,
    annotationActivated(activation) {
      const origin = openOrigin()
      const projection = projectionId()
      if (origin === undefined || projection === undefined) return
      const anchors = [...new Set(activation.annotations.flatMap(item => outboundAnchor(projection, item.target) ?? []))].slice(
        0,
        selectionAnchorsMax,
      )
      const anchor = anchors[0]
      if (anchor !== undefined) post(origin, {type: 'annotationActivate', anchor, anchors})
    },
    dispose() {
      if (!framed) return
      win.removeEventListener('message', receive)
      actor.stop()
    },
  }
}
