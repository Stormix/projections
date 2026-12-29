// Folds of mass changes for a renderer that lays out its own model: a dozen or more sibling items removed (or added)
// together drawn as one card that counts them and opens in place (`foldMassChanges`).
import {useCallback, useMemo, useState} from 'react'
import type {RendererFocus} from '@githubnext/projections-renderer-sdk/protocol'
import {foldMassChanges, foldMassSteps, type MassFold, type MassFoldOptions} from '../mass-fold.js'
import type {ComparisonModel} from '../model.js'
import type {EmphasisOf} from '../emphasis.js'
import {useKindNoun} from './kind-nouns.js'
import {useKitMessages} from './messages.js'
import type {RendererProps} from './shell/props.js'

const none: ReadonlySet<string> = new Set()
const noFolds: ReadonlyMap<string, never> = new Map<string, never>()

/** A renderer's props with its mass changes folded (`useMassFolds`), and the folds. */
export type MassFolding<P> = FoldedProps<P, MassFold>

/** A renderer's props with folds drawn (`useMassFolds`, and the graph canvas's groups of identical changes), and the folds. */
export interface FoldedProps<P, F> {
  /**
   * The props to draw: `model` and `schedule` with each fold's card and links in place of what they stand for, a
   * card's or link's emphasis the most of what it stands for, the host's selection and focus of a folded item moved
   * onto its card, and `onSelect` of a fold's card, or of a link drawn for it, opening or closing the fold. The props
   * passed, when nothing folds.
   */
  props: P
  /** Each fold, by its card's ID; empty when nothing folds. */
  folds: ReadonlyMap<string, F>
  /** The card or link drawn for an item: the fold's, while it hides the item, else the item itself. */
  drawnFor: (id: string) => string
  /** The fold a card, or a link drawn for one, opens or closes. */
  foldOf: (id: string) => string | undefined
  /** Opens a fold, or closes an open one. */
  toggle: (id: string) => void
  /**
   * The items a closed fold's card presents (for its `data-entity-aliases`, the SDK's `entityAliasesAttribute`), so the
   * host's selection, hover and filter of one find the card; undefined for an open fold or any other item.
   */
  aliases: (id: string) => readonly string[] | undefined
}

/**
 * Folds a renderer's mass changes (`foldMassChanges`) as the graph canvas and card grid do, for a renderer that lays out
 * its own model: draw `props` and give each fold's card (an entity row whose ID `isMassFold`) its label, its status's
 * style, `data-entity-aliases` from `aliases` and `data-fold`, and activate it with `onSelect` (or `toggle`). The cards
 * are labeled with the definition's plural noun for their kind, as the summary bar counts it. What the person opened
 * stays open while the same `document` is shown (by default the Changes scope's `all`, else `model`), the Changes
 * scope's views of it included. `options.byNeighbours: false` folds top-level items that share one namespace, such as a
 * database schema's tables, by status and kind alone (`MassFoldOptions.byNeighbours`). A single revision folds nothing.
 */
export function useMassFolds<
  P extends Pick<RendererProps, 'model' | 'schedule' | 'emphasis' | 'selectedId' | 'focusRequest' | 'onSelect' | 'comparing' | 'scope'>,
>(
  props: P,
  document: unknown = props.scope?.all ?? props.model,
  {byNeighbours = true}: Pick<MassFoldOptions, 'byNeighbours'> = {},
): MassFolding<P> {
  const noun = useKindNoun()
  const messages = useKitMessages()
  const {model, comparing} = props
  const fold = useCallback(
    (open: ReadonlySet<string>) => (comparing ? foldMassChanges(model, {open, noun, messages, byNeighbours}) : undefined),
    [comparing, model, noun, messages, byNeighbours],
  )
  return useFolds(props, document, fold)
}

/** A model with folds drawn: what `foldMassChanges` and `foldIdenticalChanges` return. */
export interface Folds<F> {
  model: ComparisonModel
  folds: ReadonlyMap<string, F>
  folded: ReadonlyMap<string, string>
  stands: ReadonlyMap<string, readonly string[]>
}

/**
 * Draws `props` with the folds `foldsFor` makes, given the folds the person opened: each fold's card and links in place of
 * what they stand for, a card's or link's emphasis the most of what it stands for, the host's selection and focus of a
 * folded item moved onto its card, and `onSelect` of a fold's card, or of a link drawn for it, opening or closing the
 * fold. What the person opened stays open while the same `document` is shown. Pass a stable `foldsFor` (`useCallback`).
 */
export function useFolds<
  P extends Pick<RendererProps, 'model' | 'schedule' | 'emphasis' | 'selectedId' | 'focusRequest' | 'onSelect'>,
  F extends {open: boolean; presents: readonly string[]},
>(props: P, document: unknown, foldsFor: (open: ReadonlySet<string>) => Folds<F> | undefined): FoldedProps<P, F> {
  const {model} = props
  const [opened, setOpened] = useState<{document: unknown; ids: ReadonlySet<string>}>({document, ids: none})
  const open = opened.document === document ? opened.ids : none
  const folding = useMemo(() => foldsFor(open), [foldsFor, open])
  const toggle = useCallback(
    (id: string) =>
      setOpened(previous => {
        const ids = new Set(previous.document === document ? previous.ids : none)
        if (ids.has(id)) ids.delete(id)
        else ids.add(id)
        return {document, ids}
      }),
    [document],
  )
  const folds: Folds<F> | undefined = folding !== undefined && folding.folds.size > 0 ? folding : undefined
  const drawnFor = useCallback((id: string) => folds?.folded.get(id) ?? id, [folds])
  const schedule = useMemo(() => (folds ? foldMassSteps(props.schedule, folds) : props.schedule), [folds, props.schedule])
  const request = props.focusRequest
  const focusRequest = useMemo<RendererFocus | undefined>(
    () => (request?.id === undefined ? request : {...request, id: drawnFor(request.id)}),
    [request, drawnFor],
  )
  // The fold a card or link opens: a link drawn for folded relationships opens the fold at its end.
  const opens = useMemo(() => {
    const found = new Map<string, string>()
    if (!folds) return found
    for (const row of folds.model.relationships) {
      if (!folds.stands.has(row.id) || folds.folds.has(row.id)) continue
      const item = row.before ?? row.after
      if (!item) continue
      const fold = [item.from, item.to].find(end => folds.folds.has(end))
      if (fold !== undefined) found.set(row.id, fold)
    }
    for (const id of folds.folds.keys()) found.set(id, id)
    return found
  }, [folds])
  const foldOf = useCallback((id: string) => opens.get(id), [opens])
  const rows = useMemo(
    () => new Map<string, Parameters<EmphasisOf>[0]>([...model.entities, ...model.relationships].map(row => [row.id, row])),
    [model],
  )
  const aliases = useCallback(
    (id: string) => {
      const fold = folds?.folds.get(id)
      return fold && !fold.open ? fold.presents : undefined
    },
    [folds],
  )
  const folded = useMemo((): P => {
    if (!folds) return props
    const {onSelect} = props
    const emphasis: EmphasisOf = (change, id = change.id) => {
      const standing = id === undefined ? undefined : folds.stands.get(id)
      if (!standing) return props.emphasis(change, id)
      return Math.max(0, ...standing.map(row => props.emphasis(rows.get(row) ?? change, row)))
    }
    return {
      ...props,
      model: folds.model,
      schedule,
      emphasis,
      selectedId: props.selectedId === null ? null : drawnFor(props.selectedId),
      focusRequest,
      onSelect: (id: string | null) => {
        const fold = id === null ? undefined : opens.get(id)
        if (fold === undefined) onSelect(id)
        else toggle(fold)
      },
    }
  }, [folds, props, schedule, rows, drawnFor, focusRequest, opens, toggle])
  return {props: folded, folds: folds?.folds ?? noFolds, drawnFor, foldOf, toggle, aliases}
}
