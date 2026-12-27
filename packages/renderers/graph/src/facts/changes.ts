// What a modified card lists of its data changes in the diff.
import type {Entity} from '@githubnext/projections-schemas'
import {fieldLine, fieldLines, formatValue, leafChanges, type ComparisonModel, type FieldLine} from '@githubnext/projections-renderer-kit'
import {generatedPaths, isExactNumber, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {compactNumbers} from './numbers.js'
import {compactFrom} from '../constants.js'

const isRecord = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Bulky fields a card names (`capability modules changed`) before it only counts the rest. */
const namedBulky = 2

/**
 * How a card names a data field: by its key exactly as written (`testTokens`, `payload in Payment.API`), in the code
 * font, never lowercased or split into words, since a renderer doesn't guess from a key's shape what it is. A line with
 * values draws its key as code already; a line that only says the field changed names it in code before its words
 * (`payload` `changed`, see `FieldLine.field`).
 */
const fieldSummary = (field: string, words: string): FieldLine => ({key: words, field, before: '', after: '', summary: true})

/** A JSON Pointer's segments, unescaped: `/data/methods/add~1x/basis` is `data`, `methods`, `add/x`, `basis`. */
const pointerSegments = (pointer: string) =>
  pointer
    .split('/')
    .slice(1)
    .map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'))

/** A key after a path, as `leafChanges` joins them: `methods.add`, or the key alone at the top. */
const joinKey = (path: string, key: string) => (path ? `${path}.${key}` : key)

/** A value's member `key`, when it is an object or a list. */
const member = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (Reflect.get(value, key) as unknown) : undefined

/**
 * A pointer under `/data/` as the path `leafChanges` names a place by in either version's `data`: keys joined by `.`,
 * an index into a list in brackets (`/data/methods/0/basis` is `methods[0].basis`).
 */
function placePath(segments: readonly string[], sides: readonly unknown[]): string {
  let path = ''
  let values = sides
  for (const segment of segments) {
    path = values.some(value => Array.isArray(value)) ? `${path}[${segment}]` : joinKey(path, segment)
    values = values.map(value => member(value, segment))
  }
  return path
}

/**
 * Where a modified row's generated values keep their basis (`summaryBasis`, `methods.add.basis`, as the extractions'
 * `volatile` declarations say, wildcards bound), as `leafChanges` paths: a basis's parts are hashes of the inputs, so the
 * card only names one that changed (`summaryBasis changed`), since the generated value's own change says why it was
 * regenerated.
 */
export function basisFields(model: Pick<ComparisonModel, 'before' | 'after'>, row: EntityChange<Entity>): string[] {
  const pointers = [...generatedPaths(model.before, row.before), ...generatedPaths(model.after, row.after)].map(found => found.basis)
  const paths = pointers.flatMap(pointer => {
    const [root, ...segments] = pointerSegments(pointer)
    return root === 'data' && segments.length > 0 ? [placePath(segments, [row.before?.data, row.after?.data])] : []
  })
  return [...new Set(paths)]
}

/** Whether a place's value holds a basis in `bases`: a whole method added or removed (`methods.add`) holds its basis. */
const holdsBasis = (key: string, bases: readonly string[]) =>
  bases.some(basis => basis.startsWith(`${key}.`) || basis.startsWith(`${key}[`))

/** A named place's change (`fieldSummary`): `methods.add` `added` when only After has it, `removed` when only Before does. */
function placeSummary(change: {key: string; before: unknown; after: unknown}): FieldLine {
  if (change.before === undefined) return fieldSummary(change.key, 'added')
  if (change.after === undefined) return fieldSummary(change.key, 'removed')
  return fieldSummary(change.key, 'changed')
}

/** The basis in `bases` a place lies in (`methods.add.basis` holds `methods.add.basis.input`), if any. */
const basisOf = (key: string, bases: readonly string[]) =>
  bases.find(basis => key === basis || key.startsWith(`${basis}.`) || key.startsWith(`${basis}[`))

/**
 * A modified card's data changes in the diff, leaving out the fields in `shown`, which the card draws and marks itself
 * (its size, `40K → 48K`, and its badges, labels, highlights and tags, gained and lost). Each field is named by its key
 * as written, in code (`testTokens`, see `fieldSummary`), and numbers of a thousand or more read compactly in `locale`
 * (`12K → 14K`), as precisely as it takes to tell the two apart (`1.8T → 1.83T`). A list of strings, numbers or booleans
 * shows the members it gained and lost; another list, or an object, that changed in one or two places shows each place
 * by its path with its old and new values (`payload[5].type: string → number`, `payload.Payment.API: int OrderId`). An
 * object that changed in more places is too bulky for a card: the first two such fields are named (`capabilityModules
 * changed`), any more counted in one line after them (`2 more fields changed`), and the host's details show them. A
 * generated value's basis in `bases` (see `basisFields`) is only named however few of its places changed: a field that
 * is one (`summaryBasis changed`), or one place for a basis inside a field (`methods.add.basis changed`). The fields in
 * `leading` come first, so the card's line limit never hides them. Presentation fields (`presentation`, the row's
 * from `presentationFields`) are never changes. A place's line says the field it lies in (`FieldLine.dataField`), as its
 * path or a basis's name doesn't.
 */
export function cardChanges(
  row: EntityChange<Entity>,
  shown: readonly string[] = [],
  locale?: string,
  leading: readonly string[] = [],
  bases: readonly string[] = [],
  presentation: ReadonlySet<string> = new Set(),
): FieldLine[] {
  const all = fieldLines(row, {exclude: shown, presentation})
  const lines = [...all.filter(line => leading.includes(line.key)), ...all.filter(line => !leading.includes(line.key))]
  // An exact number is a number, said exactly: never an object to name or look inside, and never compacted.
  const exact = (line: FieldLine) => [row.before, row.after].some(side => isExactNumber(side?.data?.[line.key]))
  // A field that is or holds a basis is only named when its places are too many to show, as an object is, never drawn
  // whole with its hashes.
  const bulky = (line: FieldLine) =>
    bases.includes(line.key) ||
    holdsBasis(line.key, bases) ||
    (!exact(line) && [row.before, row.after].some(side => isRecord(side?.data?.[line.key])))
  // A number of a thousand or more reads compactly, as precisely as it takes to tell its two values apart.
  const large = (text: string | undefined): text is string =>
    text !== undefined && /^-?\d+(?:\.\d+)?$/u.test(text) && Math.abs(Number(text)) >= compactFrom
  const numbers = (line: FieldLine) => {
    const compact = compactNumbers([line.before, line.after].filter(large).map(Number), locale)
    const number = (text: string | undefined) => (large(text) ? compact(Number(text)) : text)
    return {before: number(line.before), after: number(line.after)}
  }
  const summary = (key: string): FieldLine => ({key, before: '', after: '', summary: true})
  const places = (line: FieldLine): FieldLine[] | undefined => {
    // A list of strings, numbers or booleans shows the members it gained and lost instead (see `listMembers`).
    if (line.members || bases.includes(line.key) || exact(line)) return undefined
    const [before, after] = [row.before?.data?.[line.key], row.after?.data?.[line.key]]
    const nested = (Array.isArray(before) && Array.isArray(after)) || (isRecord(before) && isRecord(after))
    const found = nested ? leafChanges(before, after, line.key) : []
    // A basis inside the field is one place, only named, and so is a place that holds one (a whole method added or
    // removed, its basis with it); the other places show their values.
    const holding = found.filter(change => basisOf(change.key, bases) === undefined && holdsBasis(change.key, bases))
    const own = found.filter(change => basisOf(change.key, bases) === undefined && !holdsBasis(change.key, bases))
    const named = [
      ...[...new Set(found.flatMap(change => basisOf(change.key, bases) ?? []))].map(basis => fieldSummary(basis, 'changed')),
      ...holding.map(placeSummary),
    ]
    // A place whose two values read the same (`"1"` and `1`) would hide its change, so the whole list shows instead.
    const legible = own.every(change => change.key !== line.key && formatValue(change.before) !== formatValue(change.after))
    const count = own.length + named.length
    if (count === 0 || count > namedBulky || !legible) return undefined
    // Each place says the field it lies in, which its path doesn't (`config.port` may be a field of its own).
    const dataField = line.dataField ?? line.key
    return [...own.map(change => fieldLine(change.key, change.before, change.after)), ...named].map(place => ({...place, dataField}))
  }
  // An object changed in one or two places shows them, as a list does; one changed in more is only named.
  const placed = new Map(lines.map(line => [line, places(line)]))
  const plain = lines
    .filter(line => !bulky(line) || placed.get(line) !== undefined)
    .flatMap((line): FieldLine[] => {
      const changed = placed.get(line)
      if (changed !== undefined) return changed
      return [exact(line) ? line : {...line, ...numbers(line)}]
    })
  const objects = lines.filter(line => bulky(line) && placed.get(line) === undefined)
  const named = objects.slice(0, objects.length > namedBulky ? namedBulky - 1 : namedBulky)
  const rest = objects.length - named.length
  return [
    ...plain,
    ...named.map(line => fieldSummary(line.key, 'changed')),
    ...(rest ? [summary(`${rest} ${plain.length || named.length ? 'more ' : ''}${rest === 1 ? 'field' : 'fields'} changed`)] : []),
  ]
}
