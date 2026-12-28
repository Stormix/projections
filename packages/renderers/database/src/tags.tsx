import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {changedValue, identifier, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {
  changeMark,
  classifyChange,
  describeChange,
  easeWithin,
  fieldLines,
  detailsText,
  fieldLineWords,
  isChanged,
  isDrawn,
  isMassFold,
} from '@githubnext/projections-renderer-kit'
import {StatusTab, ValueChange, type RendererProps, useMedium, useSelectControl} from '@githubnext/projections-renderer-kit/react'
import type {DatabaseTransition} from './transition.js'
import type {FrameTag, SchemaFrame} from './frame.js'
import {isOpenFold, useFoldAttributes} from './mass-folds.js'
import {tagLimit, resizeHysteresis, tagValueLimit, renameFade} from './constants.js'
import {wrapTags, type TagSizes, type TagSlot} from './tag-wrap.js'
import {useTagMove} from './tag-move.js'
import {showsAfter} from '@githubnext/projections-renderer-sdk/crossover'
export {tagLimit} from './constants.js'

const unchanged = {status: 'unchanged'} as const

const tagClass = 'database-tag'

/**
 * What changed in a modified tag, under its name in the diff: each changed field by name, its old value struck
 * through and its new one (an extension's `version 1.6 → 1.7`).
 */
function TagChange({change}: {change: EntityChange<Entity> | undefined}) {
  const lines = change && isChanged(change) ? fieldLines(change) : []
  if (!lines.length) return null
  return (
    <span className="database-tag-change">
      {lines.map(line => (
        <span key={line.key} className="database-tag-field">
          <span className="database-tag-key" {...identifier}>
            {line.key}
          </span>{' '}
          {line.details ? (
            // Values too deep or long to draw: the paths that changed in them, as the change.
            <span className="database-tag-details" {...changedValue}>
              {detailsText(line.details)}
            </span>
          ) : (
            <ValueChange variant="text" code limit={tagValueLimit} before={line.before} after={line.after} members={line.members} />
          )}
        </span>
      ))}
    </span>
  )
}

/** What changed in a modified tag, in words, for its accessible name: `, version 1.6 to 1.7`. */
function changedWords(change: EntityChange<Entity>): string {
  const lines = isChanged(change) ? fieldLines(change) : []
  return lines.map(line => `, ${fieldLineWords(line)}`).join('')
}

/** Every tag of either revision, in the order a single revision lists them, with every name it has. */
function allTags(transition: Pick<DatabaseTransition, 'tagStages'>, changes: ReadonlyMap<string, EntityChange<Entity>>) {
  const names = new Map<string, string[]>()
  for (const stage of transition.tagStages) {
    for (const tag of stage) {
      const known = names.get(tag.id) ?? []
      if (!known.includes(tag.label)) names.set(tag.id, [...known, tag.label])
    }
  }
  const kind = (id: string) => {
    const change = changes.get(id)
    return (change?.after ?? change?.before)?.kind ?? ''
  }
  return [...names.entries()]
    .toSorted(
      ([a, aNames], [b, bNames]) => kind(a).localeCompare(kind(b)) || aNames.at(-1)!.localeCompare(bNames.at(-1)!) || a.localeCompare(b),
    )
    .slice(0, tagLimit)
    .map(([id, labels]) => ({id, labels}))
}

/**
 * The IDs of the tags the list draws (`allTags`): at most `tagLimit` of every revision's, chosen once for the whole
 * comparison, so a tag past the cap has no slot at any point however many of those before it leave.
 */
export function admittedTagIds(transition: Pick<DatabaseTransition, 'tags' | 'tagStages'>): ReadonlySet<string> {
  const changes = new Map(transition.tags.map(change => [change.id, change]))
  return new Set(allTags(transition, changes).map(tag => tag.id))
}

type Tag = ReturnType<typeof allTags>[number]

/** Measures every slot once, in content units, again as fonts load. */
function useSlotSizes(
  tags: readonly Tag[],
  room: RefObject<HTMLDivElement | null>,
  measures: RefObject<HTMLDivElement | null>,
  diff: boolean,
) {
  const [sizes, setSizes] = useState<TagSizes>()
  useLayoutEffect(() => {
    const measure = () => {
      const container = measures.current,
        outer = room.current
      if (!container || !outer) return
      const items = [...container.querySelectorAll<HTMLElement>('[data-measure-id]')]
      const style = getComputedStyle(outer)
      // Measured in content units: the schema may be drawn scaled (fitted or zoomed). The measuring row is 0px wide,
      // so the scale is read from the tag block around it.
      const unit = outer.offsetWidth ? outer.getBoundingClientRect().width / outer.offsetWidth : 1
      const size = (element: Element) => {
        const box = element.getBoundingClientRect()
        return {width: box.width / unit, height: box.height / unit}
      }
      // A slot is as wide as its widest name or its status tab, whichever is wider (see the kit's `StatusTab`).
      setSizes({
        widths: items.map(item => {
          const status = item.querySelector<HTMLElement>('.pk-status-tab')
          return Math.ceil(Math.max(size(item).width, status ? size(status).width : 0))
        }),
        height: Math.max(0, ...items.map(item => Math.ceil(size(item).height))),
        columnGap: Number.parseFloat(style.columnGap) || 0,
        rowGap: Number.parseFloat(style.rowGap) || 0,
      })
    }
    measure()
    const fonts = document.fonts as FontFaceSet | undefined
    fonts?.addEventListener('loadingdone', measure)
    return () => fonts?.removeEventListener('loadingdone', measure)
  }, [tags, room, measures, diff])
  return sizes
}

/**
 * Where each tag this frame shows sits: slots measured once, wrapped with the kit's `balancedWrap`, and recomputed
 * only when the room changes by more than `resizeHysteresis` pixels or no longer fits.
 */
function useTagLayout(tags: readonly Tag[], frame: SchemaFrame, diff: boolean) {
  const room = useRef<HTMLDivElement>(null)
  const measures = useRef<HTMLDivElement>(null)
  const sizes = useSlotSizes(tags, room, measures, diff)
  const [available, setAvailable] = useState<number>()
  const placed = useRef<{lines: number[]; available: number}>(undefined)
  useLayoutEffect(() => {
    const outer = room.current
    if (!outer) return undefined
    const resize = () => {
      const width = outer.clientWidth
      setAvailable(previous => {
        const widest = placed.current ? Math.max(0, ...placed.current.lines) : 0
        if (previous === undefined || Math.abs(width - previous) > resizeHysteresis || widest > width) return width
        return previous
      })
    }
    resize()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(resize)
    observer.observe(outer)
    return () => observer.disconnect()
  }, [])
  // Only the tags this frame shows are wrapped, so no line has a hole; the set changes only as a tag fades in or out.
  const present = (frame.tagMove?.to ?? frame.tags.map(tag => tag.change.id)).join('\u0000')
  const wrapped = useMemo(
    () => (sizes && available !== undefined && sizes.widths.length === tags.length ? wrapTags(tags, sizes, available, present) : undefined),
    [sizes, available, tags, present],
  )
  const layout = useTagMove(frame, wrapped)
  useEffect(() => {
    if (layout && available !== undefined) placed.current = {lines: layout.widths, available}
  }, [layout, available])
  return {room, measures, layout}
}

/** The hidden pills slots are measured from: each with every name it has and its status tab's room. */
function TagMeasures({tags, changes, diff}: {tags: readonly Tag[]; changes: ReadonlyMap<string, EntityChange<Entity>>; diff: boolean}) {
  return tags.map(tag => {
    const change = changes.get(tag.id) ?? unchanged
    return (
      <span key={tag.id} data-measure-id={tag.id} className="database-tag-slot">
        <span className={tagClass}>
          <span className="database-tag-name pk-label" {...identifier}>
            <span className="database-tag-label">
              {tag.labels.map(label => (
                <span key={label}>{label}</span>
              ))}
            </span>
          </span>
          {diff && <TagChange change={changes.get(tag.id)} />}
          <StatusTab change={change} emphasis={0} measure />
        </span>
      </span>
    )
  })
}

/** One tag in its slot: fading in or out there, crossfading its name when renamed. */
function TagPill({tag, slot, props, diff}: {tag: FrameTag; slot: TagSlot | undefined; props: RendererProps; diff: boolean}) {
  const selectControl = useSelectControl()
  const id = tag.change.id
  const emphasis = props.emphasis(tag.change)
  const renamed = tag.label.from !== tag.label.to
  const shown = showsAfter(tag.label.mix) ? tag.label.to : tag.label.from
  // In the diff a tag reads its After name; a former name is said in words.
  const former =
    diff && tag.change.before && tag.change.after && tag.change.before.label !== tag.change.after.label
      ? tag.change.before.label
      : undefined
  const fade = renamed ? easeWithin(tag.label.mix, ...renameFade) : 0
  // Placed by its offsets, not a transform: WebKit keeps a transformed slot's old place in the block's scrollable
  // overflow after the slots move (to a narrower width), so the block would still scroll to where it was.
  // eslint-disable-next-line logical/inline-styles -- layout coordinates: the tag layout places each slot at computed pixel positions
  const geometry: CSSProperties = slot ? {left: slot.x, top: slot.y, width: slot.width} : {visibility: 'hidden'}
  const status = isDrawn(emphasis) && isChanged(tag.change) ? `, ${describeChange(tag.change)}` : ''
  const version = tag.change.after ?? tag.change.before
  const foldAttributes = useFoldAttributes(version)
  // A fold opens and closes, even where nothing can be selected: an expander, not a selection control. In a still
  // image nothing opens, so it is a tag like the others.
  const still = useMedium() === 'static'
  const control =
    version && isMassFold(version.id) && !still ? {'aria-expanded': isOpenFold(version)} : selectControl(props.selectedId === id)
  return (
    <div
      role="listitem"
      className="database-tag-slot"
      style={{...geometry, opacity: tag.opacity, visibility: slot && tag.opacity > 0 ? undefined : 'hidden'}}
    >
      <button
        type="button"
        data-entity-id={id}
        {...foldAttributes}
        aria-label={`${shown}${status}${former ? `, was ${former}` : ''}${diff ? changedWords(tag.change) : ''}`}
        {...control}
        onClick={() => props.onSelect(id)}
        className={`${tagClass} ${classifyChange(tag.change)}${props.selectedId === id ? ' selected' : ''}`}
        {...(classifyChange(tag.change) === 'unchanged' ? {} : {'data-change-hue': classifyChange(tag.change)})}
        style={{'--emphasis': emphasis} as CSSProperties}
        {...(diff ? changeMark(tag.change) : {})}
        {...(former ? {title: `${shown} (was ${former})`} : {})}
      >
        <span className={`database-tag-name pk-label${diff ? ' pk-diff-text' : ''}`} {...identifier}>
          {renamed ? (
            <span className="database-tag-label" aria-hidden="true">
              <span style={{opacity: 1 - fade}}>{tag.label.from}</span>
              <span style={{opacity: fade}}>{tag.label.to}</span>
            </span>
          ) : (
            shown
          )}
        </span>
        {diff && <TagChange change={tag.change} />}
        <StatusTab change={tag.change} emphasis={emphasis} />
      </button>
    </div>
  )
}

/**
 * Keys, indexes and other entities, as pills under the cards. Every tag in
 * either revision has one fixed slot for the whole comparison: slots are
 * measured once with their widest name and their status tab's room reserved,
 * then wrapped with the kit's `balancedWrap` (as few lines as fit, the top
 * line at least as long as each later one, lines as even as possible), so no
 * line reflows while scrubbing. Arriving and leaving tags fade in their slots;
 * a renamed tag crossfades its name. Slots are recomputed only when the room
 * changes by more than `resizeHysteresis` pixels, or no longer fits.
 */
export function DatabaseTags({
  transition,
  frame,
  props,
  minWidth,
}: {
  transition: Pick<DatabaseTransition, 'tags' | 'tagStages'>
  frame: SchemaFrame
  props: RendererProps
  minWidth: number
}) {
  const diff = props.diff && props.comparing
  const changes = useMemo(() => new Map(transition.tags.map(change => [change.id, change])), [transition])
  const tags = useMemo(() => allTags(transition, changes), [transition, changes])
  const {room, measures, layout} = useTagLayout(tags, frame, diff)
  if (!tags.length && !frame.tags.length) return null
  return (
    <div ref={room} className="database-tags" role="list" aria-label="Keys and indexes" style={{height: layout?.height, minWidth}}>
      <div ref={measures} className="database-tags-measure" aria-hidden="true" inert>
        <TagMeasures tags={tags} changes={changes} diff={diff} />
      </div>
      {frame.tags.map(tag => (
        <TagPill key={tag.change.id} tag={tag} slot={layout?.slots.get(tag.change.id)} props={props} diff={diff} />
      ))}
    </div>
  )
}
