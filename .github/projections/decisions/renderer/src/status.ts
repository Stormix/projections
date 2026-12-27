import {statusLine, statusParts, type ComparisonModel, type StatusPart} from '@githubnext/projections-sdk/kit'
import {STATUS_CHANGE_FIELDS, STATUS_CHANGE_WORDS} from './constants.js'
import {isRecord, same} from './data.js'

type Row = ComparisonModel['entities'][number]
type Entity = NonNullable<Row['after']>

const statusOf = (entity: Entity) => (typeof entity.data?.status === 'string' ? entity.data.status : '')

/** What a record holds besides its status change: its kind, title and every `data` field a status change doesn't bring. */
function rest(entity: Entity) {
  const data = Object.entries(entity.data ?? {}).filter(([key]) => !STATUS_CHANGE_FIELDS.has(key))
  return {kind: entity.kind, label: entity.label, data: Object.fromEntries(data)}
}

/**
 * A changed record's footer in the words of decision records, one icon and one string: a record whose status changed
 * says the status it moved to (`Superseded`, `Accepted`, `Proposed again`) in place of `Modified`, with the modified
 * icon and hue, since it is one. A status change brings its `STATUS_CHANGE_FIELDS` with it; a record edited otherwise
 * as well says both (`Superseded and modified`), so an edit never hides behind its status change. A rename is said
 * first (`Renamed and superseded`). Undefined, so the card says the generic words, for anything else: an added or
 * removed record, an edit without a status change, a status outside the format's, and a governed path.
 */
export function recordStatus(row: Row): StatusPart | undefined {
  const {before, after} = row
  if (row.status !== 'modified' || !before || !after || !isRecord(before) || !isRecord(after)) return undefined
  const now = statusOf(after)
  if (statusOf(before) === now || !Object.hasOwn(STATUS_CHANGE_WORDS, now)) return undefined
  const worded = (part: StatusPart) => ({...part, label: STATUS_CHANGE_WORDS[now] ?? part.label})
  const edited = !same(rest(before), rest(after))
  const parts = statusParts(row).flatMap(part => {
    if (part.status !== 'modified') return [part]
    else if (edited) return [worded(part), part]
    else return [worded(part)]
  })
  return statusLine(parts)
}
