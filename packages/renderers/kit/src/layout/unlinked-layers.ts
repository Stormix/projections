// The layers cards with no relationships take when nothing else is laid out: a grid's, or a reference layout's.
import {layerGap, rootPadding} from './placement.js'
import type {ElkInput} from './elk-input.js'
import type {Axes, Span} from './unlinked.js'

type Sizes = ReadonlyMap<string, {width: number; height: number}>

/**
 * The layers of a grid of `ids` with nothing else (see `gridPlace`, which puts the card at each index in layer index
 * modulo `layers`): each as deep as its own deepest card and `layerGap` after the one before, so a layer of shallow
 * cards after deep ones (in a comparison, cards with fewer changes after cards with many) leaves no empty band.
 */
export function gridLayers(ids: readonly string[], sizes: Sizes, layers: number, depth: Axes['depth']): Span[] {
  const deepest = Array.from({length: layers}, (_, layer) =>
    Math.max(0, ...ids.flatMap((id, index) => (index % layers === layer ? [sizes.get(id)?.[depth] ?? 0] : []))),
  )
  let start = rootPadding
  return deepest.map(layer => {
    const slot = {start, end: start + layer}
    start += layer + layerGap
    return slot
  })
}

/**
 * The spans along the flow that `input`'s cards with no relationships took in the reference layout their hints come
 * from: each hint the middle of a card of its `hintSizes` size there (or of `sizes`, its own). A layout with nothing
 * else laid out takes its layers from them, so a grid whose rows each kept their own depth (see `gridLayers`) keeps
 * them in a layout hinted by it (a transition's step, a held pane), and each card finds its row where it was.
 */
export function hintedSpans({unlinked, hints, hintSizes}: ElkInput, sizes: Sizes, {flow, depth}: Axes): Span[] {
  return [...unlinked].flatMap(id => {
    const hint = hints.get(id),
      size = hintSizes.get(id) ?? sizes.get(id)
    return hint && size ? [{start: hint[flow] - size[depth] / 2, end: hint[flow] + size[depth] / 2}] : []
  })
}

/** `spans` in order along the flow, those that overlap merged into one layer. */
export function mergedLayers(spans: readonly Span[]): Span[] {
  const layers: Span[] = []
  for (const extent of spans.toSorted((a, b) => a.start - b.start || a.end - b.end)) {
    const layer = layers.at(-1)
    if (layer && extent.start < layer.end) layer.end = Math.max(layer.end, extent.end)
    else layers.push({...extent})
  }
  return layers
}
