// The decisions renderer's fixed values: the extraction's kinds and the words its cards use. The extraction's own
// constants are in ../../constants.mjs.

/** The entity kinds of a record (`RECORD_KINDS`, and `record` for one whose kind is missing or unknown). */
export const RECORD_KINDS = ['decision', 'invariant', 'principle', 'record'] as const

/** The entity kind of a governed path, and the prefix of its ID. */
export const PATH_KIND = 'path'
export const PATH_ID_PREFIX = 'path:'

/** A record's kind as its card names it, above its title. */
export const KIND_WORDS: Record<string, string> = {
  decision: 'Decision',
  invariant: 'Invariant',
  principle: 'Principle',
  record: 'Record',
}

/** A record's status in words. A status outside these is shown as written. */
export const STATUS_WORDS: Record<string, string> = {
  accepted: 'Accepted',
  proposed: 'Proposed',
  superseded: 'Superseded',
}

/**
 * A status change in a card's footer, in place of the generic `Modified`: the status the record moved to, in the
 * format's terms (proposed, accepted, superseded). Moving back to proposed is a step back, so it says so. A status
 * outside these keeps the generic word.
 */
export const STATUS_CHANGE_WORDS: Record<string, string> = {
  accepted: 'Accepted',
  proposed: 'Proposed again',
  superseded: 'Superseded',
}

/**
 * The `data` fields a status change brings with it, which leave it worded as the status change alone: the records
 * that supersede it (a record is superseded exactly when it names them) and its date (the day it last changed). A
 * change to any other field is an edit as well, which the footer adds (`Superseded and modified`).
 */
export const STATUS_CHANGE_FIELDS = new Set(['status', 'supersededBy', 'date'])

/** The labels of a card's facts, in the order it lists them. */
export const LABELS = {
  supersedes: 'Supersedes',
  supersededBy: 'Superseded by',
  links: 'Links',
  paths: 'Governs',
  keywords: 'Keywords',
  file: 'File',
  alternatives: 'Rejected alternatives',
} as const

/** The grid's accessible name. */
export const GRID_LABEL = 'Decision records'

/** How a fold of the records the Changes scope leaves out names them ("12 unchanged records"). */
export const FOLD_WORDS = {noun: 'records', singular: 'record'}

/** What a revision without records shows. */
export const NO_RECORDS = 'This revision has no decision records.'

/** A governed path's facts a modified path row shows, with their labels. */
export const PATH_FIELDS: Record<string, string> = {exists: 'Exists', matches: 'Matches a file'}

/** What a link that names a repository path says where the revision gained or lost what it names. */
export const LINK_EXISTS = 'Exists'

/** A yes-or-no fact's values in words. */
export const YES_NO: Record<string, string> = {true: 'yes', false: 'no'}

/** What a card says of a record whose Decision section has no text. */
export const NO_DECISION = 'No Decision text.'

/**
 * The `data` fields a card draws in its own words. Any other field (the section headings, what each link resolves to)
 * is listed by name only where it changed (`fieldLines`).
 */
export const DRAWN_FIELDS = new Set([
  'id',
  'fileId',
  'title',
  'status',
  'kind',
  'date',
  'supersedes',
  'supersededBy',
  'keywords',
  'paths',
  'links',
  'decision',
  'alternatives',
  'rejectedAlternatives',
  'localLinks',
  'file',
])

/**
 * A keyword that is code rather than words, set in monospace: one token that starts with a dash or dot (`--trust`,
 * `.npmrc`) or holds a dot, colon, at sign, slash, underscore or asterisk (`node:fs`, `kubernetes@2`, `scc.code_lines`).
 */
export const CODE_KEYWORD = /^(?:[-.]|[^\s*./:@_]*[*./:@_])\S*$/u
