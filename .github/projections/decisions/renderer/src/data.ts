import type {Entity} from '@githubnext/projections-sdk/kit'
import {PATH_ID_PREFIX, PATH_KIND} from './constants.js'

/** A rejected alternative and why, as the record's Rejected alternatives section gives it. */
export interface Alternative {
  alternative: string
  reason?: string | undefined
}

/** A `links` entry that names a repository path, and whether the revision has it. */
export interface LocalLink {
  link: string
  exists: boolean
}

/** What a card draws of a record: the extraction's `data`, every field read defensively. */
export interface DecisionRecord {
  id: string
  title: string
  status: string
  kind: string
  date: string
  file: string
  decision: string
  supersedes: string[]
  supersededBy: string[]
  links: string[]
  paths: string[]
  keywords: string[]
  alternatives: Alternative[]
  localLinks: LocalLink[]
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

function alternativesOf(value: unknown): Alternative[] {
  if (!Array.isArray(value)) return []
  const items: unknown[] = value
  return items.flatMap(item => {
    if (typeof item !== 'object' || item === null || !('alternative' in item)) return []
    const {alternative} = item
    const reason = 'reason' in item && typeof item.reason === 'string' ? item.reason : undefined
    if (typeof alternative !== 'string') return []
    return [{alternative, reason}]
  })
}

function localLinksOf(value: unknown): LocalLink[] {
  if (!Array.isArray(value)) return []
  const items: unknown[] = value
  return items.flatMap(item => {
    if (typeof item !== 'object' || item === null || !('link' in item) || !('exists' in item)) return []
    const {link, exists} = item
    if (typeof link !== 'string' || typeof exists !== 'boolean') return []
    else return [{link, exists}]
  })
}

/** Whether an entity is a decision record rather than a governed path. */
export const isRecord = (entity: Entity | undefined) => entity !== undefined && entity.kind !== PATH_KIND

/** A record's fields, from its entity. */
export function recordOf(entity: Entity): DecisionRecord {
  const data = entity.data ?? {}
  return {
    id: text(data.id) || entity.id,
    title: text(data.title) || entity.label,
    status: text(data.status),
    kind: text(data.kind) || entity.kind,
    date: text(data.date),
    file: text(data.file),
    decision: text(data.decision),
    supersedes: strings(data.supersedes),
    supersededBy: strings(data.supersededBy),
    links: strings(data.links),
    paths: strings(data.paths),
    keywords: strings(data.keywords),
    alternatives: alternativesOf(data.alternatives),
    localLinks: localLinksOf(data.localLinks),
  }
}

/** The ID of the path entity for a glob a record governs. */
export const pathId = (glob: string) => `${PATH_ID_PREFIX}${glob}`

/** The repository file a repository-relative link names: without its fragment or a leading `./`. */
export const linkedFile = (link: string) => (link.split('#')[0] ?? '').replace(/^(?:\.\/)+/u, '')

/** The part of a file a link points to, its fragment with its `#` (`#why`), or empty when it points to the whole file. */
export const linkFragment = (link: string) => {
  const at = link.indexOf('#')
  if (at < 0) return ''
  else return link.slice(at)
}

/** A rejected alternative as one line of text: the alternative, then its reason. */
export const alternativeText = (item: Alternative) => (item.reason ? `${item.alternative}: ${item.reason}` : item.alternative)

/** Two values the same, compared as JSON (the extraction's values are JSON). */
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
