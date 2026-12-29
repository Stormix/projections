// A route's parts drawn inside its row: a disclosure of what it contains that isn't a route of its own.
import {useCallback, useMemo, useState} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {isAnnounced, isChanged, isDrawn, type ChangesScope, type ComparisonModel} from '@githubnext/projections-renderer-kit'
import {
  BreakableText,
  ChangeFooter,
  Interactive,
  LabelText,
  Prose,
  useDrawnItem,
  useSelectControl,
} from '@githubnext/projections-renderer-kit/react'
import {
  identifier,
  labelRuns,
  runsFormat,
  type EntityChange,
  type PresentationFields,
} from '@githubnext/projections-renderer-sdk/presentation'
import type {SectionId} from './sections.js'
import {partGroups, partsSummary, routeParts, routePartPlaces, type RouteParts} from './route-parts.js'
import {Attributes} from './attributes-view.js'
import {DataChanges} from './data-changes-view.js'
import {DiffSignature, RevisionSignature} from './signature-view.js'
import type {Side} from './signature.js'
import {reasonText, type Compatibility} from './compatibility.js'
import {CompatibilityFooter} from './compatibility-view.js'
import {PreviousLabel} from './label-view.js'
import {sharedRoutePrefix} from './routes.js'

/** The path prefix the routes of the revision shown share, its routes' parts left out: they are not paths. */
export function routesPrefix(model: ComparisonModel, sections: ReadonlyMap<string, SectionId>, side: Side): string | undefined {
  const parts = routePartPlaces(model[side])
  return sharedRoutePrefix(model[side].entities.filter(entity => sections.get(entity.id) === 'routes' && !parts.has(entity.id)))
}

/** Whether **Breaking only** keeps a row: it breaks consumers, or one of its parts does. */
export function breaksWithParts(row: EntityChange<Entity>, parts: RouteParts, compatibility: Compatibility | undefined): boolean {
  const breaking = (id: string) => compatibility?.changes.get(id)?.level === 'breaking'
  return breaking(row.id) || Boolean(parts.of.get(row.id)?.some(part => breaking(part.id)))
}

/**
 * The comparison's route parts, and the Changes scope and list cap as the rows see them: a route shows, and counts as a
 * change, when one of its parts does, so a scope that selects only a parameter still draws the operation holding it.
 */
export function useRouteParts(model: ComparisonModel, side: Side | undefined, scope: ChangesScope | undefined) {
  const parts = useMemo(() => routeParts(model, side), [model, side])
  const effectiveScope = useMemo(() => {
    if (!scope) return undefined
    const shown = new Set(scope.shown)
    const changes = new Set(scope.changes)
    for (const [part, route] of parts.routes) {
      if (shown.has(part)) shown.add(route)
      if (changes.has(part)) changes.add(route)
    }
    return {...scope, shown, changes}
  }, [scope, parts])
  const capChanges = useMemo(() => {
    const changes = new Set(effectiveScope?.changes ?? model.entities.filter(isChanged).map(row => row.id))
    for (const [part, route] of parts.routes) if (changes.has(part)) changes.add(route)
    return changes
  }, [effectiveScope, model, parts])
  return {parts, effectiveScope, capChanges}
}

export interface PartOptions {
  side: Side
  diff: boolean
  comparing: boolean
  emphasis: (row: EntityChange<Entity>) => number
  compatibility: Compatibility | undefined
  onSelect: (id: string) => void
  selectedId: string | null
  /** The host's selection count (`RendererProps.selectionVersion`): each host selection counts, even of the same item. */
  selectionVersion: number
  /** The comparison's presentation fields (`presentationFields`), which a part's changes never show. */
  presentation: PresentationFields
}

/** Whether a route's parts disclosure is open, how to toggle it, and the parts its route presents while it is closed. */
export interface RoutePartsDisclosure {
  open: boolean
  toggle: (open: boolean) => void
  /** Every part the route holds while the disclosure is closed (none while open): its row presents them to the host. */
  presents: readonly string[]
}

/**
 * Whether a route's parts disclosure is open. It opens at first when a part is modified in place, changes while its route
 * doesn't, is classified, or is selected; so a part added or removed with its route, which the route's own signature
 * already shows, waits to be opened. Then it stays as last toggled, until the selection changes or the host selects
 * again (`selectionVersion`, which counts selections drawn together, or of the same item): then it opens when the
 * selection is one of its parts. Closed, its route's row presents its parts (`presents`, the row's
 * `data-entity-aliases`), so the host's selection, hover and filter of one find the row that holds it.
 */
export function useRoutePartsDisclosure(
  route: EntityChange<Entity>,
  parts: RouteParts,
  {selectedId, selectionVersion, compatibility}: Pick<PartOptions, 'selectedId' | 'selectionVersion' | 'compatibility'>,
): RoutePartsDisclosure {
  const all = useMemo(() => parts.of.get(route.id) ?? [], [parts, route.id])
  const changed = all.filter(isChanged)
  const hasSelection = all.some(row => row.id === selectedId)
  const initialOpen =
    changed.some(row => row.before && row.after) ||
    (!isChanged(route) && changed.length > 0) ||
    changed.some(row => compatibility?.changes.has(row.id)) ||
    hasSelection
  const [state, setState] = useState({selection: selectedId, version: selectionVersion, open: initialOpen})
  const selectionChanged = state.selection !== selectedId || state.version !== selectionVersion
  if (selectionChanged) setState({selection: selectedId, version: selectionVersion, open: hasSelection || state.open})
  const open = selectionChanged ? hasSelection || state.open : state.open
  const toggle = useCallback((next: boolean) => setState(previous => (previous.open === next ? previous : {...previous, open: next})), [])
  const presents = useMemo(() => (open ? [] : all.map(row => row.id)), [open, all])
  return {open, toggle, presents}
}

/**
 * A route's parts, in a disclosure named for the kinds it holds (`Parameters and properties`) and counting its changes,
 * open or closed as `disclosure` says (`useRoutePartsDisclosure`). In a still image (`Interactive`) nothing can open it:
 * what it says stands as text in its summary's place, with the parts under it when it is open.
 */
export function RoutePartList({
  route,
  parts,
  disclosure,
  ...options
}: {route: EntityChange<Entity>; parts: RouteParts; disclosure: RoutePartsDisclosure} & PartOptions) {
  const {side, diff} = options
  const {open, toggle} = disclosure
  const all = parts.of.get(route.id) ?? []
  const changedCount = all.filter(isChanged).length
  const groups = useMemo(() => partGroups(parts.inside.get(route.id) ?? [], diff ? undefined : side), [parts, route.id, diff, side])
  if (!all.length) return null
  const titled = groups.length > 1
  const summary = `${partsSummary(groups)}${changedCount > 0 ? ` (${changedCount} changed)` : ''}`
  const body = open && (
    <div className="api-route-parts-body">
      {groups.map(group => (
        <div key={group.kind} className="api-route-part-group" role="group" aria-label={group.title}>
          {titled && (
            <p className="api-route-part-kind" aria-hidden="true">
              {group.title}
            </p>
          )}
          {group.rows.map(row => (
            <RoutePart key={row.id} row={row} parts={parts} {...options} />
          ))}
        </div>
      ))}
    </div>
  )
  return (
    <Interactive
      still={
        <div className="api-route-parts" data-still="">
          <p className="api-route-parts-summary">{summary}</p>
          {body}
        </div>
      }
    >
      <details className="api-route-parts" open={open} onToggle={event => toggle(event.currentTarget.open)}>
        <summary
          onClick={event => {
            // The disclosure is controlled: a click (or Enter or Space on it) toggles its state in the same task, so a
            // selection that follows at once never meets an open attribute its state hasn't caught up with.
            event.preventDefault()
            toggle(!open)
          }}
        >
          {summary}
        </summary>
        {body}
      </details>
    </Interactive>
  )
}

/** One part: its name, signature and attributes, its changes and classification, then the parts it holds, set in. */
function RoutePart({row, parts, ...options}: {row: EntityChange<Entity>; parts: RouteParts} & PartOptions) {
  const {side, diff, comparing, emphasis: emphasisOf, compatibility, onSelect, selectedId, presentation} = options
  const select = useSelectControl()
  useDrawnItem(isChanged(row))
  const emphasis = emphasisOf(row)
  const classified = compatibility?.changes.get(row.id)
  const inside = parts.inside.get(row.id) ?? []
  const entity = (diff ? (row.after ?? row.before) : row[side]) ?? row.after ?? row.before
  return (
    <div className="api-route-part" data-entity-id={row.id}>
      {entity && (
        <span className="api-route-part-head">
          {diff && row.before && row.after && row.before.label !== row.after.label && (
            <span className="api-previous-label">
              <span className="sr-only">Previously </span>
              <PreviousLabel previous={row.before} />
              <span aria-hidden="true"> →</span>
            </span>
          )}
          <PartName entity={entity} select={select(selectedId === row.id)} onClick={() => onSelect(row.id)} />
        </span>
      )}
      {diff ? <DiffSignature row={row} /> : <RevisionSignature row={row} side={side} emphasized={emphasis > 0} />}
      <Attributes row={row} side={diff ? undefined : side} emphasized={emphasis > 0} />
      {diff && <DataChanges row={row} emphasis={emphasis} presentation={presentation.of('entities', row.before, row.after)} />}
      {diff && classified && (
        <p
          className="api-compatibility-reason"
          data-compatibility={classified.level}
          style={{visibility: isDrawn(emphasis) ? 'visible' : 'hidden', opacity: Math.min(1, emphasis)}}
          aria-hidden={!isAnnounced(emphasis)}
        >
          <Prose>{reasonText(classified)}</Prose>
        </p>
      )}
      {comparing &&
        isChanged(row) &&
        (compatibility ? (
          <CompatibilityFooter row={row} emphasis={emphasis} classified={classified} diff={diff} />
        ) : (
          <ChangeFooter className="api-declaration-footer" change={row} emphasis={emphasis} />
        ))}
      {inside.length > 0 && (
        <div className="api-route-part-inside">
          {inside.map(part => (
            <RoutePart key={part.id} row={part} parts={parts} {...options} />
          ))}
        </div>
      )}
    </div>
  )
}

/** A part's name, as a declaration's is set: in the code font whole, breaking where data text breaks, or run by run. */
function PartName({
  entity,
  select,
  onClick,
}: {
  entity: Entity
  select: ReturnType<ReturnType<typeof useSelectControl>>
  onClick: () => void
}) {
  const runs = labelRuns(entity)
  const code = runsFormat(runs) === 'code'
  return (
    <button
      type="button"
      className="entity-link api-route-part-name"
      {...(code ? identifier : {})}
      title={entity.label}
      {...select}
      onClick={onClick}
    >
      {code ? <BreakableText text={entity.label} title={entity.label} /> : <LabelText runs={runs} />}
    </button>
  )
}
