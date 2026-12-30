import type {
  AnnotationMark,
  FilterPayload,
  HostMessage,
  InitPayload,
  RendererCapabilities,
  RendererOptions,
} from '@githubnext/projections-renderer-sdk/protocol'

/** A `select` message: an item, and a property of it when `path` is set. */
export const selectMessage = (id: string | null, path: string | undefined): HostMessage => ({
  type: 'select',
  id,
  ...(path === undefined ? {} : {path}),
})

/** What the host set for a renderer, kept so a renderer that becomes ready later gets it too. */
export interface FrameState {
  init: InitPayload
  /** The init's generation, which the renderer's `rendered` echoes. */
  generation: number
  options: RendererOptions
  selection: string | null
  selectionPath: string | undefined
  marks: AnnotationMark[]
  hovered: string | null
  filtering: FilterPayload | undefined
}

/** What every `init` says the host reads, after the payload, so an embedder's payload can't unset them. */
const hostFlags = {paintSize: true, extendedNouns: true} as const

/**
 * The `init` a renderer is sent: the comparison's change `context` only to a renderer that declares the `context`
 * capability, and its `groups` only to one that declares `groups`, as a renderer that checks comparisons against an
 * older schema rejects either. Every `init` says the host reads the size each paint was made at (`paintSize`) and
 * extended summary nouns (`extendedNouns`).
 */
export function initMessage(init: InitPayload, capabilities: RendererCapabilities | undefined, generation: number): HostMessage {
  if (init.mode !== 'comparison') return {type: 'init', generation, ...init, ...hostFlags}
  const withoutContext = !capabilities?.context && init.comparison.changes.some(change => change.context)
  const withoutGroups = !capabilities?.groups && init.comparison.groups !== undefined
  if (!withoutContext && !withoutGroups) return {type: 'init', generation, ...init, ...hostFlags}
  const {groups: _groups, ...comparison} = init.comparison
  const changes = withoutContext ? comparison.changes.map(({context: _context, ...change}) => change) : comparison.changes
  const groups = !withoutGroups && init.comparison.groups ? {groups: init.comparison.groups} : {}
  return {type: 'init', generation, ...init, ...hostFlags, comparison: {...comparison, changes, ...groups}}
}

/**
 * The annotation marks a renderer is sent, as its capabilities accept them: without their `shape` for one that doesn't
 * declare `annotationShapes` (an older renderer, whose strict parser would reject the whole message), which draws them
 * round as before.
 */
export function marksFor(marks: readonly AnnotationMark[], capabilities: RendererCapabilities): AnnotationMark[] {
  if (capabilities.annotationShapes) return [...marks]
  return marks.map(({shape: _shape, ...mark}) => mark)
}

/**
 * The messages that bring a renderer that just became ready up to date: the presented documents, then the state set
 * while it loaded that its capabilities accept.
 */
export function replay(state: FrameState, capabilities: RendererCapabilities): HostMessage[] {
  const messages: HostMessage[] = [initMessage(state.init, capabilities, state.generation)]
  if (Object.keys(state.options).length) messages.push({type: 'options', options: state.options})
  if (state.selection !== null) messages.push(selectMessage(state.selection, state.selectionPath))
  if (state.marks.length && capabilities.annotations) messages.push({type: 'annotations', items: marksFor(state.marks, capabilities)})
  if (state.hovered !== null && capabilities.hover) messages.push({type: 'hover', id: state.hovered})
  if (state.filtering && capabilities.filter) messages.push({type: 'filter', ...state.filtering})
  return messages
}
