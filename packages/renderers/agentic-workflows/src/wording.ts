// How the extractor's warnings read: each kind's sentence, made from the facts its finding states.
import {codeSpan, escapeProse} from '@githubnext/projections-schemas'
import {formatValue} from '@githubnext/projections-renderer-kit'

/** A finding's fields. */
export type Facts = Record<string, unknown>

/**
 * One of a warning's facts in its sentence: `code` (a release, a field, a file) set as inline code, or `text` (a reason)
 * in words. A fact with `words` reads as the words for its value (`lock-stale`'s `cause`).
 */
export interface FactPart {
  fact: string
  font: 'code' | 'text'
  words?: Readonly<Record<string, string>>
}

/** A piece of a warning's sentence: words (text with inline code), or one of its facts. */
export type Part = string | FactPart

const code = (fact: string): FactPart => ({fact, font: 'code'})
const text = (fact: string, words?: Readonly<Record<string, string>>): FactPart => ({fact, font: 'text', ...(words ? {words} : {})})
/** ` in <file>` when the finding is about an import, nothing when it is about the workflow's own front matter. */
const place = (facts: Facts): Part[] => (facts.file === undefined ? [] : [' in ', code('file')])

/** What changed since a stale lock was compiled (`lock-stale`'s `cause`). */
const staleCauses: Readonly<Record<string, string>> = {
  'front-matter': 'its front matter or imports changed',
  prompt: 'its prompt changed',
}

/**
 * How each kind the extractor states facts for reads: the sentence of its `message`, made from its facts. A kind not
 * here (a stage of a team's own) reads as its `message`.
 */
const wordings = new Map<string, (facts: Facts) => Part[]>(
  Object.entries({
    'newer-compiler': () => [
      'Compiled by gh-aw ',
      code('compiledWith'),
      ', newer than ',
      code('knownUpTo'),
      ", the release whose front matter this extractor knows: fields it doesn't know are listed as unrecognized.",
    ],
    unrecognized: facts => [
      'gh-aw ',
      code('knownUpTo'),
      " doesn't know ",
      code('field'),
      ...place(facts),
      ": a newer gh-aw's field, or one it rejects.",
    ],
    deprecated: facts => [code('field'), ...place(facts), ' is now ', code('now'), '; `gh aw fix` moves it (', code('codemod'), ').'],
    'lock-missing': () => [code('file'), ' is missing: compile the workflow with `gh aw compile`.'],
    'lock-unverified': () => ['Whether ', code('file'), " is current can't be told: ", text('reason'), '.'],
    'lock-stale': () => [code('file'), ' is stale: ', text('cause', staleCauses), ' since it was compiled; run `gh aw compile`.'],
    invalid: () => ["Its front matter can't be read, so gh-aw can't compile it: ", text('reason')],
  } satisfies Record<string, (facts: Facts) => Part[]>),
)

/** A fact as its sentence shows it, or `undefined` when the finding doesn't state it as text it can show. */
export function shown(part: FactPart, facts: Facts): string | undefined {
  const value = facts[part.fact]
  if (typeof value !== 'string') return undefined
  if (!part.words) return value
  // Only the words for a value the wording names: never one an object inherits (`constructor`).
  if (Object.hasOwn(part.words, value)) return part.words[value]
  return undefined
}

/** A warning's sentence from its facts, or `undefined` when its kind isn't worded or a fact its sentence needs is missing. */
export function partsOf(kind: string, facts: Facts): Part[] | undefined {
  const wording = wordings.get(kind)
  if (!wording) return undefined
  const parts = wording(facts)
  if (parts.some(part => typeof part !== 'string' && shown(part, facts) === undefined)) return undefined
  return parts
}

/**
 * The fields of a finding its warning shows: its kind and message, and the facts its sentence is worded from. Any other
 * field it has (a stage of a team's own may add some) isn't shown in the warning.
 */
export function shownFields(finding: unknown): Set<string> {
  const object = typeof finding === 'object' && finding !== null && !Array.isArray(finding)
  const facts: Facts = object ? Object.fromEntries(Object.entries(finding)) : {}
  const parts = partsOf(formatValue(facts.kind ?? ''), facts) ?? []
  return new Set(['kind', 'message', ...parts.flatMap(part => (typeof part === 'string' ? [] : [part.fact]))])
}

/** A fact as text with inline code: code as a code span, words escaped, a reason's backticks as quotes (never code). */
export function factText(part: FactPart, facts: Facts): string {
  const value = shown(part, facts) ?? ''
  return part.font === 'code' ? codeSpan(value) : escapeProse(value.replaceAll('\x60', "'"))
}

/** A fact as its sentence shows it, plain: the value a changed fact's old → new draws. */
export const factValue = (part: FactPart, facts: Facts): string => {
  const value = shown(part, facts) ?? ''
  return part.font === 'code' ? value : value.replaceAll('\x60', "'")
}
