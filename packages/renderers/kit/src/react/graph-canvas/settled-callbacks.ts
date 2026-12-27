// The graph canvas's callbacks held by what they return: a renderer may pass a new function on every render.
import {useState} from 'react'
import {presentationFields, type Entity, type Relationship} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {ComparisonModel} from '../../model.js'
import type {TransitionNode} from '../../graph-transition.js'
import type {GraphCanvasProps} from './props.js'
import {isMassFold} from '../../mass-fold.js'
import {isIdenticalGroup} from '../../change-groups/model.js'

/** A row as the node a renderer's `describeStatus` reads: its change, wherever it is drawn. */
export function statusNode(row: EntityChange<Entity>): TransitionNode {
  return {...row, x: 0, y: 0, width: 0, height: 0, group: false, opacity: 1, local: 1}
}

/** A row's items as drawn: each revision's that has it. */
const sides = <T>(row: EntityChange<T>): T[] => [row.before, row.after].filter(side => side !== undefined)

/** What a callback returns for every item the model draws, read the way the canvas reads it, given the canvas's props. */
type Probe<V> = (value: V, model: ComparisonModel, props: GraphCanvasProps) => unknown

/** Each entity revision's answer. */
const ofEntities: Probe<((entity: Entity) => unknown) | undefined> = (value, model) =>
  value && model.entities.map(row => sides(row).map(side => value(side)))

/** Each entity revision's kind's answer: `kindLabel` is asked of a card's kind. */
const ofKinds: Probe<((kind: string) => unknown) | undefined> = (value, model) =>
  value && model.entities.map(row => sides(row).map(side => value(side.kind)))

/** Each item ID's answer, entities and relationships: `synthetic` is asked of cards and links alike. */
const ofIds: Probe<((id: string) => unknown) | undefined> = (value, model) =>
  value && [...model.entities, ...model.relationships].map(row => value(row.id))

/** Each entity row ID's answer: `holdsChanges` and `aliases` are asked only of cards and boundaries. */
const ofEntityIds: Probe<((id: string) => unknown) | undefined> = (value, model) => value && model.entities.map(row => value(row.id))

/**
 * Each synthetic, folded or compact card's action, the only cards the canvas asks it of (`expanderRoom`, `EntityCard`,
 * `compactCards`), so a callback written for summary cards alone is never handed an ordinary one.
 */
const ofActions: Probe<GraphCanvasProps['syntheticAction']> = (value, model, props) =>
  value &&
  model.entities.map(row => {
    const asked = (props.synthetic?.(row.id) ?? false) || isMassFold(row.id) || isIdenticalGroup(row.id) || (props.compact?.(row) ?? false)
    return asked ? sides(row).map(side => value(side)) : undefined
  })

/** Each relationship revision's answer. */
const ofRelationships: Probe<((relationship: Relationship) => unknown) | undefined> = (value, model) =>
  value && model.relationships.map(row => sides(row).map(side => value(side)))

/** Each entity row's status, as the canvas asks it. */
const ofStatus: Probe<GraphCanvasProps['describeStatus']> = (value, model) => value && model.entities.map(row => value(statusNode(row)))

/** Each entity row's answer. */
const ofRows: Probe<((row: EntityChange<Entity>) => unknown) | undefined> = (value, model) => value && model.entities.map(row => value(row))

/** Each modified entity row's field changes: the canvas asks them of no other row, each with its presentation fields. */
const ofModified: Probe<GraphCanvasProps['changedFields']> = (value, model) => {
  if (value === undefined) return value
  const presentation = presentationFields({before: model.before, after: model.after})
  return model.entities.map(row => {
    if (row.status !== 'modified') return undefined
    const skipped = presentation.of('entities', row.before, row.after)
    return value(row, skipped.size ? {presentation: skipped} : {})
  })
}

/**
 * Each modified relationship row's field changes, or `false` for none drawn: the canvas asks them of no other row, each
 * with its presentation fields, as `relationshipFieldLines` gives them.
 */
const ofModifiedRelationships: Probe<GraphCanvasProps['changedRelationshipFields']> = (value, model) => {
  if (value === undefined || value === false) return value
  const presentation = presentationFields({before: model.before, after: model.after})
  return model.relationships.map(row => {
    if (row.status !== 'modified') return undefined
    const skipped = row.before && row.after ? presentation.of('relationships', row.before, row.after) : undefined
    return value(row, skipped ? {presentation: skipped} : {})
  })
}

/** A callback as last kept: the function, the model it answered for, and its key, its answers for every item. */
interface Held<V> {
  value: V
  model: ComparisonModel
  key: string
}

/**
 * `value` as it was last kept while it answers the same for every item of `model` (`probe`): a new function with the
 * same answers is the same callback. A model of its own answers anew, as a kept function may answer differently for
 * its items.
 */
function useSettled<V>(value: V, props: GraphCanvasProps, probe: Probe<V>): V {
  const {model} = props
  const [held, setHeld] = useState<Held<V>>()
  const current = held?.model === model ? held : undefined
  if (current?.value === value) return value
  const key = JSON.stringify([probe(value, model, props)])
  if (current?.key === key) return current.value
  setHeld({value, model, key})
  return value
}

/**
 * The canvas's props with each presentation callback, a pure function of an item that says how it is drawn, kept as it
 * was while what it returns for every item the model draws stays the same. A renderer may pass new functions on every
 * render, inline: the canvas sizes its cards and lays out again only when one returns something else, or the model
 * changes. Each is asked only of the items the canvas asks it of. The canvas draws with the callbacks as last passed,
 * so these settle only its sizes and layout. Event handlers (`onSelect`, `onOpen`) pass through as they are.
 */
export function useSettledCallbacks(props: GraphCanvasProps): GraphCanvasProps {
  return {
    ...props,
    detail: useSettled(props.detail, props, ofEntities),
    metrics: useSettled(props.metrics, props, ofEntities),
    prose: useSettled(props.prose, props, ofEntities),
    labelRuns: useSettled(props.labelRuns, props, ofEntities),
    method: useSettled(props.method, props, ofEntities),
    kindLine: useSettled(props.kindLine, props, ofEntities),
    kindLabel: useSettled(props.kindLabel, props, ofKinds),
    describeStatus: useSettled(props.describeStatus, props, ofStatus),
    badges: useSettled(props.badges, props, ofEntities),
    band: useSettled(props.band, props, ofEntities),
    subtitle: useSettled(props.subtitle, props, ofEntities),
    icon: useSettled(props.icon, props, ofEntities),
    accent: useSettled(props.accent, props, ofEntities),
    relationshipColor: useSettled(props.relationshipColor, props, ofRelationships),
    holdsChanges: useSettled(props.holdsChanges, props, ofEntityIds),
    aliases: useSettled(props.aliases, props, ofEntityIds),
    synthetic: useSettled(props.synthetic, props, ofIds),
    syntheticAction: useSettled(props.syntheticAction, props, ofActions),
    compact: useSettled(props.compact, props, ofRows),
    changedFields: useSettled(props.changedFields, props, ofModified),
    changedRelationshipFields: useSettled(props.changedRelationshipFields, props, ofModifiedRelationships),
  }
}
