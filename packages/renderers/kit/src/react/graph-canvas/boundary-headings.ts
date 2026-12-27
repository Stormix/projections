// The canvas's boundary headings (`GroupLabels`): the width each needs on its line, which its boundary is laid out at
// least as wide as (`GraphTransitionOptions.headings`), so a long name never runs past the boundary's outline.
import type {Entity} from '@githubnext/projections-schemas'
import type {ComparisonModel} from '../../model.js'
import {cardIconRoom, hasIcon} from '../../card-icons.js'
import {cardTextWidth, entityKindLine, type KindLineText} from '../../card-text.js'
import {cardLabelRuns, labelRunsWidth} from '../../label-runs.js'
import {groupCard} from '../../constants/react.js'
import type {GraphCanvasProps} from './props.js'

/** What the headings are read from: the canvas's kind lines, kind words, label fonts and icons. */
type HeadingText = Pick<GraphCanvasProps, 'kindLine' | 'kindLabel' | 'labelRuns' | 'prose' | 'icon'>

/**
 * The width of a heading's kind as `groupHeading` draws it: a kind the renderer gives, or one that reads as code, is its
 * whole text (in mono for code) and a space; a plain kind is `Kind: ` in the label's font.
 */
function kindWidth(given: KindLineText | undefined, kind: KindLineText, textScale: number): number {
  if (given === undefined && !kind.identifier) return cardTextWidth(`${kind.text}: `, 'label', textScale)
  const style = kind.identifier ? 'mono' : 'label'
  return cardTextWidth(kind.text, style, textScale) + cardTextWidth(' ', 'label', textScale)
}

/**
 * The boundary heading width rule: the width, in card units, a boundary needs to hold its heading on one line between
 * its insets (`groupCard.inset`): its icon's room, its kind whole (as a diff draws it) and its label in each run's font.
 */
export function boundaryHeadingWidth(entity: Entity, icon: boolean, text: HeadingText, textScale: number): number {
  const given = text.kindLine?.(entity)
  const kind = given ?? entityKindLine(entity.kind, text.kindLabel?.(entity.kind))
  const label = labelRunsWidth(cardLabelRuns(text)(entity), textScale)
  return 2 * groupCard.inset + (icon ? cardIconRoom : 0) + kindWidth(given, kind, textScale) + label
}

/**
 * Each row's boundary heading width (`boundaryHeadingWidth`), by its ID: the wider of its revisions', so a boundary
 * renamed in a comparison holds either name. Only the rows the layout makes boundaries read it.
 */
export function boundaryHeadingWidths(model: ComparisonModel, text: HeadingText, textScale: number): ReadonlyMap<string, number> {
  const widths = new Map<string, number>()
  for (const row of model.entities) {
    const icon = hasIcon(row, text.icon)
    const revisions = [row.before, row.after].filter(entity => entity !== undefined)
    widths.set(row.id, Math.max(...revisions.map(entity => boundaryHeadingWidth(entity, icon, text, textScale))))
  }
  return widths
}
