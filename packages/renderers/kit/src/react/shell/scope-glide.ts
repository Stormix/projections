// The shell's glide across a change of scope: the page measured as the host's new scope arrives, then moved, once the
// renderer draws it, from where each block was to where it is (`captureGlide`, `playGlide`).
import {createContext, use, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, type RefObject} from 'react'
import type {RendererClient} from '@githubnext/projections-renderer-sdk/client'
import {captureGlide, playGlide, stopGlide, type GlideCapture} from '../scope-glide.js'
import {usePainted} from '../painted.js'

/**
 * Subscribes to the host's switches between Changes and All as they arrive, before the renderer draws the new scope:
 * each listener is called with the page as the old scope drew it still on screen. Returns the unsubscribe.
 */
export type ScopeSwitchSubscriber = (listener: () => void) => () => void

/** The shell's scope switch announcements (`useScopeGlide`); absent outside a kit renderer. */
export const ScopeSwitchContext = createContext<ScopeSwitchSubscriber | undefined>(undefined)

/** Takes whether a part of the picture is still drawing the new scope (`useScopeLanding`). */
export type ScopeLandingReporter = (part: string, pending: boolean) => void

/** The shell's reporter of parts still drawing a new scope; absent outside a kit renderer. */
export const ScopeLandingContext = createContext<ScopeLandingReporter | undefined>(undefined)

/**
 * Glides the page under `root` from the view the old scope drew to the one the new scope draws, whenever the host
 * switches between Changes and All (`scope` given or not): it measures the page as the host's filter arrives, before the renderer
 * draws anything of the new scope, and starts the glide before the new scope is first painted, once no part of
 * the picture is still drawing it (`useScopeLanding`). Under reduced motion (`environment`, the host's) the new scope lands at once.
 * So does one that arrives before the renderer's view (`opened`, not the shell's placeholder for it) is first painted.
 * It also announces each switch as it arrives (`subscribeSwitch`, for `ScopeSwitchContext`).
 */
export function useScopeGlide(
  root: RefObject<HTMLElement | null>,
  client: RendererClient | undefined,
  scope: unknown,
  environment: {reducedMotion: boolean} | undefined,
  opened: boolean,
): {reportLanding: ScopeLandingReporter; subscribeSwitch: ScopeSwitchSubscriber} {
  const scoped = scope !== undefined
  const reducedMotion = environment?.reducedMotion === true
  const shown = useRef(scoped)
  const motion = useRef(!reducedMotion)
  // The page as the old scope drew it, from the filter's arrival until the new scope is drawn, then until it lands.
  const captured = useRef<GlideCapture>(undefined)
  const waiting = useRef<GlideCapture>(undefined)
  const pending = useRef(new Set<string>())
  // A scope that arrives before the view is first painted (replayed after the host's first message) lands at once: a
  // frame that painted only the placeholder drawn while the view loads showed no scope to move from.
  const painted = usePainted(opened)
  useLayoutEffect(() => {
    motion.current = !reducedMotion
    if (!reducedMotion) return
    // Reduced motion from now: what was measured lands at once, and a glide under way stops where the view puts it.
    captured.current = undefined
    waiting.current = undefined
    if (root.current) stopGlide(root.current)
  }, [reducedMotion, root])
  const switchListeners = useRef(new Set<() => void>())
  useEffect(
    () =>
      client?.subscribe(message => {
        if (message.type !== 'filter' || message.changesOnly === shown.current) return
        // A scope that arrives before the view is first painted is no switch anyone saw: nothing to keep or move.
        if (!painted.current) return
        for (const listener of switchListeners.current) listener()
        if (!motion.current || !root.current) return
        captured.current = captureGlide(root.current)
      }),
    [client, root, painted],
  )
  const subscribeSwitch = useCallback<ScopeSwitchSubscriber>(listener => {
    switchListeners.current.add(listener)
    return () => {
      switchListeners.current.delete(listener)
    }
  }, [])
  const play = useCallback(() => {
    const capture = waiting.current
    if (!capture || pending.current.size || !root.current) return
    waiting.current = undefined
    if (!motion.current) return
    // Now, in the commit that draws the new scope, before it is painted: a frame later, one frame would show the new
    // view at rest before the glide drew it back where it was.
    playGlide(root.current, capture)
  }, [root])
  useLayoutEffect(() => {
    if (shown.current === scoped) return
    shown.current = scoped
    waiting.current = captured.current
    captured.current = undefined
    play()
  }, [scoped, play])
  const reportLanding = useMemo<ScopeLandingReporter>(
    () => (part, busy) => {
      if (busy) {
        pending.current.add(part)
        return
      }
      // Once every part this commit draws has said whether it is still drawing (layout effects, children first, run
      // before the microtask), and still before the paint: one part done while a sibling starts waits for it.
      if (pending.current.delete(part)) queueMicrotask(play)
    },
    [play],
  )
  return {reportLanding, subscribeSwitch}
}

/**
 * Tells the shell this part of the picture is still drawing the scope the host switched to (`pending`), as while its
 * layout of the new scope is computed in the background: the page's glide to the new scope waits until it has drawn it,
 * so the glide starts from the old view and ends on the new one rather than on the old one drawn again. A renderer
 * whose new scope is drawn in the render the switch makes needs none.
 */
export function useScopeLanding(pending: boolean): void {
  const report = use(ScopeLandingContext)
  const part = useId()
  useLayoutEffect(() => {
    report?.(part, pending)
  }, [report, part, pending])
  useLayoutEffect(() => () => report?.(part, false), [report, part])
}
