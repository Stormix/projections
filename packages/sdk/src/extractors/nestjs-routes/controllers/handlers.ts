// A controller's handlers: each method a request method decorator (`@Get`, `@Post`, …) decorates, with what its other
// decorators declare about the response.
import {MAX_STATUS_CODE} from '../constants.ts'
import {parameterWritten, type Method} from '../scan.ts'
import {asStr, type Expr, written} from '../syntax.ts'
import {pathsOf, versionsOf, type Paths, type Versions} from './paths.ts'
import {Enhancers, type Nest} from './nest.ts'

/** The request method decorators and the method each declares (`@Sse` declares a `GET` that streams events). */
export const METHODS: readonly (readonly [string, string])[] = [
  ['Get', 'GET'],
  ['Post', 'POST'],
  ['Put', 'PUT'],
  ['Patch', 'PATCH'],
  ['Delete', 'DELETE'],
  ['Options', 'OPTIONS'],
  ['Head', 'HEAD'],
  ['All', 'ALL'],
  ['Search', 'SEARCH'],
  ['Propfind', 'PROPFIND'],
  ['Proppatch', 'PROPPATCH'],
  ['Mkcol', 'MKCOL'],
  ['Copy', 'COPY'],
  ['Move', 'MOVE'],
  ['Lock', 'LOCK'],
  ['Unlock', 'UNLOCK'],
  ['Sse', 'GET'],
]

/** A status code: a number, or the argument as written (`HttpStatus.NO_CONTENT`). */
export type Status = {readonly code: bigint} | {readonly written: string}

/** What a number as written reads as, when it is a whole number a status code can be: digits, after an optional `+`. */
const WHOLE = /^\+?\d+$/u

function statusOf(argument: Expr): Status {
  if (argument.kind === 'number' && WHOLE.test(argument.text) && BigInt(argument.text) <= MAX_STATUS_CODE) {
    return {code: BigInt(argument.text)}
  } else if (argument.kind === 'number') return {written: argument.text}
  else return {written: written(argument)}
}

/** What `@Redirect` declares: the URL (as written when it isn't a string) and the status code. */
export interface Redirect {
  readonly url: string
  readonly status: Status | undefined
}

/** A handler: a controller method a request method decorator decorates. */
export interface Handler {
  /** The method's name. */
  readonly name: string
  /** The line of its name. */
  readonly line: number
  /** The request method its decorator declares: `GET`, `POST`, … (`ALL` for `@All`). */
  readonly method: string
  /** The decorator, as NestJS exports it: `Get`, `Sse`. */
  readonly decorator: string
  paths: Paths
  /** Its `@Version`, when it has one. */
  versions: Versions | undefined
  /** Its `@HttpCode`. */
  status: Status | undefined
  redirect: Redirect | undefined
  /** Its `@Header` decorators', `Name: value`. */
  readonly headers: string[]
  /** Its `@Render` template. */
  render: string | undefined
  readonly enhancers: Enhancers
  /** Its parameters as written, their decorators included: `@Param('id') id: string`. */
  readonly parameters: readonly string[]
  /** Its declared return type, as written. */
  readonly returns: string | undefined
  /** Request method decorators after the first, which NestJS's first (outermost) one overrides, as written. */
  readonly overridden: string[]
  /** The class it is declared in and that class's file, when the controller inherits it. */
  inherited: readonly [string, string] | undefined
  /**
   * The method that overrides it without a request method decorator (`OrdersBase.list`), when one in the controller or
   * a class between it and the controller does: NestJS then reads that method, which declares no route.
   */
  shadowed: string | undefined
}

/** A string argument's value, or the argument as written. */
function text(argument: Expr | undefined): string {
  if (argument === undefined) return ''
  else return asStr(argument) ?? written(argument)
}

/** The request method decorator NestJS exports as `exported`, and the method it declares. */
function route(exported: string | undefined): readonly [string, string] | undefined {
  return METHODS.find(([name]) => name === exported)
}

/** Records what `found`, a handler's decorator other than its request method's, declares. */
function declare(found: Handler, decorator: {text: string; arguments: readonly Expr[] | undefined}, exported: string | undefined): void {
  const args = decorator.arguments ?? []
  if (exported !== undefined && route(exported)) found.overridden.push(decorator.text)
  else if (exported === 'Version') found.versions = args[0] === undefined ? undefined : versionsOf(args[0])
  else if (exported === 'HttpCode') found.status = args[0] === undefined ? undefined : statusOf(args[0])
  else if (exported === 'Redirect') found.redirect = {url: text(args[0]), status: args[1] === undefined ? undefined : statusOf(args[1])}
  else if (exported === 'Header') found.headers.push(`${text(args[0])}: ${text(args[1])}`)
  else if (exported === 'Render') found.render = text(args[0])
}

/** The exports `declare` records. */
const DECLARING = new Set(['Version', 'HttpCode', 'Redirect', 'Header', 'Render'])

/** The handler `method` is, when a request method decorator decorates it and it isn't static. */
export function handler(method: Method, nest: Nest): Handler | undefined {
  if (method.isStatic) return undefined
  const index = method.decorators.findIndex(decorator => route(nest.export(decorator.name)) !== undefined)
  const routing = method.decorators[index]
  const routed = routing === undefined ? undefined : route(nest.export(routing.name))
  if (routing === undefined || routed === undefined) return undefined
  const [decorator, request] = routed
  const found: Handler = {
    name: method.name,
    line: method.line,
    method: request,
    decorator,
    paths: pathsOf(routing.arguments?.[0]),
    versions: undefined,
    status: undefined,
    redirect: undefined,
    headers: [],
    render: undefined,
    enhancers: new Enhancers(),
    parameters: method.parameters.map(parameterWritten),
    returns: method.returns,
    overridden: [],
    inherited: undefined,
    shadowed: undefined,
  }
  for (const [other, decorated] of method.decorators.entries()) {
    if (other === index) continue
    const exported = nest.export(decorated.name)
    if ((exported !== undefined && route(exported)) || (exported !== undefined && DECLARING.has(exported))) {
      declare(found, decorated, exported)
    } else if (!found.enhancers.add(decorated, exported)) found.enhancers.decorators.push(decorated.text)
  }
  return found
}
