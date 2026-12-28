import {memo, useEffect, useId, useMemo, type CSSProperties, type KeyboardEvent} from 'react'
import {classifyChange, isDrawn, otherToken} from '@githubnext/projections-renderer-kit'
import {categoryOf, identifier} from '@githubnext/projections-renderer-sdk/presentation'
import type {Circle} from './transition.js'
import {HaloText, plainBorderProps, useSelectControl} from '@githubnext/projections-renderer-kit/react'
import {leavingArcPrefix, offsetRing, removedGhostFade, statusIcon} from './constants.js'
import {fillInset, flagDots, gapRing, ringRoom} from './ring.js'
import type {ChangePart} from './changes.js'
import {StatusGlyph, StatusLine} from './status.js'
import type {Ink} from './ink.js'
import type {MutedPaint} from './accent.js'

/**
 * The arc a folder's name is set along when the document has none for it: a folder only the old scope drew, leaving
 * (`morphPacking`). Named by this drawing (`drawing`, a React ID) and the folder's place among what it draws (`index`),
 * so it is unique in the page however many packings it holds.
 */
const leavingArc = (drawing: string, index: number) => `${leavingArcPrefix}${drawing.replaceAll(/[^\w-]/gu, '')}-${index}`

/** A flag a leaf carries (`data.flags`) as drawn: its key and its palette paint. */
export interface DrawnFlag {
  key: string
  label: string
  paint: string
}

/**
 * A leaf's flags as dots in their palette colors, each outlined in the canvas color so it reads on any fill. The
 * same colors as the kinds of those names, so the legend names both; marked as a category of their own (`flag:<kind>`),
 * as a dot is the kind's full color while a circle of that kind is filled with it muted (`mutedPaint`).
 */
function FlagDots({flags, r, inset}: {flags: readonly DrawnFlag[]; r: number; inset: number}) {
  const dots = flagDots(r, flags.length, inset)
  if (!dots.length) return null
  return (
    <g className="fp-flags" aria-hidden="true">
      {dots.map((dot, index) => (
        <circle
          key={flags[index]!.key}
          className="fp-flag"
          data-flag={flags[index]!.key}
          data-projections-category={`flag:${flags[index]!.key}`}
          cx={dot.x}
          cy={dot.y}
          r={dot.r}
          style={{fill: flags[index]!.paint}}
        />
      ))}
    </g>
  )
}

export interface Drawn {
  circle: Circle
  id: string
  row: Circle['row']
  r: number
  emphasis: number
  changed: boolean
  paint: string | undefined
  folder: boolean
  select: () => void
  label: string
  text: string | undefined
  status: 'line' | 'glyph' | undefined
  labelY: number
  statusY: number
  arc: 'top' | 'bottom' | 'inside'
  flags: readonly DrawnFlag[]
  removedGhost: boolean
  /** What the circle stands on: the stage at the top level, else its folder's fill (see `.fp-packing` in styles.css). */
  ground: 'stage' | 'folder'
  /** A folder with emphasized changes inside it: its change ring is neutral, so change colors never nest (`withHolders`). */
  holdsChanges: boolean
  /** What changed in a modified item, as its status line names it (`circleChanges`). */
  changes: readonly ChangePart[]
  /** The ink of its name and status, contrasting with what they are drawn on (`labelInk`). */
  ink: Ink
  /** A file's muted fill and the accent ink of its name and status (`mutedPaint`), when its colors resolve. */
  muted: MutedPaint | undefined
  /** Whether its status lies on its fill (`liesWithin`), where it takes its label's accent rather than its change's hue. */
  statusOnFill: boolean
  /** A file's icon alone: its size, shrunk to fit its fill (`loneIconSize`). */
  iconSize: number | undefined
}

/**
 * How a circle's status is marked and inked. A file's icon alone always lies on its own fill (`loneIconSize`), so it is
 * its category's mark there (`categoryOf`) and takes its label's ink, a fading ghost's (the text color) included: never
 * its change's hue, which the ring carries. A status line does where it lies on the fill and the label has an accent.
 */
function statusInk(
  {lone, statusOnFill, accent}: {lone: boolean; statusOnFill: boolean; accent: MutedPaint | undefined},
  own: Readonly<Record<string, string>>,
  marks: Readonly<Record<string, string>>,
): {marks: Readonly<Record<string, string>>; onFill: boolean} {
  if (lone) return {marks: statusOnFill ? own : {}, onFill: statusOnFill}
  else if (statusOnFill) return {marks, onFill: accent !== undefined}
  else return {marks: {}, onFill: false}
}

/**
 * The accent a file's name and status are drawn in (`mutedPaint`), and how they are marked as its category's: a removed
 * file's ghost fades, so its words take the text ink instead.
 */
function accentOf({muted, removedGhost}: Pick<Drawn, 'muted' | 'removedGhost'>): MutedPaint | undefined {
  return removedGhost ? undefined : muted
}

/** A label's accent ink as the custom property its styles read. */
function inkStyle(muted: MutedPaint): CSSProperties & Record<'--fp-ink', string> {
  return {'--fp-ink': muted.ink.color}
}

/** Performance marks for each layout and label placement, so tests and profiles can see when they run. */
export const layoutMark = 'file-packing:layout'
export const labelsMark = 'file-packing:labels'
export const drawMark = 'file-packing:draw'

/**
 * Every circle, then their names and status in one layer above them, so a child never covers its folder's name;
 * each circle's accessible name carries both. Memoized: hover and tooltips never redraw the circles.
 */
export const Circles = memo(
  ({
    drawn,
    selectedId,
    arcIds,
    font,
  }: {
    drawn: readonly Drawn[]
    selectedId: string | null
    arcIds: ReadonlyMap<string, string>
    /** The label size (CSS px), which status icons are drawn at. */
    font: number
  }) => {
    const selectControl = useSelectControl()
    const drawing = useId()
    // Each circle's place among those drawn, by its ID: a leaving folder's arc is named by it.
    const places = useMemo(() => new Map(drawn.map(({id}, index) => [id, index])), [drawn])
    useEffect(() => {
      performance.mark(drawMark)
    })
    return (
      <>
        {drawn.map(
          ({circle, id, row, r, emphasis, changed, paint, folder, select, label, removedGhost, flags, ground, holdsChanges, muted}) => {
            const inset = fillInset(r, {folder, changed})
            // A removed file's dashed ring shows its fill between its dashes, so no gap is drawn along it.
            const gap = isDrawn(emphasis) && classifyChange(row) !== 'removed' ? gapRing(r, inset) : undefined
            return (
              <g
                key={id}
                data-entity-id={id}
                data-projections-unit=""
                data-ground={ground}
                className={`fp-node ${folder ? 'fp-folder' : 'fp-file'}${selectedId === id ? ' selected' : ''}`}
                transform={`translate(${circle.x},${circle.y})`}
                opacity={circle.opacity}
                role="button"
                tabIndex={0}
                aria-label={label}
                {...selectControl(selectedId === id)}
                onClick={select}
                onKeyDown={(event: KeyboardEvent) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    select()
                  }
                }}
              >
                <circle
                  className="fp-surface"
                  data-projections-edge=""
                  r={r}
                  {...plainBorderProps(classifyChange(row), emphasis)}
                  {...(folder ? {} : {'data-projections-category': circle.category ?? ''})}
                  style={
                    folder
                      ? undefined
                      : {
                          fill: muted?.fill ?? paint ?? `var(--projections-${otherToken})`,
                          fillOpacity: removedGhost ? 1 - removedGhostFade * Math.min(1, emphasis) : undefined,
                        }
                  }
                />
                {gap && <circle className="fp-gap" r={gap.r} strokeWidth={gap.width} opacity={Math.min(1, emphasis)} />}
                {!folder && flags.length > 0 && <FlagDots flags={flags} r={r} inset={ringRoom(r)} />}
                {isDrawn(emphasis) && changed && (
                  <circle
                    className={`fp-emphasis ${classifyChange(row)}${holdsChanges ? ' pk-holds-changes' : ''}`}
                    data-change-hue={classifyChange(row)}
                    data-projections-edge=""
                    r={Math.max(0, folder ? r - 1 : r - offsetRing.width / 2)}
                    // A file's ring is as wide as its gap and fill are laid out for (`gapRing`), whatever the theme's strokes.
                    style={folder ? undefined : {strokeWidth: offsetRing.width}}
                    opacity={Math.min(1, emphasis)}
                  />
                )}
              </g>
            )
          },
        )}
        <g className="fp-labels" aria-hidden="true">
          {drawn
            .filter(({text, status}) => text !== undefined || status !== undefined)
            .map(
              ({
                circle,
                id,
                row,
                r,
                emphasis,
                folder,
                text,
                status,
                labelY,
                statusY,
                arc,
                ground,
                holdsChanges,
                changes,
                ink,
                muted,
                removedGhost,
                statusOnFill,
                iconSize,
              }) => {
                const accent = accentOf({muted, removedGhost})
                // Words in the language's accent are its category's, drawn apart from its circle (`categoryOf`).
                const own = circle.category !== undefined ? categoryOf(id, circle.category) : {}
                const marks = accent ? own : {}
                // Status is the category's only where it lies on its fill: elsewhere it keeps its change's hue.
                const {marks: statusMarks, onFill} = statusInk({lone: status === 'glyph' && !folder, statusOnFill, accent}, own, marks)
                return (
                  <g
                    key={id}
                    data-label-for={id}
                    {...(holdsChanges ? {className: 'pk-holds-changes'} : {})}
                    data-ground={ground}
                    data-ink={accent ? 'accent' : ink}
                    style={accent ? inkStyle(accent) : undefined}
                    {...(folder ? {'data-folder': ''} : {})}
                    transform={`translate(${circle.x},${circle.y})`}
                    opacity={circle.opacity}
                  >
                    {text !== undefined &&
                      (folder && arc !== 'inside' ? (
                        <>
                          <defs>
                            {/* Left to right over the top, or under the bottom, so the name reads upright either way. */}
                            <path
                              id={arcIds.get(id) ?? leavingArc(drawing, places.get(id) ?? 0)}
                              d={`M ${-r} 0 A ${r} ${r} 0 0 ${arc === 'bottom' ? 0 : 1} ${r} 0`}
                            />
                          </defs>
                          <HaloText className="fp-label fp-folder-label" data-arc={arc} dominantBaseline="central" {...identifier}>
                            {/* WebKit doesn't inherit dominant-baseline into a textPath: without its own, the name sits above the outline. */}
                            <textPath
                              href={`#${arcIds.get(id) ?? leavingArc(drawing, places.get(id) ?? 0)}`}
                              startOffset="50%"
                              textAnchor="middle"
                              dominantBaseline="central"
                            >
                              {text}
                            </textPath>
                          </HaloText>
                        </>
                      ) : (
                        <text
                          className={folder ? 'fp-label fp-folder-label' : 'fp-label'}
                          y={labelY}
                          textAnchor="middle"
                          dominantBaseline="central"
                          {...(folder ? {'data-arc': arc} : {})}
                          {...identifier}
                          {...marks}
                        >
                          {text}
                        </text>
                      ))}
                    {status === 'line' && (
                      <StatusLine
                        id={id}
                        row={row}
                        changes={changes}
                        emphasis={emphasis}
                        y={statusY}
                        font={font}
                        onFill={onFill}
                        marks={statusMarks}
                        halo={folder}
                      />
                    )}
                    {status === 'glyph' && (
                      <StatusGlyph
                        id={id}
                        row={row}
                        emphasis={emphasis}
                        y={statusY}
                        size={iconSize ?? font * statusIcon.size}
                        onFill={onFill}
                        marks={statusMarks}
                      />
                    )}
                  </g>
                )
              },
            )}
        </g>
      </>
    )
  },
)
