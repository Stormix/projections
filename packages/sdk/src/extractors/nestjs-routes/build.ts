// The `api/v0` extraction's entities: one `route` per route a handler serves, and one `unresolved` per declaration that
// couldn't be read.
import type {BuiltExtraction} from '@githubnext/projections-sdk/extractor'
import {MAX_EXACT_STATUS, MAX_LABEL_CHARS} from './constants.ts'
import type {Enhancers, Redirect, Status} from './controllers.ts'
import {params, type Route, type Unresolved} from './routes.ts'

/** An entity of the extraction, whose `data` may hold a `bigint` anywhere a number is. */
export type Entity = BuiltExtraction['entities'][number]

/** An entity's data. */
type Data = NonNullable<Entity['data']>

/** An item's ID: its kind, its application's directory when IDs need it, then its key. */
function id(kind: string, application: string | undefined, key: string): string {
  return application ? `${kind}:${application}:${key}` : `${kind}:${key}`
}

/** A status code as data holds it: a number (exact past JavaScript's safe integers), or the argument as written. */
function status(code: Status): number | bigint | string {
  if ('written' in code) return code.written
  else return code.code > BigInt(MAX_EXACT_STATUS) ? code.code : Number(code.code)
}

/** A status code as a signature says it: the number, or the argument as written. */
function statusText(code: Status): string {
  return 'written' in code ? code.written : code.code.toString()
}

function redirect(redirected: Redirect): {url: string; status: number | bigint | string | null} {
  return {url: redirected.url, status: redirected.status === undefined ? null : status(redirected.status)}
}

/** Whether the route's versions are said beside its path rather than in it. */
function versionsBeside(route: Route): boolean {
  return route.versions.length > 0 && route.versioning !== 'URI'
}

/** What `enhancers` binds, as a signature says it: ` guards [JwtAuthGuard] pipes [ValidationPipe]`. */
function enhanced(enhancers: Enhancers): string {
  const lists: [string, readonly string[]][] = [
    ['guards', enhancers.guards],
    ['interceptors', enhancers.interceptors],
    ['pipes', enhancers.pipes],
    ['filters', enhancers.filters],
  ]
  return lists
    .filter(([, items]) => items.length)
    .map(([name, items]) => ` ${name} [${items.join(', ')}]`)
    .join('')
}

/**
 * What an unresolved declaration is and why, as one line: a handler's says what is known of its route too,
 * `the controller's path is computed: Paths.Admin; GET /${Paths.Admin}/:id guards [JwtAuthGuard]`.
 */
function unresolvedSignature(item: Unresolved): string {
  const said = `${item.reason}: ${item.text}`
  if (item.method === undefined || !item.paths.length) return said
  else return `${said}; ${item.method} ${item.paths.join(', ')}${enhanced(item.enhancers)}`
}

/** What a route reaches and what it goes through, as one line: `OrdersController.findOne guards [JwtAuthGuard]`. */
export function signature(route: Route): string {
  const {handler} = route
  let said = `${route.controller}.${handler.name}`
  const add = (name: string, items: readonly string[]) => {
    if (items.length) said += ` ${name} [${items.join(', ')}]`
  }
  if (versionsBeside(route)) add('version', route.versions)
  add('host', route.hosts)
  said += enhanced(route.enhancers)
  if (handler.status) said += ` status ${statusText(handler.status)}`
  if (handler.redirect) {
    said += ` redirect ${handler.redirect.url}`
    if (handler.redirect.status) said += ` ${statusText(handler.redirect.status)}`
  }
  for (const header of handler.headers) said += ` header ${header}`
  if (handler.render !== undefined) said += ` render ${handler.render}`
  if (handler.decorator === 'Sse') said += ' sse'
  return said
}

function evidence(file: string, line: number): NonNullable<Entity['evidence']> {
  return [{kind: 'nestjs-routes', source: file, location: {line}}]
}

const LEADING_SPACE = /^\p{White_Space}+/u
const TRAILING_SPACE = /\p{White_Space}+$/u

/** `text`'s first line, cut to `MAX_LABEL_CHARS` characters. */
function label(text: string): string {
  const [line = ''] = text.split('\n', 1)
  const first = line.replace(LEADING_SPACE, '').replace(TRAILING_SPACE, '')
  const characters = Array.from(first)
  return characters.length > MAX_LABEL_CHARS ? `${characters.slice(0, MAX_LABEL_CHARS - 1).join('')}\u2026` : first
}

/** The entity of `route`, whose key is unique among the entities. */
function routeEntity(route: Route, identity: string): Entity {
  const {handler, enhancers} = route
  return {
    id: identity,
    kind: 'route',
    label: `${route.method} ${route.path}`,
    confidence: 'authoritative',
    data: {
      signature: signature(route),
      verbs: [route.method],
      path: route.path,
      params: params(route),
      versions: [...route.versions],
      versioning: route.versioning ?? null,
      controller: route.controller,
      handler: handler.name,
      decorator: handler.decorator,
      hosts: [...route.hosts],
      guards: enhancers.guards,
      interceptors: enhancers.interceptors,
      pipes: enhancers.pipes,
      filters: enhancers.filters,
      decorators: enhancers.decorators,
      status: handler.status === undefined ? null : status(handler.status),
      redirect: handler.redirect === undefined ? null : redirect(handler.redirect),
      headers: handler.headers,
      render: handler.render ?? null,
      parameters: [...handler.parameters],
      returns: handler.returns ?? null,
      inheritedFrom: handler.inherited?.[0] ?? null,
      application: route.application,
    },
    evidence: evidence(handler.inherited?.[1] ?? route.file, handler.line),
  }
}

/** The entity of `item`, whose key is unique among the entities. */
function unresolvedEntity(item: Unresolved, identity: string, text: string): Entity {
  const data: Record<string, Data[string]> = {
    signature: unresolvedSignature(item),
    text: item.text,
    reason: item.reason,
    controller: item.controller ?? null,
    handler: item.handler ?? null,
    verbs: item.method === undefined ? [] : [item.method],
    application: item.application,
  }
  if (item.paths.length) {
    const {enhancers} = item
    Object.assign(data, {
      paths: [...item.paths],
      guards: enhancers.guards,
      interceptors: enhancers.interceptors,
      pipes: enhancers.pipes,
      filters: enhancers.filters,
      decorators: enhancers.decorators,
    })
  }
  return {
    id: identity,
    kind: 'unresolved',
    label: text,
    confidence: 'authoritative',
    data,
    evidence: evidence(item.file, item.line),
  }
}

/** UTF-8 byte order, as entities' IDs sort. */
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))

/**
 * The entities of `routes` and `unresolved`, sorted by ID; IDs name each route's application when `applications` says
 * there are several. A second route at the same key gets `#2`.
 */
export function entities(routes: readonly Route[], unresolved: readonly Unresolved[], applications: number): Entity[] {
  const named = (application: string) => (applications > 1 ? application : undefined)
  const seen = new Map<string, number>()
  const unique = (identity: string) => {
    const count = (seen.get(identity) ?? 0) + 1
    seen.set(identity, count)
    return count === 1 ? identity : `${identity} #${count}`
  }
  const drawn: Entity[] = []
  for (const route of routes) {
    let key = `${route.path} ${route.method}`
    if (versionsBeside(route)) key += ` version ${route.versions.join(',')}`
    drawn.push(routeEntity(route, unique(id('route', named(route.application), key))))
  }
  for (const item of unresolved) {
    const handled = item.controller !== undefined && item.handler !== undefined
    const text = handled ? `${item.controller}.${item.handler}` : label(item.text)
    const key = `${item.file}:${text}`
    drawn.push(unresolvedEntity(item, unique(id('unresolved', named(item.application), key)), text))
  }
  return drawn.toSorted((a, b) => byBytes(a.id, b.id))
}
