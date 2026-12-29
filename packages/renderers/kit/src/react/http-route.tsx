// A route as the request it answers: its method in a pill, then its path (`HttpRoute`), `[GET] /api/orders/{id}`.
import {Fragment, type ReactNode} from 'react'
import {identifier as identifierAttributes} from '@githubnext/projections-renderer-sdk/presentation'
import {densityCut} from '../cut.js'
import {formatKitMessage} from '../messages.js'
import {useKitMessages} from './messages.js'
import {useHeldPane} from './shell/frame.js'
import {Replacement} from './replacement.js'
import {markTags} from './value-mark.js'
import {httpMethodSeparator, httpMethodsOf} from '../http-routes.js'

/** One method's pill. A changed method is a change pill in its hue (struck through when it leaves). */
function Verb({method, change}: {method: string; change?: 'added' | 'removed'}) {
  const Tag = (change && markTags[change]) ?? 'span'
  return (
    <Tag className="pk-http-verb" data-method={method} {...(change ? {'data-change': change} : {})}>
      <span className="pk-http-verb-text">{method}</span>
    </Tag>
  )
}

/**
 * A method's pills: one, or one for each method of a route several share (`POST|PUT`), side by side, their separator
 * said to assistive technology and kept in the text.
 */
function Verbs({method, change}: {method: string; change?: 'added' | 'removed'}) {
  const methods = httpMethodsOf(method)
  if (methods.length === 1) return <Verb method={method} {...(change ? {change} : {})} />
  return (
    <span className="pk-http-verbs">
      {methods.map((each, index) => (
        <Fragment key={each}>
          {index > 0 && <span className="sr-only">{httpMethodSeparator}</span>}
          <Verb method={each} {...(change ? {change} : {})} />
        </Fragment>
      ))}
    </span>
  )
}

/** Props of `HttpMethod`. */
export interface HttpMethodProps {
  /** The request method, as extracted (`GET`), or the methods a route shares (`POST|PUT`), a pill each. */
  method: string
  /** The method before, when it changed: drawn as the old pill struck through, an arrow, then the new one. */
  was?: string | undefined
}

/**
 * A request method in a pill, as a route leads with it (`HttpRoute` composes it with the path): a chip
 * (surface-chips.css), its fill the hue of the surface it stands on at a low strength (an added item's green, a removed
 * one's red, neutral on a neutral surface) and its edge a hairline of the text color, its method in the text color. In
 * a removed item (struck text, `pk-diff-text`, or a removed `ValueMark`) it follows the text around it, its method
 * struck through and muted on a struck chip's lighter fill. A method that changed (`was`) is
 * its old pill struck through, the kit's change arrow and its new pill (`Replacement`), each a change pill, said in
 * words; a held pane shows its own side's method alone.
 */
export function HttpMethod({method, was}: HttpMethodProps): ReactNode {
  const pane = useHeldPane()
  const messages = useKitMessages()
  if (was === undefined || was === method) return <Verbs method={method} />
  if (pane === 'before') return <Verbs method={was} />
  if (pane === 'after') return <Verbs method={method} />
  return (
    <>
      <span className="sr-only">{formatKitMessage('route.method-changed', {before: was, after: method}, messages, {isolate: false})}</span>
      <Replacement was={<Verbs method={was} change="removed" />} now={<Verbs method={method} change="added" />} />
    </>
  )
}

/** Props of `HttpRoute`. */
export interface HttpRouteProps extends HttpMethodProps {
  /** The path the route answers, as extracted (`/api/orders/{id}`). */
  path: string
}

/**
 * A route as the request it answers: its method in a pill (`HttpMethod`), then its path in the code font on one line,
 * cut short with an ellipsis where it is wider than its room, the whole route in its tooltip (in a held pane, as that
 * side has it). The cut keeps a list of routes one line a row, so it is marked a density cut (`densityCut`), which the
 * `wrap-before-cut` check passes by; for a path that wraps instead, compose `HttpMethod` with an `Identifier`. Its own
 * change (added, removed) is its container's (a `ValueList` item's, an `EntityCard`'s mark): the path takes it as the
 * text around it does, struck through when removed, and the pill keeps clear of its hue. Parse a route's label with
 * `parseHttpRoute`.
 */
export function HttpRoute({method, path, was}: HttpRouteProps) {
  const shown = useHeldPane() === 'before' && was !== undefined ? was : method
  return (
    <span className="pk-http-route" {...densityCut(`${shown} ${path}`)}>
      <HttpMethod method={method} was={was} />
      <span className="pk-http-path pk-truncate" {...identifierAttributes}>
        {path}
      </span>
    </span>
  )
}
