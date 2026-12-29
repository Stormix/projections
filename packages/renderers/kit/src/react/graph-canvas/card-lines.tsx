// A card's own text: its kind line with the detail at its right, then its label, each cut to fit.
import {Fragment} from 'react'
import {identifier, runsFormat, wholeText, type LabelRun} from '@githubnext/projections-renderer-sdk/presentation'
import type {Entity} from '@githubnext/projections-schemas'
import type {TransitionNode} from '../../graph-transition.js'
import {
  cardTextMetrics,
  cardWidthRange,
  cardTextWidth,
  contextLength,
  cutText,
  detailText,
  entityKindLine,
  kindNote,
  kindText,
  type KindLineText,
} from '../../card-text.js'
import {labelLinesSpan, methodLabel, methodLabelRunLines} from '../../card-method.js'
import {cardLabelRuns} from '../../label-runs.js'
import {runsText} from '../../run-slices.js'
import {cardIconRoom, hasIcon} from '../../card-icons.js'
import {metricLayout} from '../../card-metrics.js'
import {cardPresentation} from '../../graph-canvas/presented-facts.js'
import {KindLine} from './cards.js'
import type {Drawing} from './drawing.js'
import {MethodPill, withoutMethod} from './svg-http-method.js'
import {LabelLines, afterMethod, runsFont} from './card-label.js'
import {relabelRise, minimumKind, minimumNote} from '../../constants/react.js'
import {rollRounded, versionColumns, versionRollRuns, type VersionColumn} from '../../version-roll.js'
import {valueSwap} from './revision-mix.js'

/** The text of a label's lines, joined. */
const linesText = (lines: readonly (readonly LabelRun[])[]): string => lines.map(runsText).join('')

/** What comes between a kind line and its note (see `KindLine`). */
const noteSeparator = ' · '

export interface CardLinesLayout {
  entity: Entity
  fileNode: boolean
  /** The card's top, from its centre. */
  top: number
  textLeft: number
  textRight: number
  metrics: ReturnType<typeof metricLayout>
  /** Where the kind line's text starts: `textLeft`, or after the card's icon (see `GraphCanvasProps.icon`). */
  kindLeft: number
  kindY: number
  labelY: number
  /** The label's font when it has one (an identifier's, or none for words) and its run marker; none when mixed. */
  labelFont: object
  /** Whether the label mixes code and text, so each run sets its own font (`LineRuns`). */
  mixed: boolean
  /** The label's runs on its lines (see `GraphCanvasProps.labelLines`), and each revision's, Before then After. */
  shown: LabelRun[][]
  labels: LabelRun[][][]
  /** The request method each revision's label leads with, drawn as a pill (`GraphCanvasProps.method`), Before then After. */
  methods: (string | undefined)[]
  /** The method of the revision `shown` lays out (`entity`'s), whose pill leads it. */
  method: string | undefined
  /** The text's scale (`GraphCanvasProps.textScale`), which the pill's room is measured in. */
  textScale: number
  /** The baseline of the label's last line, in the revision with the most. */
  labelBottom: number
  /** Each revision's detail, and as drawn. */
  details: (string | undefined)[]
  shownDetails: (string | undefined)[]
  kindLine: KindLineText
  kindShown: string
  note: string
  /** How many characters `note` starts with that describe the view around the card (see `KindLineText.context`). */
  noteContext: number
  /** Text cut short on the card, for its tooltip. */
  whole: string[]
}

/**
 * Where a card's text goes: between the card's insets (a file's after its icon), above the status footer it reserves
 * in a comparison, a kind line with the detail at its right, then the label. A diff card (`card`) has its own text.
 * `reserve` is room kept free at the right of the text.
 */
export function cardLinesLayout(node: TransitionNode, entity: Entity, drawing: Drawing, card: boolean, reserve = 0): CardLinesLayout {
  const {props, kindOf} = drawing
  const {textScale} = props
  const fileNode = entity.kind === 'file'
  const {width, height} = node
  const top = -height / 2
  const textLeft = -width / 2 + (fileNode ? cardTextMetrics.fileInset : cardTextMetrics.inset)
  // `reserve` keeps room at the right of the card's top line, for an expander.
  // In the diff, a presentation field's number reads as unchanged (`cardPresentation`).
  const metrics = metricLayout(card ? {...node, presentation: cardPresentation(props.model, node)} : node, props.metrics, card, textScale)
  const labelRight = width / 2 - cardTextMetrics.inset - reserve
  const textRight = labelRight - metrics.reserve
  const kindLeft = textLeft + (!fileNode && hasIcon(node, props.icon) ? cardIconRoom : 0)
  const kindY = top + cardTextMetrics.firstBaseline
  const labelY = top + (fileNode ? cardTextMetrics.firstBaseline : cardTextMetrics.labelBaseline)
  const runsOf = cardLabelRuns(props)
  const details = [node.before, node.after].map(side => (side ? props.detail?.(side) : undefined))
  const shownDetails = details.map(text => (text ? detailText(text) : undefined))
  const kindLine = kindOf(entity) ?? entityKindLine(entity.kind, props.kindLabel?.(entity.kind))
  const fullNote = kindNote(kindOf(entity), entity.confidence === 'inferred')
  // The kind line never runs into the detail at its right: the detail keeps room for the kind's shortest form, the
  // kind takes what is left beside it, and the note the rest. The kind is the more important label: when it doesn't
  // fit, the note goes (to the tooltip) and the kind is cut at its end.
  const kindAdvance = cardTextWidth('x', kindLine.identifier ? 'mono' : 'prose', textScale)
  const shortestKind = Math.min(kindLine.text.length, minimumKind) * kindAdvance
  const room = textRight - kindLeft
  const detailRoom = Math.floor((room - shortestKind - cardTextMetrics.detailGap) / cardTextWidth('x', 'mono', textScale))
  const fileDetails = fileNode ? shownDetails : shownDetails.map(text => (text ? cutText(text, Math.max(1, detailRoom)) : undefined))
  const detailWidth = Math.max(0, ...fileDetails.map(text => (text ? cardTextWidth(text, 'mono', textScale) : 0)))
  const besideDetail = detailWidth ? cardTextMetrics.detailGap + detailWidth : 0
  const kindRoom = room - besideDetail
  const kindShown = kindText(kindLine.text, Math.max(minimumKind, Math.floor(kindRoom / kindAdvance)))
  const kindWhole = kindShown === kindLine.text
  const noteRoom =
    Math.floor((kindRoom - kindLine.text.length * kindAdvance) / cardTextWidth('x', 'prose', textScale)) - noteSeparator.length
  // A note about the view around the card (`KindLineText.context`) moves nothing else: where the whole note doesn't
  // fit, the rest (`Inferred`) is shown as it would be without it, and it is left out.
  const context = contextLength(kindLine)
  const rest = context ? fullNote.slice(context + noteSeparator.length) : fullNote
  // A note fits whole, else cut to its room where that leaves enough of it to read, else is left out.
  const fitted = (text: string) => {
    if (text.length <= noteRoom) return text
    return noteRoom >= minimumNote ? cutText(text, noteRoom) : ''
  }
  // The whole note when it fits, else what follows its context (or all of it) fitted; none beside a kind cut short.
  const shownNote = fullNote.length <= noteRoom ? fullNote : fitted(rest || fullNote)
  const note = kindWhole ? shownNote : ''
  // Its context: all of it with the whole note, none once only what follows it is left, else whatever a cut leaves.
  const cutContext = rest ? 0 : note.length
  const noteContext = note === fullNote ? context : cutContext
  // Text longer than the card holds ends in an ellipsis, and the card's tooltip has it whole. A file has no kind line,
  // so its detail sits at the right of its path, which leaves it room.
  const besideLabel = fileNode && detailWidth ? cardTextMetrics.detailGap + detailWidth : 0
  const labelRoom = (fileNode ? textRight : labelRight) - textLeft - besideLabel
  const lineLimit = fileNode ? 1 : props.labelLines
  // A route's label is laid out with its method's pill in place of its method (`methodLabelRunLines`), where it fits,
  // and breaks by the card label wrap rule, as a diff card's label breaks (see `cardLabelRunLines`).
  const widest = cardWidthRange.max - 2 * cardTextMetrics.inset
  const methodOf = (side: Entity) => (fileNode ? undefined : props.method?.(side))
  const linesOf = (side: Entity) => methodLabelRunLines(runsOf(side), side.label, methodOf(side), labelRoom, widest, lineLimit, textScale)
  const own = linesOf(entity)
  const sides = [node.before, node.after].map(side => (side ? linesOf(side) : own))
  const shown = own.lines
  const method = own.method
  const labels = sides.map(side => side.lines)
  const methods = sides.map(side => side.method)
  const labelBottom = labelY + Math.max(...sides.map(side => labelLinesSpan(side.lines.map(runsText), side.method)))
  // Its font is decided by what it draws in both revisions, which a rename crossfades between: a route's path after
  // its pill, whatever its method's own format.
  const drawn = sides.flatMap(side => side.lines.flatMap((line, index) => (index === 0 ? afterMethod(line, side.method) : line)))
  const mixed = runsFormat(drawn) === 'mixed'
  const labelFont = runsFont(drawn)
  const cutDetails = details.filter((text, index) => text !== undefined && fileDetails[index] !== shownDetails[index])
  const whole = [
    !card && !fileNode && kindShown !== kindLine.text ? kindLine.text : undefined,
    // The note about the view stays out of the tooltip; the rest, cut short, is in it whole.
    !card && !fileNode && rest && note !== fullNote && note !== rest ? rest : undefined,
    ...(card ? [] : [...new Set(cutDetails)]),
    !card && linesText(shown) !== methodLabel(entity.label, method, textScale) ? entity.label : undefined,
  ].filter(Boolean) as string[]
  return {
    entity,
    fileNode,
    top,
    textLeft,
    textRight,
    metrics,
    kindLeft,
    kindY,
    labelY,
    labelFont,
    mixed,
    shown,
    labels,
    methods,
    method,
    textScale,
    labelBottom,
    details,
    shownDetails: fileDetails,
    kindLine,
    kindShown,
    note,
    noteContext,
    whole,
  }
}

export function CardLines({node, text, reducedMotion = false}: {node: TransitionNode; text: CardLinesLayout; reducedMotion?: boolean}) {
  const {
    fileNode,
    textLeft,
    kindLeft,
    kindY,
    labelY,
    labelFont,
    mixed,
    shown,
    labels,
    methods,
    method,
    textScale,
    kindLine,
    kindShown,
    note,
    noteContext,
  } = text
  const relabeled = node.before && node.after && node.before.label !== node.after.label
  return (
    <>
      {!fileNode && <KindLine kind={kindLine} text={kindShown} note={note} context={noteContext} x={kindLeft} y={kindY} />}
      <CardDetail node={node} text={text} reducedMotion={reducedMotion} />
      {relabeled ? (
        // The old name rises out as the new one rises in.
        (['before', 'after'] as const).map((side, index) => {
          const y = labelY + (index ? relabelRise : 0) - relabelRise * node.local
          const opacity = index ? node.local : 1 - node.local
          const lines = labels[index] ?? []
          // Each element carries its own opacity, as the renderer checks read it: none is wrapped in a fading group.
          return (
            <Fragment key={side}>
              <MethodPill lines={lines.map(runsText)} method={methods[index]} x={textLeft} y={y} textScale={textScale} opacity={opacity} />
              <text
                x={textLeft}
                y={y}
                {...labelFont}
                className={`node-label${fileNode ? ' file-path' : ''}`}
                {...wholeText(withoutMethod(lines.map(runsText), methods[index]).join(''), (index ? node.after : node.before)?.label ?? '')}
                opacity={opacity}
              >
                <LabelLines lines={lines} x={textLeft} wrap={`label-${side}`} mixed={mixed} method={methods[index]} textScale={textScale} />
              </text>
            </Fragment>
          )
        })
      ) : (
        <>
          <MethodPill lines={shown.map(runsText)} method={method} x={textLeft} y={labelY} textScale={textScale} />
          <text
            x={textLeft}
            y={labelY}
            {...labelFont}
            className={`node-label pk-diff-text${fileNode ? ' file-path' : ''}`}
            // A label cut short says its whole text, by which it chose its font (`labelFont`).
            {...wholeText(withoutMethod(shown.map(runsText), method).join(''), text.entity.label)}
          >
            <LabelLines lines={shown} x={textLeft} wrap="label" mixed={mixed} method={method} textScale={textScale} />
          </text>
        </>
      )}
    </>
  )
}

/**
 * The detail at the right of a card's kind line (a file's path line). When it differs between revisions, one gives
 * way to the other (`valueSwap`), never drawn over it, except a version (`versionColumns`) shown whole, which rolls
 * while the card's step runs (`VersionRoll`), never wider than the wider revision; with reduced motion it gives way too.
 */
function CardDetail({node, text, reducedMotion}: {node: TransitionNode; text: CardLinesLayout; reducedMotion: boolean}) {
  const {textRight, kindY, details, shownDetails} = text
  const [was, now] = details
  const whole = shownDetails[0] === was && shownDetails[1] === now
  const rolling = !reducedMotion && whole && node.local > 0 && node.local < 1 && was !== undefined && now !== undefined
  const columns = rolling ? versionColumns(was, now) : undefined
  if (columns) return <VersionRoll columns={columns} progress={node.local} x={textRight} y={kindY} />
  // Details that differ but are cut to the same text are drawn once, as that text, so they never blink out mid-step.
  return was !== now && shownDetails[0] !== shownDetails[1] && node.before && node.after
    ? shownDetails.map((shown, index) =>
        shown ? (
          <text
            key={index ? 'after' : 'before'}
            x={textRight}
            y={kindY}
            textAnchor="end"
            {...identifier}
            className="node-detail"
            opacity={valueSwap(node.local)[index]}
          >
            {shown}
          </text>
        ) : null,
      )
    : (shownDetails[1] ?? shownDetails[0]) && (
        <text x={textRight} y={kindY} textAnchor="end" {...identifier} className="node-detail">
          {shownDetails[1] ?? shownDetails[0]}
        </text>
      )
}

/**
 * A version change mid-roll (`versionRollRuns`), right-aligned at `x` on baseline `y`: the old characters' run, then
 * the new ones', each laid out by the browser as the plain text is, so the characters that hold still sit exactly where
 * it draws them in whatever monospace font the host gives the detail. A rolling character moves up or down by `dy`.
 * One that moves sideways while room opens or closes does so by the space after the character before it
 * (`letter-spacing`, in `ch`, the font's own advance): right-aligned, the first character's place follows from the
 * rest, and the space after the last is the run's `shift`, moving it all.
 */
function VersionRoll({columns, progress, x, y}: {columns: readonly VersionColumn[]; progress: number; x: number; y: number}) {
  const {before, after, shift} = versionRollRuns(columns, progress)
  return (
    <g className="node-detail" {...identifier} data-version-roll="" transform={`translate(${x} ${y})`}>
      {[before, after].map((run, side) => (
        <text key={side ? 'after' : 'before'} textAnchor="end" {...(side ? {'aria-hidden': true} : {})}>
          {run.map((glyph, index) => {
            const space = rollRounded(index === run.length - 1 ? -shift : (run[index + 1]?.dx ?? 0))
            return (
              <tspan
                // A run's characters are its version's columns, which never reorder between frames.
                key={`column-${String(index)}`}
                dy={rollRounded(glyph.rise - (run[index - 1]?.rise ?? 0)) || undefined}
                fillOpacity={glyph.opacity}
                style={space ? {letterSpacing: `${space}ch`} : undefined}
                data-version-glyph={glyph.role}
              >
                {glyph.text}
              </tspan>
            )
          })}
        </text>
      ))}
    </g>
  )
}
