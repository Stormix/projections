import {isExactNumber} from '@githubnext/projections-renderer-sdk/presentation'

/** Whether a value is an object of fields: not null, and not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Python's names for JSON's literals. */
const pythonLiterals: Readonly<Record<string, string>> = {null: 'None', true: 'True', false: 'False'}

/** How `Q` joins its children, by its `_connector`. */
const connectors: Readonly<Record<string, string>> = {AND: ', ', OR: ' | ', XOR: ' ^ '}

/** Python's operators a source text may join its terms with, which a join of its own then groups. */
const operators = /[|^&]/u

/** A value in Python, and whether it joins terms with an operator (`Q(a=1) | Q(b=2)`), which a join around it groups. */
interface Python {
  text: string
  compound: boolean
}

/** A child of a `Q`: a `lookup=value` keyword, or a nested expression. */
type Child = {lookup: string} | {nested: Python}

const simple = (text: string): Python => ({text, compound: false})

/**
 * A Django condition (an index's or unique constraint's `condition`, a deconstructed `Q`) in Django's own syntax:
 * `Q(archived=False)`, `~(Q(latest=True) | Q(position=0))`. `undefined` for one it can't read.
 */
export function djangoCondition(value: unknown): string | undefined {
  return pythonValue(value)?.text
}

/**
 * A value of a Django expression, in Python as its source writes it: `False`, `'open'`, `Q(archived=False)`, `F('end')`,
 * and an exact number as its number (`9223372036854775807`).
 * A run-time deconstruction (`django-schema`) is its `expression` path with `args` and `kwargs`; a migration's call
 * (`django-migrations`) is its `call` with any `args` and `kwargs`; source text a migration doesn't read is its
 * `expression` alone, drawn as written. `undefined` for anything else, so the row draws no predicate rather than a
 * wrong one.
 */
function pythonValue(value: unknown): Python | undefined {
  if (value === null || typeof value === 'boolean') return simple(pythonLiterals[String(value)] ?? '')
  if (typeof value === 'number') return simple(String(value))
  if (isExactNumber(value)) return simple(value.exactNumber)
  if (typeof value === 'string') return simple(`'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`)
  if (Array.isArray(value)) return listOf(value)
  if (!isRecord(value)) return undefined
  const {expression, call: called, args = [], kwargs = {}} = value
  const source = typeof expression === 'string' && value.args === undefined && value.kwargs === undefined
  if (source) return {text: expression, compound: operators.test(expression)}
  const path = typeof expression === 'string' ? expression : called
  if (typeof path !== 'string' || !Array.isArray(args) || !isRecord(kwargs)) return undefined
  const name = path.slice(path.lastIndexOf('.') + 1)
  if (name === 'Q') return q(args, kwargs)
  return call(name, args, kwargs)
}

/** Each of `values` in Python, or `undefined` if any doesn't read. */
function allOf(values: unknown[]): string[] | undefined {
  const shown = values.map(item => pythonValue(item)?.text).filter(text => text !== undefined)
  return shown.length === values.length ? shown : undefined
}

function listOf(values: unknown[]): Python | undefined {
  const shown = allOf(values)
  return shown && simple(`[${shown.join(', ')}]`)
}

/** `key=value` for a keyword argument or a lookup, if the value reads. */
function keyword(key: unknown, value: unknown): string | undefined {
  const shown = pythonValue(value)
  return typeof key === 'string' && shown ? `${key}=${shown.text}` : undefined
}

/** A call with its positional and keyword arguments: `F('end')`. */
function call(name: string, args: unknown[], kwargs: Record<string, unknown>): Python | undefined {
  const positional = allOf(args)
  const named = Object.entries(kwargs).map(([key, value]) => keyword(key, value))
  const shown = named.filter(part => part !== undefined)
  if (!positional || shown.length < named.length) return undefined
  return simple(`${name}(${[...positional, ...shown].join(', ')})`)
}

/** A child of a `Q`: a `(lookup, value)` pair as a keyword, anything else a nested expression. */
function child(value: unknown): Child | undefined {
  if (!Array.isArray(value) || value.length !== 2) {
    const nested = pythonValue(value)
    return nested && {nested}
  }
  const lookup = keyword(value[0], value[1])
  if (lookup === undefined) return undefined
  return {lookup}
}

/** A `Q` child as a join with `|` or `^` shows it: a lookup as its own `Q`, an expression grouped when it joins terms. */
function joined(each: Child): string {
  if ('lookup' in each) return `Q(${each.lookup})`
  if (each.nested.compound) return `(${each.nested.text})`
  return each.nested.text
}

/** An AND of children, one `Q` of them: nested expressions first, then the lookups, as Python's arguments go. */
function allTogether(children: Child[]): Python {
  const nested = children.flatMap(each => ('nested' in each ? [each.nested.text] : []))
  const lookups = children.flatMap(each => ('lookup' in each ? [each.lookup] : []))
  return simple(`Q(${[...nested, ...lookups].join(connectors.AND)})`)
}

/**
 * A `Q`, as its lookups read (`Q(archived=False)`): children joined by `|` or `^` are a `Q` each, a compound one
 * grouped, since `^` binds tighter than `|`; a negated one leads with `~`.
 */
function q(args: unknown[], kwargs: Record<string, unknown>): Python | undefined {
  const {_connector: connector = 'AND', _negated: negated = false, ...lookups} = kwargs
  const joiner = typeof connector === 'string' ? connectors[connector] : undefined
  if (joiner === undefined || typeof negated !== 'boolean') return undefined
  const read = [...args, ...Object.entries(lookups)].map(child)
  const children = read.filter(each => each !== undefined)
  if (children.length < read.length) return undefined
  const own = joiner === connectors.AND ? allTogether(children) : {text: children.map(joined).join(joiner), compound: children.length > 1}
  if (!negated) return own
  if (own.compound) return simple(`~(${own.text})`)
  return simple(`~${own.text}`)
}
