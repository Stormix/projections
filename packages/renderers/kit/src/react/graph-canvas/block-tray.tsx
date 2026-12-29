// A sibling block's tray: an inset well its cards sit in, which its shared relationships enter and leave, captioned
// with how many cards it holds and, while their changes are emphasized, how many of them each change touches: each
// count after its change's icon, never a text glyph (decision 0044).
import {useLayoutEffect, useRef, useState} from 'react'
import type {SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import {classifyChange, statusIcons, type ChangeClassification} from '../../emphasis.js'
import {formatKitMessage, type KitMessages} from '../../messages.js'
import type {TransitionBlock, TransitionNode} from '../../graph-transition.js'
import {blockPadding} from '../../layout/blocks.js'
import {displayed} from './cards.js'
import type {Drawing} from './drawing.js'
import {surfaceMark} from '../../surfaces.js'
import {countedAttribute, countOfAttribute, kindCountWords} from '../../counts.js'
import {useKindNoun} from '../kind-nouns.js'
import {useKitMessages} from '../messages.js'
import {captionBaseline, trayCountSpacing} from '../../constants/react.js'
import {isDrawn} from '../../policy/emphasis.js'
import {SvgIcon} from '../icons.js'
import {statusIconTop, svgIcon} from '../../svg-status.js'

const changeOrder: readonly Exclude<ChangeClassification, 'unchanged'>[] = ['added', 'removed', 'modified', 'renamed']

/** Cards of several kinds, as a tray counts them. */
const entities: SummaryNoun = {singular: 'entity', plural: 'entities'}

/**
 * How many cards of what: `11 tools` in their kind's declared words (`noun`), else that kind as written (`tool (11)`,
 * `count.kind`), or `6 entities` for cards of several kinds, in the kit's `messages`, each noun's form for the count.
 */
function countWords(
  members: readonly TransitionNode[],
  total: number,
  noun: (kind: string) => SummaryNoun | undefined,
  messages: KitMessages,
): string {
  const [kind, ...others] = new Set(members.map(node => displayed(node).kind))
  if (kind === undefined || others.length) return kindCountWords(total, '', entities, messages)
  else return kindCountWords(total, kind, noun(kind), messages)
}

export function BlockTray({block, nodes, drawing}: {block: TransitionBlock; nodes: ReadonlyMap<string, TransitionNode>; drawing: Drawing}) {
  const {props} = drawing
  const noun = useKindNoun()
  const messages = useKitMessages()
  const members = block.members.map(id => nodes.get(id)).filter(node => node !== undefined)
  if (!members.length) return null
  // The changes its cards show now, each counted once.
  const counts = new Map<Exclude<ChangeClassification, 'unchanged'>, number>()
  for (const node of members) {
    const change = classifyChange(node)
    if (change === 'unchanged' || !isDrawn(props.emphasis(node))) continue
    counts.set(change, (counts.get(change) ?? 0) + 1)
  }
  const changes = changeOrder.flatMap(change => {
    const count = counts.get(change)
    return count === undefined ? [] : [{change, count: count.toLocaleString(props.locale)}]
  })
  // It counts the cards it holds as drawn, so the caption never names one the frame doesn't draw.
  const words = countWords(members, members.length, noun, messages)
  const left = block.x - block.width / 2,
    top = block.y - block.height / 2
  const receded = members.every(node => drawing.receded(node.id))
  const spoken = {isolate: false}
  const description = changeOrder.flatMap(change => {
    const count = counts.get(change)
    return count === undefined ? [] : [formatKitMessage('graph.tray-change', {count, change}, drawing.messages, spoken)]
  })
  return (
    <g
      className={`graph-block${receded ? ' receded' : ''}`}
      data-graph-block={block.key}
      {...surfaceMark('group')}
      {...{[countedAttribute]: String(members.length), [countOfAttribute]: JSON.stringify(members.map(node => node.id))}}
      opacity={block.opacity}
      role="group"
      aria-label={formatKitMessage('graph.clauses', {clauses: [words, ...description]}, drawing.messages, spoken)}
    >
      <rect className="graph-block-tray" x={left} y={top} width={block.width} height={block.height} />
      <TrayCaption words={words} changes={changes} x={left + blockPadding.side} baseline={top + captionBaseline} />
    </g>
  )
}

/** One change a tray's caption counts: the change, and how many of its cards it touches, as the locale writes it. */
interface TrayChange {
  change: Exclude<ChangeClassification, 'unchanged'>
  count: string
}

/**
 * A tray's caption: its words, then each change's count, set after the words or the count before it far enough to draw
 * its change's icon in front of it (`trayCountSpacing`): the icon's ink 2 units from its count and 8 from what comes
 * before, as a summary bar's are. The icons are drawn where the caption as laid out puts each count
 * (`getStartPositionOfChar`).
 */
function TrayCaption({words, changes, x, baseline}: {words: string; changes: readonly TrayChange[]; x: number; baseline: number}) {
  const caption = useRef<SVGTextElement | null>(null)
  const [iconsAt, setIconsAt] = useState<readonly number[]>([])
  // The room a count keeps before it for its icon, and how far it is set after what comes before it.
  const room = trayCountSpacing.inkEnd + trayCountSpacing.markGap
  const before = trayCountSpacing.pairGap - trayCountSpacing.inkStart + room
  // Read after every layout, and kept when it reads the same: the caption's font is known only once it is drawn.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- no dependencies: it reads the caption this render committed
  useLayoutEffect(() => {
    const element = caption.current
    if (!element) return
    const at: number[] = []
    let index = words.length
    try {
      for (const {count} of changes) {
        at.push(element.getStartPositionOfChar(index).x - room)
        index += count.length
      }
    } catch {
      // Not laid out (an undrawn frame has no glyph positions): no icons until it is.
      return
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the caption as laid out is the input, read before paint
    setIconsAt(current => (current.join(' ') === at.join(' ') ? current : at))
  })
  return (
    <>
      <text ref={caption} className="graph-block-caption" x={x} y={baseline} aria-hidden="true">
        {words}
        {changes.map(({change, count}) => (
          <tspan key={change} className={`graph-block-change ${change}`} dx={before}>
            {count}
          </tspan>
        ))}
      </text>
      {changes.map(({change}, index) => {
        const at = iconsAt[index]
        return at === undefined ? null : (
          <g key={change} className="graph-block-change-icon" data-change-hue={change}>
            <SvgIcon name={statusIcons[change]} variant="bare" x={at} y={statusIconTop(baseline)} size={svgIcon} />
          </g>
        )
      })}
    </>
  )
}
