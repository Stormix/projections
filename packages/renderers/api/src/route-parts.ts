// A route's parts: what a route-kind declaration contains that isn't a route itself, drawn inside its row.
import type {Entity, Extraction} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {ComparisonModel} from '@githubnext/projections-renderer-kit'
import {isRouteKind} from './sections.js'

/** Where one revision's part is: the route whose row it is drawn in, and what directly contains it (that route or another part). */
export interface PartPlace {
  route: string
  parent: string
}

/**
 * Each of one revision's route parts, by entity ID. The decision is the contained entity's kind: a route kind
 * (`isRouteKind`: an operation, webhook, route, scope, mount, …) is a route of its own and a row, whatever contains it,
 * so a Rails scope's routes stay rows; any other kind with a route among its containers (`contains`) is a part of the
 * nearest one (an operation's parameters, its request body's and responses' properties, and anything those contain).
 */
export function routePartPlaces(extraction: Pick<Extraction, 'entities' | 'relationships'>): Map<string, PartPlace> {
  const kinds = new Map(extraction.entities.map(entity => [entity.id, entity.kind]))
  const parents = new Map<string, string>()
  for (const relationship of extraction.relationships) {
    if (relationship.kind === 'contains' && !parents.has(relationship.to)) parents.set(relationship.to, relationship.from)
  }
  const places = new Map<string, PartPlace>()
  for (const [id, kind] of kinds) {
    if (isRouteKind(kind)) continue
    const route = nearestRoute(id, parents, kinds)
    const parent = parents.get(id)
    if (route !== undefined && parent !== undefined) places.set(id, {route, parent})
  }
  return places
}

/** The nearest route-kind declaration containing `id`, if any, stopping at a cycle or a container the revision lacks. */
function nearestRoute(id: string, parents: ReadonlyMap<string, string>, kinds: ReadonlyMap<string, string>): string | undefined {
  const seen = new Set([id])
  for (let up = parents.get(id); up !== undefined && kinds.has(up) && !seen.has(up); up = parents.get(up)) {
    if (isRouteKind(kinds.get(up) ?? '')) return up
    seen.add(up)
  }
  return undefined
}

/** A comparison's route parts as rows: each part row's route row, and what each route or part row directly holds. */
export interface RouteParts {
  /** The route row each part row is drawn in, by the part's row ID. */
  routes: ReadonlyMap<string, string>
  /** Each route's parts at any depth, in the model's order. */
  of: ReadonlyMap<string, EntityChange<Entity>[]>
  /** The part rows directly inside each route or part row, in the model's order. */
  inside: ReadonlyMap<string, EntityChange<Entity>[]>
}

/**
 * The comparison's route parts, each placed by the revision shown: a pane's (`side`), or in the diff After's, Before's
 * for a removed part, as a row's section is.
 */
export function routeParts(model: ComparisonModel, side: 'before' | 'after' | undefined): RouteParts {
  const places = {before: routePartPlaces(model.before), after: routePartPlaces(model.after)}
  const routes = new Map<string, string>()
  const of = new Map<string, EntityChange<Entity>[]>()
  const inside = new Map<string, EntityChange<Entity>[]>()
  const add = (map: Map<string, EntityChange<Entity>[]>, key: string, row: EntityChange<Entity>) => {
    const rows = map.get(key) ?? []
    rows.push(row)
    map.set(key, rows)
  }
  const parents = new Map<string, string>()
  for (const row of model.entities) {
    const revision = side ?? (row.after ? 'after' : 'before')
    const entity = row[revision]
    const place = entity && places[revision].get(entity.id)
    const route = place && model.entityRow[revision].get(place.route)
    const parent = place && model.entityRow[revision].get(place.parent)
    if (!route || !parent) continue
    routes.set(row.id, route)
    parents.set(row.id, parent)
    add(of, route, row)
  }
  // Placed by different revisions, a removed part's container can be a row of its own now, or a part of another route:
  // then it is drawn directly in its own route, so every part is reachable from the route that counts it.
  for (const row of model.entities) {
    const route = routes.get(row.id)
    const parent = parents.get(row.id)
    if (route === undefined || parent === undefined) continue
    add(inside, parent === route || routes.get(parent) === route ? parent : route, row)
  }
  return {routes, of, inside}
}

/**
 * What each kind of part is called where a route lists them, in the order a route lists them: an OpenAPI operation's
 * parameters, then what its request body and responses declare in place, then the rest of OpenAPI's vocabulary.
 */
const partTitles: ReadonlyMap<string, string> = new Map([
  ['parameter', 'Parameters'],
  ['request-body', 'Request body'],
  ['property', 'Properties'],
  ['response', 'Responses'],
  ['header', 'Headers'],
  ['callback', 'Callbacks'],
  ['link', 'Links'],
  ['example', 'Examples'],
])

/** A part kind's title: its own (`partTitles`), or else the kind as written (`media-type`). */
export function partTitle(kind: string): string {
  return partTitles.get(kind) ?? kind
}

/** One kind of a route's parts, as its row lists them. */
export interface PartGroup {
  kind: string
  title: string
  rows: EntityChange<Entity>[]
}

/** A route's direct parts by kind: known kinds in `partTitles` order, then any other kind in name order. */
export function partGroups(rows: readonly EntityChange<Entity>[], side: 'before' | 'after' | undefined): PartGroup[] {
  const byKind = new Map<string, EntityChange<Entity>[]>()
  for (const row of rows) {
    const entity = (side && row[side]) ?? row.after ?? row.before
    if (!entity) continue
    byKind.set(entity.kind, [...(byKind.get(entity.kind) ?? []), row])
  }
  const order = [...partTitles.keys()]
  const rank = (kind: string) => {
    const known = order.indexOf(kind)
    return known === -1 ? order.length : known
  }
  return [...byKind.keys()]
    .toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'en'))
    .map(kind => ({kind, title: partTitle(kind), rows: byKind.get(kind) ?? []}))
}

/** What a route's parts disclosure is called: the titles of the kinds it holds, as a list (`Parameters and properties`). */
export function partsSummary(groups: readonly PartGroup[]): string {
  const titles = groups.map((group, index) => (index === 0 ? group.title : group.title.toLowerCase()))
  return new Intl.ListFormat('en', {style: 'long', type: 'conjunction'}).format(titles)
}
