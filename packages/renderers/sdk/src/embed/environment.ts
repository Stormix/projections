// What a nested renderer's `init` becomes when its host sends a newer environment (`embedRenderer`).
import type {InitPayload, RendererCapabilities, RendererEnvironment} from '../protocol.js'

/**
 * `init` with a newer environment, or as it is without one. The environment replaces the earlier one: what it omits of
 * the view's flags (`pane`, `medium`, `selectable`) returns to its default, a single live and selectable view, rather
 * than keeping the earlier `init`'s, one without catalogs (`messages`) leaves none, and only `sizing` stays unless it
 * says.
 */
export function withEnvironment(init: InitPayload, environment: RendererEnvironment | undefined): InitPayload {
  if (!environment) return init
  const {pane: _pane, medium: _medium, selectable: _selectable, messages: _messages, ...rest} = init
  return {...rest, ...environment, sizing: environment.sizing ?? init.sizing ?? 'fill'}
}

/** The environment to apply once a capability-based `init` exists: the latest, keeping an earlier one's `sizing`. */
export function queuedEnvironment(queued: RendererEnvironment | undefined, environment: RendererEnvironment): RendererEnvironment {
  const sizing = environment.sizing ?? queued?.sizing
  return sizing === undefined ? environment : {...environment, sizing}
}

/**
 * What a nested renderer opens with once it is ready: the `init` it has (given, or from a `setInit` before ready), else
 * what `choose` picks for its capabilities, with the environment queued for it.
 */
export function readyInit(
  init: InitPayload | undefined,
  choose: InitPayload | ((capabilities: RendererCapabilities) => InitPayload),
  capabilities: RendererCapabilities,
  queued: RendererEnvironment | undefined,
): InitPayload | undefined {
  if (init || typeof choose !== 'function') return init
  return withEnvironment({sizing: 'fill', ...choose(capabilities)}, queued)
}
