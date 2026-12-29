// What every drawn part of a laid-out graph reads: its props, accessible names, change marks and focus.
import type {CSSProperties} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {type StatusPart, type ChangeClassification, describeChange, statusLine} from '../../emphasis.js'
import type {GraphTransition, TransitionEdge, TransitionNode} from '../../graph-transition.js'
import {changeMark} from '../../diff/model.js'
import type {DiffCardText} from '../../diff-card/metrics.js'
import type {FieldLine} from '../../diff/lines.js'
import {fieldLineWords} from '../../diff/line-words.js'
import {formatKitMessage, kitMessages, type KitMessages} from '../../messages.js'
import {inKitWords} from '../messages.js'
import type {KindLineText} from '../../card-text.js'
import type {GraphCanvasProps} from './props.js'
import {badgeText} from '../../graph-canvas/badges.js'
import type {MeasuredSection} from './card-growth.js'
import type {GraphCap} from '../../graph-canvas/cap.js'
import {showsAfter} from '@githubnext/projections-renderer-sdk/crossover'
import {revisionMix} from './revision-mix.js'

export type LaidOutGraphProps = GraphCanvasProps & {
  transition: GraphTransition
  orientation: 'vertical' | 'horizontal'
  /** What the graph lays out of the rows it presents, and what it leaves out (see `graphCap`). */
  cap: GraphCap
  fields: ReadonlyMap<string, readonly FieldLine[]> | undefined
  cards: ReadonlyMap<string, DiffCardText> | undefined
  textScale: number
  /** How much each card grows for its badge rows (see `GraphCanvasProps.badges`). */
  badgeGrowth: ReadonlyMap<string, number> | undefined
  sections?: ReadonlyMap<string, MeasuredSection> | undefined
  /** How much each card grows for its subtitle (see `GraphCanvasProps.subtitle`). */
  subtitleGrowth: ReadonlyMap<string, number> | undefined
  /** The lines each card's fitting status takes outside the diff, where more than one (see `statusLineCounts`). */
  statusLines?: ReadonlyMap<string, number> | undefined
  /**
   * Whether `transition` is the layout of earlier props, drawn while the current ones are laid out: a new scope, say,
   * whose items the layout may not place yet. The view keeps the focus it opened on until its own layout arrives.
   */
  stale?: boolean
  /**
   * Whether the canvas is laying out props newer than the drawing's (a new scope, say): the graph is marked busy
   * (`aria-busy`) until their layout is drawn.
   */
  busy?: boolean
}

export interface Drawing {
  props: LaidOutGraphProps
  /** Whether this is diff mode's static frame. */
  diff: boolean
  /** How far a change border is inset into its card (see `emphasisInset`). */
  inset: number
  /** A plain card's border width, `--stroke`, in layout units. */
  stroke: number
  kindOf: (entity: Entity) => KindLineText | undefined
  statusOf: (node: TransitionNode) => StatusPart[] | undefined
  /** A card's or boundary's accessible name. */
  label: (node: TransitionNode, entity: Entity) => string
  /** A change's mark: its emphasis in every mode, and its status in the diff. */
  mark: (change: ChangeClassification | TransitionNode, emphasis: number) => object
  /** Selects `id` on Enter or Space. */
  select: (id: string) => (event: {key: string; preventDefault: () => void}) => void
  /** The kit's words, as the renderer words them, for accessible names. */
  messages: KitMessages
  /** Whether a row recedes behind the focus. */
  receded: (id: string) => boolean
  /**
   * Whether items can be selected (`RendererEnvironment.selectable`). Where they can't, an item that only selects is
   * an image, not a control; one with its own action (a synthetic card's) stays a control.
   */
  selectable: boolean
}

export function drawing(
  props: LaidOutGraphProps,
  diff: boolean,
  inset: number,
  stroke = 1,
  selectable = true,
  messages: KitMessages = kitMessages,
): Drawing {
  const {onSelect, comparing} = props
  const kindOf = (entity: Entity) => props.kindLine?.(entity)
  const statusOf = (node: TransitionNode) => props.describeStatus?.(node)
  // The comparison's own status word, then a domain's wording of it, for assistive technology: "Modified, Replace".
  const describe = (node: TransitionNode): string[] => {
    // A card holding changes (`holdsChanges`) isn't changed itself: its own word is unchanged, then what it holds.
    const generic = describeChange(props.holdsChanges?.(node.id) ? {...node, status: 'unchanged', renamed: false} : node, messages)
    const parts = statusOf(node)
    // A status the kit worded says the renderer's word for it, as the card's drawn status does (`inKitWords`).
    const worded = parts && statusLine(inKitWords(parts, messages), messages)?.label
    if (worded?.startsWith(`${generic} · `)) return [worded]
    return worded && worded !== generic ? [generic, worded] : [generic]
  }
  // Spoken, never drawn: no isolates.
  const spoken = {isolate: false}
  const label = (node: TransitionNode, entity: Entity) => {
    const kind = kindOf(entity)?.text ?? ''
    const before = node.before?.label
    const renamed = diff && before !== undefined && node.after && before !== node.after.label
    const was = renamed ? [formatKitMessage('graph.was', {label: before}, messages, spoken)] : []
    const lines = props.fields?.get(node.id) ?? []
    const facts = [props.subtitle?.(entity), props.accent?.(entity)?.label, ...(props.badges?.(entity) ?? []).map(badgeText)].filter(
      Boolean,
    )
    const section = props.sections?.get(node.id)
    const after = diff || !node.before || (node.after && showsAfter(revisionMix(node, props.progress)))
    const content = after ? section?.after : section?.before
    for (const line of content?.lines ?? []) {
      if (line.icon) facts.push(line.label)
      if (line.discs) facts.push(...line.discs.map(disc => [disc.mark, disc.name].filter(Boolean).join(' ')))
      else facts.push(line.details ?? [line.mark, line.whole].filter(Boolean).join(' '))
    }
    const action = selectable ? 'inspect' : 'none'
    const name = formatKitMessage('graph.card', {action, kind, label: entity.label}, messages, spoken)
    const changes = comparing ? [...describe(node), ...was, ...lines.map(line => fieldLineWords(line, messages))] : []
    const clauses = [name, ...facts.filter((fact): fact is string => fact !== undefined && fact !== ''), ...changes]
    return formatKitMessage('graph.clauses', {clauses}, messages, spoken)
  }
  const focus = props.focus
  const receded = (id: string) => Boolean(focus && !focus.ids.has(id))
  const select = (id: string) => (event: {key: string; preventDefault: () => void}) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onSelect(id)
    }
  }
  // Its emphasis in every mode, so what fades with a card (its chips) fades in a transition as in the diff; its change
  // mark in the diff alone.
  const mark = (change: ChangeClassification | TransitionNode, emphasis: number) => ({
    ...(diff ? changeMark(change) : {}),
    style: {'--emphasis': emphasis} as CSSProperties,
  })
  return {props, diff, inset, stroke, kindOf, statusOf, label, mark, select, receded, selectable, messages}
}

/** A relationship's change in its accessible name, as clauses: which endpoints a rewired one's route has. */
export function edgeDescription(edge: TransitionEdge, messages: KitMessages = kitMessages): string[] {
  const change = describeChange(edge, messages)
  if (edge.part === undefined) return [change]
  else return [change, messages[edge.part === 'before' ? 'graph.old-endpoints' : 'graph.new-endpoints']]
}

/** A relationship's accessible name: `Inspect relationship` and its `name` when it is a `control`, then its change. */
export function relationshipSpokenName(name: string, control: boolean, change: readonly string[], messages: KitMessages): string {
  const spoken = {isolate: false}
  const named = formatKitMessage('graph.relationship', {action: control ? 'inspect' : 'none', name}, messages, spoken)
  return formatKitMessage('graph.clauses', {clauses: [named, ...change]}, messages, spoken)
}
