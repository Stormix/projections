// The graph drawn for one laid-out transition.
import {opensFocusAttribute} from '../../focus.js'
import {useMemo, useRef, useState, type CSSProperties} from 'react'
import {entityLabels, keyed, ownViewChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {RendererFocus} from '@githubnext/projections-renderer-sdk/protocol'
import {emphasisInset} from '../../border.js'
import {Notice, StatusNotice} from '../components.js'
import type {GraphCap} from '../../graph-canvas/cap.js'
import {drawing, type LaidOutGraphProps} from './drawing.js'
import {playbackFooters} from './card-growth.js'
import {useFraming, useGraphZoom} from './framing.js'
import {focusArea, type FocusArea} from '../../graph-canvas/focus.js'
import {boundariesHoldingChanges} from '../../graph-canvas/holds-changes.js'
import {EntityCard} from './entity-card.js'
import {GraphFooter, noStrip, useFocusBackOnClose, type StripRoom} from './graph-footer.js'
import {EdgeOrigins} from './edge-origins.js'
import {Arrowheads, drawnLinks, GraphLink, linkRecedes, RaisedLink, raisedLinks} from './graph-link.js'
import {GroupLabels, GroupNode} from './group-node.js'
import {BlockTray} from './block-tray.js'
import type {TransitionEdge} from '../../graph-transition.js'
import {foldsOf, provisional, useViewChange, type Drawn} from './moving-view.js'
import {useAnchoredScroll} from './anchored-scroll.js'
import {shownIn, useOpenedView} from './opened-view.js'
import {useSelectable} from '../shell/frame.js'
import {useKitMessages} from '../messages.js'
import {formatKitMessage} from '../../messages.js'
import {useDrawnPart} from '../drawn-report.js'
import {changedEnds, drawnSize} from '../../drawn.js'
import {labelledPairs} from '../../graph-canvas/relationship-fields.js'
import {useCanvasLabels} from './canvas-labels.js'
import {EdgeLabelLayer, EdgeLabelNote} from './edge-labels.js'
/** The footer's selection strip: none where nothing is selectable, else reserved where a focus can fill it, else as needed. */
function footerStrip(selectable: boolean, focusable: boolean): 'none' | 'reserved' | 'needed' {
  if (!selectable) return 'none'
  return focusable ? 'reserved' : 'needed'
}

export function LaidOutGraph(props: LaidOutGraphProps) {
  const {progress, onSelect, comparing, transition, orientation, cap} = props
  // Where nothing can be selected, the footer strip is never drawn: every pane of the view keeps the same room.
  const selectable = useSelectable()
  const messages = useKitMessages()
  const diff = props.diff && props.comparing
  // One frame per progress: what was drawn last (below) compares frames by identity.
  const target = useMemo(() => (diff ? transition.diff : transition(progress)), [diff, transition, progress])
  const {framing, bounds, flush} = useFraming(transition, diff)
  const scroller = useRef<HTMLDivElement>(null)
  // The room the footer strip, floating over the stage's foot, takes there (`GraphFooter`).
  const [strip, setStrip] = useState<StripRoom>(noStrip)
  // What was drawn last, as of the last render: a new view moves from it.
  const [drawnLast, setDrawnLast] = useState<Drawn>()
  // The synthetic relationships under the pointer and under keyboard focus, by key: the SDK rings only entities.
  const [pointed, setPointed] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  // The scope the layout shows: changing it (Changes and All) moves the cards between the two layouts.
  // Before the host's filter, every item is drawn provisionally: the first scope it chooses is drawn at once.
  const changesKey = props.scope ? `changes:${props.scope.shown.size}` : 'all'
  const scopeKey = props.filtered === false ? provisional : changesKey
  // The cards this view's folds stand for, which open out of them or fold into them as the view changes.
  const {aliases} = props
  const groups = props.scope?.groups
  const folds = useMemo(() => foldsOf(target, groups, aliases), [target, groups, aliases])
  const {
    frame: laid,
    hold,
    overflow,
    change,
    leaving,
    mix,
  } = useViewChange(scroller, drawnLast, props.anchor, transition, target, props.reducedMotion, scopeKey, folds, props.stale === true)
  // What the graph draws once settled, after its folds, scope and cap: the target frame's cards and boundaries that
  // show, each a change when changed, holding changes folded into it, or joined by a changed relationship it draws.
  const {holdsChanges} = props
  useDrawnPart(
    useMemo(() => {
      const ends = changedEnds(target.edges.filter(edge => edge.opacity > 0 && !edge.containment))
      return drawnSize(
        target.nodes.filter(node => node.opacity > 0),
        id => ends.has(id) || (holdsChanges?.(id) ?? false),
      )
    }, [target, holdsChanges]),
  )
  const {frame, sections} =
    !diff && comparing && !props.pane && props.sections
      ? playbackFooters(laid, props.sections, props.sign)
      : {frame: laid, sections: props.sections}
  const nodes = frame.nodes
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  // A relationship's endpoints are named from the revision it comes from.
  const labelsIn = useMemo(() => ({before: entityLabels(props.model.before), after: entityLabels(props.model.after)}), [props.model])
  const edges = frame.edges.filter(edge => !edge.containment && nodeById.has(edge.fromId) && nodeById.has(edge.toId))
  const shared = edges.filter(edge => edge.shared)
  const [sharedOpen, setSharedOpen] = useState(false)
  // The arrow, by key, whose relationships (an edge label's, `DrawnLink.members`) the footer offers to inspect.
  const [picking, setPicking] = useState<string | null>(null)
  const shown = props.scope?.shown
  // A layout drawn while the current props are laid out may hold items the new focus doesn't name, or more: framing
  // that focus within it would zoom the old drawing past its fit. Until its own layout arrives, it keeps the focus it
  // opened on, so its view doesn't move.
  const stale = props.stale === true
  const [opened, setOpened] = useState<{area: FocusArea | undefined; request: RendererFocus | undefined}>()
  const kept = stale ? opened : undefined
  const request = kept ? kept.request : props.focusRequest
  const area = useMemo(
    () => (kept ? kept.area : focusArea(transition, diff, props.model, request, shown)),
    [kept, transition, diff, props.model, request, shown],
  )
  if (!stale && (!opened || opened.area !== area || opened.request !== request)) setOpened({area, request})
  const drawn = nodes.map(node => ({x: node.x - node.width / 2, y: node.y - node.height / 2, width: node.width, height: node.height}))
  const {zoom, scale, borders, keep, top, bottom, moved} = useGraphZoom(
    scroller,
    framing,
    bounds,
    props.onAction,
    {area, request},
    orientation,
    drawn,
    hold,
    strip,
    overflow,
  )
  if (drawnLast?.transition !== transition || drawnLast.target !== target || drawnLast.bounds !== bounds || drawnLast.scale !== scale) {
    setDrawnLast({transition, target, bounds, scale, folds})
  }
  useAnchoredScroll(scroller, change, transition, target, bounds, scale, keep)
  // Opened on one item, until the person moves the view, only what the view shows whole is drawn, and the relationships
  // between what it draws: a line whose other end is out of view is just a line. An ID the graph doesn't present
  // (`GraphCap.around` unset) opens it as it would without one.
  const item = cap.around
  const onItem = item !== undefined && !moved
  const view = useOpenedView(scroller, onItem, bounds, scale)
  const inView = shownIn({nodes, edges, junctions: frame.junctions}, view, scale, itemCards(item, nodeById, edges))
  const draw = drawing({...props, sections}, diff, emphasisInset(borders), borders.normal, selectable, messages)
  const caption = props.focus ? props.focus.label : ''
  // A block's tray holds only the cards drawn, so a view opened on one item draws none round cards it leaves out.
  const drawnById = new Map(inView.nodes.map(node => [node.id, node] as const))
  const blockOf = new Map(frame.blocks.flatMap(block => block.members.map(id => [id, block] as const)))
  // Edge labels (`kindsAmbiguous`): each pair two kinds of relationship join is drawn as one route, with one label, where
  // a declared vocabulary names every kind; whether any pair is labelled holds for the whole comparison.
  const labelled = useMemo(() => labelledPairs(props.model), [props.model])
  const labels = useCanvasLabels({
    labelled,
    diff,
    transition,
    target,
    leaving,
    mix,
    links: drawnLinks(inView.edges, nodeById, draw, labelsIn, borders, blockOf),
    drawing: draw,
    labelsIn,
    frame: {x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height},
    context: {comparing, model: props.model, borders, nodes: inView.nodes, nodeById, blocks: frame.blocks, blockOf},
  })
  const links = labels.links
  // An edge label's arrow offers each relationship it draws; the rest are inspected directly.
  const membersOf = new Map(links.flatMap(link => (link.members ? [[link.edge.key, link.members] as const] : [])))
  const inspectEdge = (edge: TransitionEdge) => {
    if (edge.shared) setSharedOpen(true)
    // Its arrow activated again, the list of its relationships closes without choosing one.
    else if (membersOf.has(edge.key)) setPicking(current => (current === edge.key ? null : edge.key))
    else onSelect(edge.id)
  }
  // An arrow that no longer draws more than one relationship (a kind filtered out, or played past) has no list: it
  // closes, rather than reopen when the arrow draws them again.
  if (picking !== null && !membersOf.has(picking)) setPicking(null)
  const picked = picking === null ? undefined : membersOf.get(picking)
  useFocusBackOnClose(scroller, picking)
  const linkByKey = new Map(links.map(link => [link.edge.key, link] as const))
  // Each placed pill's box, by the arrow that carries it, which takes the pointer over the pill too.
  const pills = new Map(labels.placed.map(({label, box}) => [label.key, box] as const))
  const hot = new Set([pointed, focused].filter(key => key !== null))
  // Sets a key while it is entered and clears it when the same one is left.
  const track = (set: typeof setPointed, key: string) => (entered: boolean) =>
    set(current => {
      if (entered) return key
      return current === key ? null : current
    })
  // Whether a boundary holds changes is the landing's while the view moves: a card or route crossing its edge mid-move
  // doesn't flip how it is drawn.
  const holding = leaving
    ? boundariesHoldingChanges(target.nodes, target.edges, props.emphasis)
    : boundariesHoldingChanges(nodes, edges, props.emphasis)
  return (
    <div className="graph-container" data-diff={diff ? '' : undefined}>
      <div className="graph-stage">
        <div
          className="graph-scroll pk-dot-grid"
          data-projections-scroll="graph"
          // The canvas moves its own cards across a view change (`useViewChange`), not the page's glide.
          {...ownViewChange}
          {...(request?.id === undefined ? {} : {[opensFocusAttribute]: ''})}
          role="region"
          aria-label={messages['graph.scrollable']}
          aria-busy={props.busy ? 'true' : undefined}
          tabIndex={0}
          ref={scroller}
          data-zoom={zoom}
          // What reveals a card (the SDK's `revealAlong`) keeps it clear of the strip floating over the stage's foot, and
          // of what the host overlays there while no strip shows.
          style={
            {
              '--pk-fit-top': `${top}px`,
              '--pk-fit-bottom': `${bottom}px`,
              scrollPaddingBlockEnd: `max(${strip.reach}px, var(--projections-stage-inset-bottom, 0px))`,
            } as CSSProperties
          }
        >
          {!nodes.length ? (
            <div className="empty-state" role="status">
              <h3>{comparing ? messages['graph.empty-at-point'] : messages['graph.empty']}</h3>
              <p>{comparing ? messages['graph.empty-at-point-explanation'] : messages['graph.empty-explanation']}</p>
            </div>
          ) : (
            <svg
              className="graph"
              role="group"
              aria-label={formatKitMessage('graph.label', {count: nodes.length}, messages)}
              data-orientation={orientation}
              viewBox={`${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}`}
              data-scale={scale}
              style={{
                width: `${bounds.width * scale}px`,
                height: `${bounds.height * scale}px`,
                visibility: scale ? undefined : 'hidden',
                // Flush with the host's stage inset, strokes past the outermost cards draw in the drawing's padding.
                ...(overflow || flush ? {overflow: 'visible'} : {}),
              }}
            >
              {inView.nodes
                .filter(node => node.group)
                .map(node => (
                  <GroupNode key={node.id} node={node} drawing={draw} holdsChanges={holding.has(node.id)} />
                ))}
              {frame.blocks.map(block => (
                <BlockTray key={block.key} block={block} nodes={drawnById} drawing={draw} />
              ))}
              {links.map(link => {
                const synthetic = draw.props.synthetic?.(link.edge.id) ?? false
                return (
                  <GraphLink
                    key={link.edge.key}
                    link={link}
                    drawing={draw}
                    sharedOpen={link.members ? picking === link.edge.key : sharedOpen}
                    inspect={inspectEdge}
                    pill={pills.get(link.edge.key)}
                    hot={hot.has(link.edge.key)}
                    {...(synthetic ? {onPointer: track(setPointed, link.edge.key), onFocusChange: track(setFocused, link.edge.key)} : {})}
                  />
                )
              })}
              <g className="graph-links-raised" aria-hidden="true">
                {raisedLinks(links, draw, hot).map(link => (
                  <RaisedLink key={link.edge.key} link={link} drawing={draw} hot={hot.has(link.edge.key)} />
                ))}
              </g>
              {keyed(inView.junctions, point => `${point.x},${point.y}`).map(([key, point]) => (
                <circle key={key} className="graph-junction" cx={point.x} cy={point.y} r="2.5" aria-hidden="true" />
              ))}
              {/* Boundaries' headings over the relationships that cross them, whose outlines are under them. */}
              <GroupLabels groups={inView.nodes.filter(node => node.group)} drawing={draw} holding={holding} />
              {inView.nodes
                .filter(node => !node.group)
                .map(node => (
                  <EntityCard key={node.id} node={node} drawing={draw} />
                ))}
              <Arrowheads links={links} drawing={draw} junctions={frame.junctions} hot={hot} />
              <EdgeOrigins
                edges={links.map(link => ({
                  key: link.edge.key,
                  id: draw.props.synthetic?.(link.edge.id) ? undefined : link.edge.id,
                  start: link.arrow.start,
                  opacity: link.edge.opacity,
                  stroke: link.paint.stroke,
                  hot: hot.has(link.edge.key),
                  receded: linkRecedes(link, draw),
                }))}
              />
              <EdgeLabelLayer
                placed={labels.placed}
                opacityOf={key => labels.opacities.get(key) ?? 0}
                inkOf={key => linkByKey.get(key)?.paint.stroke}
                recedes={key => {
                  const link = linkByKey.get(key)
                  return link !== undefined && linkRecedes(link, draw)
                }}
              />
            </svg>
          )}
        </div>
        <GraphFooter
          caption={caption}
          strip={footerStrip(selectable, 'focus' in props)}
          shared={selectable ? shared : []}
          nodeById={nodeById}
          sharedOpen={sharedOpen}
          setSharedOpen={setSharedOpen}
          onSelect={onSelect}
          onRoom={setStrip}
          picked={picked}
          onPicked={() => setPicking(null)}
        />
      </div>
      {/* Under the stage, which starts at the frame's top as every renderer's content does. */}
      <EdgeLabelNote hidden={labels.hidden} reserved={labelled} />
      {/* Opened on one item, the notice is drawn from the first paint, before the view is measured, so the band it takes
          never shrinks the stage the item was framed in. */}
      {onItem ? (
        <OpenedNotice shown={inView.nodes.length} total={cap.total} label={itemLabel(props.model, item)} />
      ) : (
        <Notice shown={cap.include.size} total={cap.total} noun="entities">
          {leftOut(cap)}
        </Notice>
      )}
    </div>
  )
}

/**
 * What a view opened on one item shows, in words: how many entities it draws of how many the graph presents, focused on
 * the item and, when it draws any, its neighbors. Nothing when it draws every one.
 */
function OpenedNotice({shown, total, label}: {shown: number; total: number; label: string}) {
  // Drawn whatever it says, and hidden when it draws every one, so its band never moves the stage the item is framed in.
  return (
    <StatusNotice {...(total <= shown ? {className: 'graph-notice-reserved'} : {})}>
      Showing {shown.toLocaleString()} of {total.toLocaleString()} entities, focused on {focusedOn(shown, label)}.
    </StatusNotice>
  )
}

/** The cards a view opened on `item` keeps wherever they are: an entity's own, or a relationship's two ends. */
function itemCards(item: string | undefined, nodeById: ReadonlyMap<string, unknown>, edges: readonly TransitionEdge[]): Set<string> {
  if (item === undefined) return new Set()
  if (nodeById.has(item)) return new Set([item])
  return new Set(edges.flatMap(edge => (edge.id === item ? [edge.fromId, edge.toId] : [])))
}

/** What a view opened on one item is focused on: the item alone when it draws nothing else, else it and its neighbors. */
function focusedOn(shown: number, label: string): string {
  if (shown <= 1) return label
  return `${label} and its neighbors`
}

/** The name of the item a view opened on: its entity's label, else its ID. */
function itemLabel(model: LaidOutGraphProps['model'], id: string | undefined): string {
  const row = model.entities.find(entity => entity.id === id)
  return (row?.after ?? row?.before)?.label ?? id ?? ''
}

/** What a capped graph kept and what it left out, in words. */
function leftOut(cap: GraphCap): string {
  const count = (value: number, one: string, many: string) => `${value.toLocaleString()} ${value === 1 ? one : many}`
  const changes = cap.changesLeftOut ? ` (${count(cap.changesLeftOut, 'change', 'changes')})` : ''
  const relationships = cap.relationshipsLeftOut ? ` and ${count(cap.relationshipsLeftOut, 'relationship', 'relationships')}` : ''
  return `Changes come first, then the most connected entities with the relationships among them; left out are ${count(cap.leftOut, 'entity', 'entities')}${changes}${relationships}.`
}
