// The graph canvas's neighbour groups: a card's unchanged neighbours that nothing else in the Changes scope needs, drawn
// as one card that counts them and opens in place (`connectingContext`, `ScopeView.groups`).
import {useEffect, useMemo, useRef, useState} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {GraphAnchor, GraphCanvasProps} from './props.js'
import {isNeighbourGroup} from '../../scope-neighbourhood.js'
import type {ComparisonModel} from '../../model.js'
import {formatKitMessage, kitWord, type KitMessages} from '../../messages.js'
import {useKitMessages} from '../messages.js'

/**
 * The canvas's props with the Changes scope's neighbour groups drawn as cards (`ScopeView.groups`): a group's card and
 * its link to its anchor are synthetic (they stand for no one item of the host's), its card is compact (one quiet line,
 * `GraphCanvasProps.compact`: an unchanged group has no status to show), named `Show 3 unchanged packages` or, open,
 * `Hide 3 unchanged packages`, and activating it, or its link, opens it
 * (`ScopeView.expand`) or folds it again (`ScopeView.collapse`), keeping the card where it was on screen while its
 * members fade in or out around it (`GraphAnchor`, until the renderer passes an anchor of its own). A group card fading
 * out of a view that no longer has it is still drawn as one, and activates nothing. Folding a group that hides the
 * selected item (one of its members, or a member's link) clears the selection: the item was drawn before the fold and
 * the model after it no longer has it. An item the fold leaves drawn, such as the group's anchor, stays selected.
 */
export function useNeighbourGroups(props: GraphCanvasProps): GraphCanvasProps {
  const scope = props.scope
  const groups = scope?.groups
  // The group card last activated, and the renderer's own anchor then: a newer one of the renderer's wins.
  const [activated, setActivated] = useState<{anchor: GraphAnchor; over: GraphAnchor | undefined}>()
  const anchor = activated && activated.over === props.anchor ? activated.anchor : props.anchor
  // The selection drawn when a group was folded, and the model then: cleared once the folded model no longer draws it.
  const folding = useRef<{id: string; model: ComparisonModel}>(undefined)
  const {model, selectedId, onSelect: select} = props
  const messages = useKitMessages()
  useEffect(() => {
    const fold = folding.current
    if (!fold || model === fold.model) return
    folding.current = undefined
    if (selectedId === fold.id && !draws(model, fold.id)) select(null)
  }, [model, selectedId, select])
  return useMemo(() => {
    // A group's card or link is drawn as one in any view, as it fades out of one that no longer has it (`isNeighbourGroup`);
    // only a group the scope has now opens.
    const groupOf = (id: string) => {
      const card = id.replace(/:link$/u, '')
      return groups?.has(card) ? card : undefined
    }
    const {synthetic, syntheticAction, compact, onSelect} = props
    return {
      ...props,
      ...(anchor ? {anchor} : {}),
      synthetic: (id: string) => isNeighbourGroup(id) || (synthetic?.(id) ?? false),
      syntheticAction: (entity: Entity) => {
        if (!isNeighbourGroup(entity.id)) return syntheticAction?.(entity)
        const open = entity.data?.open === true
        const label = open ? hideLabel(entity, messages) : formatKitMessage('fold.show', {label: kitWord(entity.label)}, messages)
        return {label, expanded: open}
      },
      compact: (row: EntityChange<Entity>) => isNeighbourGroup(row.id) || (compact?.(row) ?? false),
      onSelect: (id: string | null) => {
        if (id === null || !isNeighbourGroup(id)) {
          onSelect(id)
          return
        }
        const group = groupOf(id)
        if (!scope || group === undefined) return
        const open = props.model.entities.some(row => row.id === group && (row.after ?? row.before)?.data?.open === true)
        setActivated({anchor: {from: group, to: group}, over: props.anchor})
        if (!open) {
          scope.expand([group])
          return
        }
        const selected = props.selectedId
        if (selected !== null && draws(props.model, selected)) folding.current = {id: selected, model: props.model}
        scope.collapse([group])
      },
    }
  }, [props, scope, groups, anchor, messages])
}

/** Whether a model draws a row: one of its entities or relationships. */
function draws(model: ComparisonModel, id: string): boolean {
  return model.entities.some(row => row.id === id) || model.relationships.some(row => row.id === id)
}

/** What an open group's control says: its card's `data.hide`, worded whole when it was made, else `Hide` and its label. */
function hideLabel(entity: Entity, messages: KitMessages): string {
  const hide = entity.data?.hide
  if (typeof hide === 'string') return hide
  else return formatKitMessage('fold.hide', {label: kitWord(entity.label)}, messages)
}
