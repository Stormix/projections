import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {flushSync} from 'react-dom'
import {fitScale, type ScrollStart} from '@githubnext/projections-renderer-kit'
import {
  EmptyDomain,
  Notice,
  useContentAspect,
  useFrameFill,
  useDrawnPart,
  useFrameSizing,
  useOpeningFloor,
  useStageHeightCap,
  useMassFolds,
  useStageZoom,
  type RendererProps,
} from '@githubnext/projections-renderer-kit/react'
import {rendererLimits} from '@githubnext/projections-renderer-sdk/protocol'
import {ownViewChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {accepts} from './accepts.js'
import {createDatabaseTransition} from './transition.js'
import {createDatabaseDiff} from './diff.js'
import {useTextMeasure} from './measure.js'
import {withoutStatus} from './text.js'
import {admittedTagIds, DatabaseTags, tagLimit} from './tags.js'
import {changesStart, focusStart, tablesStart} from './diff-start.js'
import {Link, LinkHead, linkCrossings, RaisedLink, raisedLinks} from './links-view.js'
import {linkNamer} from './link-names.js'
import {Table} from './table.js'
import {schemaDrawn} from './drawn.js'
import type {SchemaFrame} from './frame.js'
import type {SchemaBox} from './schema.js'
import {morphSchemaFrame} from './morph.js'
import {useNaturalHeight, useViewSize} from './view-size.js'
import {FoldAliases} from './mass-folds.js'
import {moveMs, moveEasePower, moveFrames, openingOpacity} from './constants.js'

/** The most one painted frame advances a move: a move spans at least eight frames, however long each takes. */
const moveFrameMs = moveMs / moveFrames

/**
 * The frame to draw: `frame`, or while the schema moves to a new layout of the same `document` (a new `layout`, as
 * when the scope changes or a fold opens or closes), a frame between the one drawn before and it, so cards, rows and
 * links glide to their new places, the links attached throughout. Another document, zoom, scrubbing and resizing
 * draw `frame` at once, as does everything under reduced motion. Also whether it's moving.
 */
function useFrameMorph(frame: SchemaFrame, layout: unknown, document: unknown, reducedMotion: boolean): [SchemaFrame, boolean] {
  const drawn = useRef(frame)
  const seen = useRef({layout, document})
  const [move, setMove] = useState<{from: SchemaFrame; mix: number}>()
  useLayoutEffect(() => {
    const same = seen.current.document === document
    if (seen.current.layout === layout || !same || reducedMotion) {
      seen.current = {layout, document}
      setMove(undefined)
      return undefined
    }
    seen.current = {layout, document}
    // From what was drawn last, which may itself be mid-move.
    const from = drawn.current
    let last: number | undefined
    let elapsed = 0
    let handle = 0
    const step = (now: number) => {
      // A slow frame advances the move by at most `moveFrameMs`, so the schema still glides over several painted
      // frames, rather than jumping most of the way at once after one long frame.
      elapsed += last === undefined ? 0 : Math.min(now - last, moveFrameMs)
      last = now
      const t = Math.min(1, elapsed / moveMs)
      // Drawn in this frame, not in a task after it: otherwise a painted frame can miss a step and the next show two.
      // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- each step must render in its frame, before its layout and paint.
      flushSync(() => setMove(t >= 1 ? undefined : {from, mix: 1 - (1 - t) ** moveEasePower}))
      if (t < 1) handle = requestAnimationFrame(step)
    }
    setMove({from, mix: 0})
    handle = requestAnimationFrame(step)
    return () => cancelAnimationFrame(handle)
  }, [layout, document, reducedMotion])
  const shown = move ? morphSchemaFrame(move.from, frame, move.mix) : frame
  useLayoutEffect(() => {
    drawn.current = shown
  })
  return [shown, move !== undefined]
}

/**
 * A dozen or more tables (or other siblings) removed or added together fold into one card that counts them and opens in
 * place (`useMassFolds`), so a comparison that drops a whole schema stays one frame a host can draw.
 */
export function DatabaseRenderer(given: RendererProps<typeof accepts>) {
  // Folds stay open, and the schema glides as one opens, while the same document is shown.
  const document = given.filtered === false ? undefined : (given.scope?.all ?? given.model)
  // A schema's tables share one namespace: removed together, they fold whatever their foreign keys reach.
  const folding = useMassFolds(given, document ?? given.model, {byNeighbours: false})
  return (
    <FoldAliases value={folding.aliases}>
      <Schema props={folding.props} document={document} />
    </FoldAliases>
  )
}

function Schema({props, document: shownDocument}: {props: RendererProps<typeof accepts>; document: unknown}) {
  const {model, schedule, progress} = props
  const view = useRef<HTMLDivElement>(null)
  const {available, stage} = useViewSize(view)
  const sizing = useFrameSizing()
  // Fills the frame and centres the schema; a content-sized host gets the schema's own height.
  const content = useRef<HTMLDivElement>(null)
  const natural = useNaturalHeight(content)
  const diff = props.diff && props.comparing
  const links = props.controls.showRelationships !== false
  const text = useTextMeasure()
  // A single extraction has no change status to show, so its rows reserve no room for one.
  const chrome = useMemo(() => (props.comparing ? text.chrome : withoutStatus(text.chrome)), [props.comparing, text.chrome])
  const transition = useMemo(
    () =>
      diff
        ? undefined
        : createDatabaseTransition(model, schedule, {
            available,
            links,
            ...(text.measure ? {measure: text.measure} : {}),
            chrome,
          }),
    [diff, model, schedule, available, links, text.measure, chrome],
  )
  const union = useMemo(
    () =>
      diff
        ? createDatabaseDiff(model, {available, links, ...(text.measure ? {measure: text.measure} : {}), chrome: text.chrome})
        : undefined,
    [diff, model, available, links, text.measure, text.chrome],
  )
  // Before the host's filter, every table is drawn provisionally, as a document of its own for each model: the first
  // scope the host chooses is drawn at once, and so is every new model while no filter comes (a host without one).
  const provisional = useMemo(() => ({provisional: model}), [model])
  const document = shownDocument ?? provisional
  const target = union ? union.frame : transition!(progress)
  const [frame, moving] = useFrameMorph(target, model, document, props.reducedMotion)
  const tagSource = union ?? transition!
  const admittedTags = useMemo(() => admittedTagIds(tagSource), [tagSource])
  // What it draws is the frame it settles on, not one it passes through on the way.
  useDrawnPart(useMemo(() => schemaDrawn(target, admittedTags), [target, admittedTags]))
  const crossings = useMemo(() => linkCrossings(frame), [frame])
  // What the frame it settles on draws, as it draws it: at Before, Before's tables; in the diff, both revisions'.
  const tableCount = target.tables.filter(table => table.opacity > 0).length
  const linkCount = target.links.filter(link => link.opacity > 0).length
  // Opens with the whole schema in view, fitted to the stage (never magnified); zoom enlarges it. Every step shares
  // the transition's width and height, so the fit never changes while scrubbing.
  const width = Math.max(available, Math.ceil(frame.width))
  // A host that gives the frame the height it reports will make room for the schema's height: fit the width from the
  // first paint, not the height the frame has before the host answers.
  const room = stage && {width: stage.width, height: sizing === 'content' ? rendererLimits.maxHeight - stage.padding : stage.height}
  const fit =
    room && natural !== undefined && natural !== 0 && room.width > 0 && room.height > 0
      ? fitScale({width, height: natural}, room, {padding: 0}).scale
      : 1
  // Unless fitting would draw its smallest text below the kit's opening floor: then it opens at that, at its top left,
  // and scrolls.
  const floor = useOpeningFloor(content, tagSource)
  // It opens on its first table, a diff included: stacked at a narrow width, a large schema's top left is the gutter its
  // links run in, which can be wider than the view. Only the host's focus moves it: on one item (`--entity`, a folded
  // item's on its fold, `useMassFolds`), or on a comparison's first change (`on: 'changes'`), so a change far from the
  // top is in view. Read from the drawing when the view is placed; each comparison (tagSource) starts afresh, not where
  // the last one was.
  const opening = useRef<{tables: SchemaBox[]; bounds: SchemaBox}>({tables: [], bounds: {x: 0, y: 0, width: 0, height: 0}})
  useLayoutEffect(() => {
    opening.current = {
      tables: frame.tables.filter(table => table.opacity > openingOpacity).map(table => table.box),
      bounds: {x: 0, y: 0, width, height: natural ?? frame.height},
    }
  })
  const focus = props.focusRequest?.id
  const changes = props.focusRequest?.on === 'changes'
  const start = useMemo(
    (): ScrollStart => place =>
      (focus === undefined ? undefined : focusStart(view.current, content.current, focus, place)) ??
      (changes ? changesStart(view.current, content.current, place.scale) : undefined) ??
      tablesStart(view.current, opening.current.tables, opening.current.bounds)(place),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each comparison (tagSource) starts afresh
    [changes, tagSource, focus],
  )
  const {zoom, scale} = useStageZoom(view, props.onAction, fit, {floor, start})
  // A content-sized host gets the schema's own height; zoomed in, the height it is drawn at, up to the room the host
  // allows (its stage-max-height, else the protocol's maximum), so the stage grows into the page before it pans.
  const cap = useStageHeightCap()
  useFrameFill(
    natural === undefined || !stage
      ? undefined
      : Math.ceil(Math.max(natural, Math.min(natural * scale, (cap ?? rendererLimits.maxHeight) - stage.padding)) + stage.padding),
  )
  useContentAspect(natural !== undefined && natural !== 0 ? width / natural : undefined)
  useEffect(() => {
    if (props.selectedId === null) return
    view.current?.querySelector(`[data-entity-id="${CSS.escape(props.selectedId)}"]`)?.scrollIntoView({block: 'nearest', inline: 'nearest'})
  }, [props.selectedId])
  const empty = !model.entities.length
  const linkName = linkNamer(frame)
  return (
    <div
      className="database-view pk-stage"
      ref={view}
      // The schema moves its own tables across a view change (`useFrameMorph`), not the page's glide.
      {...ownViewChange}
      data-projections-scroll="database"
      data-layout={frame.mode}
      data-zoom={zoom}
      data-diff={diff ? '' : undefined}
      data-moving={moving ? '' : undefined}
    >
      {text.probe}
      <div className="database-zoom" style={{width: width * scale, height: natural === undefined ? undefined : natural * scale}}>
        <div
          className="database-content"
          ref={content}
          data-scale={scale}
          style={{width, transform: scale === 1 ? undefined : `scale(${scale})`}}
        >
          {empty && <EmptyDomain>No database entities in this {props.comparing ? 'comparison' : 'extraction'}.</EmptyDomain>}
          {!empty && (
            <p className="sr-only" role="status">
              {tableCount} tables, {linkCount} relationships shown.
            </p>
          )}
          {/* Kept while a step has no tables, so the framing never changes while scrubbing. */}
          {frame.height > 0 && (
            <div className="database-canvas" style={{width: frame.width, height: frame.height}}>
              <svg className="database-links" width={frame.width} height={frame.height} role="group" aria-label="Relationships">
                {frame.links.map((link, index) => (
                  <Link
                    key={link.key}
                    link={link}
                    props={props}
                    name={linkName(link)}
                    focusable={frame.links.findIndex(other => other.relationship === link.relationship) === index}
                    diff={diff}
                    crosses={crossings.get(link.key) ?? []}
                  />
                ))}
                <g aria-hidden="true">
                  {raisedLinks(frame.links, props).map(link => (
                    <RaisedLink key={link.key} link={link} props={props} />
                  ))}
                </g>
              </svg>
              {frame.tables.map(table => (
                <Table key={table.change.id} table={table} props={props} diff={diff} wrap={(union ?? transition!).lines} />
              ))}
              <svg className="database-links database-arrowheads" width={frame.width} height={frame.height} aria-hidden="true">
                {/* A many-to-many relationship has no principal to point at. */}
                {frame.links
                  .filter(link => link.type !== 'many-to-many')
                  .map(link => (
                    <LinkHead key={link.key} link={link} props={props} />
                  ))}
              </svg>
            </div>
          )}
          <DatabaseTags transition={tagSource} frame={frame} props={props} minWidth={frame.width} />
          <Notice shown={Math.min(tagLimit, tagSource.tags.length)} total={tagSource.tags.length} noun="keys and indexes" />
        </div>
      </div>
    </div>
  )
}
