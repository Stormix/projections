// What an extractor found of its subject, what the projection describes (a workflow, a manifest, a schema file):
// `request.subjectExists()`, `request.subjectMatches()` and `request.subjectMatchesAny()` record each anchor they check,
// `request.missingInput()` each declared input the revision lacks, and `extraction()` reports the result as `presence`
// and `missingInputs`. The Python module and the Rust SDK (`Context::subject_exists`) do the
// same, and packages/schemas/fixtures/sdk/protocol.json holds the helpers to it.
import {AsyncLocalStorage} from 'node:async_hooks'
import {quoted, say} from './messages.ts'
import {withinDeclared} from './scope-glob.ts'

/** Whether `value` is an array of strings, as `missingInputs` is: anything else is left for the runner to report. */
function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/** UTF-8 byte order, as the Rust SDK and Python sort paths. */
export function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b))
}

const freshSubject = () => ({checked: false, found: false, missing: new Set<string>(), inputs: new Set<string>()})
const defaultSubject = freshSubject()
const subjects = new AsyncLocalStorage<ReturnType<typeof freshSubject>>()
const currentSubject = () => subjects.getStore() ?? defaultSubject

/** Run an extraction with subject observations isolated across asynchronous callbacks. @internal */
export function withFreshSubject<T>(callback: () => T): T {
  return subjects.run(freshSubject(), callback)
}

/**
 * An anchor as the extraction names it: without a leading `./` or a trailing `/`; `""` for the project itself, which
 * only a path anchor (`glob: false`) may name.
 */
export function anchorName(anchor: unknown, {glob = false} = {}): string {
  const invalid = () => new TypeError(say('anchorInvalid', {anchor: quoted(anchor)}))
  if (typeof anchor !== 'string' || !anchor.trim()) throw invalid()
  if (anchor.startsWith('/') || anchor.split('/').includes('..')) {
    throw new RangeError(say('anchorOutsideProject', {anchor: quoted(anchor)}))
  }
  let start = 0
  while (anchor.startsWith('./', start)) start += 2
  let end = anchor.length
  while (end > start && anchor[end - 1] === '/') end--
  const name = anchor.slice(start, end)
  if (name === '.' || !name) {
    if (glob) throw invalid()
    return ''
  }
  return name
}

/** The scopes a request names: `scope`, the paths this revision holds, and `declaredScope`, its globs as written. */
export interface Scopes {
  scope?: readonly string[]
  declaredScope?: readonly string[]
}

/**
 * Fails when the anchor `name` of the project `project` is outside the request's scope, when one is declared: an error,
 * not absence, since the revision's files there aren't listed. The anchor is in it when `scope` or `declaredScope`
 * holds it, the latter matched as the runner matches its globs, so an anchor a glob declares is absent at a revision
 * that lacks it. A pattern (`glob`) with a wildcard is matched within the listed scope instead.
 */
export function requireInScope(name: string, project: string, scopes: Scopes, {glob = false} = {}): void {
  const outside = outsideScope(name, project, scopes, {glob})
  if (outside !== undefined) throw new RangeError(outside)
}

/** Why `requireInScope` fails for the anchor `name`, or `undefined` when it's in the scope. */
export function outsideScope(name: string, project: string, {scope, declaredScope}: Scopes, {glob = false} = {}): string | undefined {
  if (!name || !scope || (glob && /[*?]/u.test(name))) return undefined
  const repositoryPath = project ? `${project}/${name}` : name
  if (scope.some(entry => repositoryPath === entry || repositoryPath.startsWith(`${entry}/`))) return undefined
  if (declaredScope && withinDeclared(declaredScope, repositoryPath)) return undefined
  return say('anchorOutsideScope', {anchor: quoted(repositoryPath), scope: (declaredScope ?? scope).join(', ')})
}

/**
 * Of alternative globs a subject is discovered by, those outside the scope left out unless every one is (one that isn't
 * a valid anchor is still an error): the `anchors` to check, those that match one of `files`, else every one, and
 * whether any `matched`.
 */
export function alternatives(
  patterns: readonly string[],
  project: string,
  scopes: Scopes,
  files: readonly string[],
): {anchors: string[]; matched: boolean} {
  const reachable = patterns.filter(pattern => outsideScope(anchorName(pattern, {glob: true}), project, scopes, {glob: true}) === undefined)
  const checked = reachable.length ? reachable : [...patterns]
  const matching = checked.filter(pattern => {
    const expression = globExpression(pattern)
    return files.some(file => expression.test(file))
  })
  return {anchors: matching.length ? matching : checked, matched: matching.length > 0}
}

/** Records a declared input the revision lacks, which the extraction names in `missingInputs` whatever its presence. */
export function recordMissingInput(input: string): void {
  currentSubject().inputs.add(input)
}

/** Records that the anchor `name` of the subject exists, or doesn't. */
export function recordAnchor(name: string, exists: boolean): void {
  const subject = currentSubject()
  subject.checked = true
  subject.found ||= exists
  if (!exists) subject.missing.add(name)
}

/** `pattern`, in the Rust SDK's glob grammar: `*` within a segment, `**` across them, `**\/` any folders, `?` one character. */
export function globExpression(pattern: string): RegExp {
  let source = '^'
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern.charAt(index)
    if (character === '*' && pattern[index + 1] === '*') {
      index++
      if (pattern[index + 1] === '/') {
        index++
        source += '(?:.*/)?'
      } else source += '.*'
    } else if (character === '*') source += '[^/]*'
    else if (character === '?') source += '[^/]'
    else source += character.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&')
  }
  return new RegExp(`${source}$`, 'u')
}

/**
 * `document` with what the extractor found of its subject: when none of the anchors it checked exists, or `document`
 * reports `presence: absent` itself, the anchors it lacks added to `missingInputs` (their union with those it gives, in
 * byte order); once one exists, those checked beside it aren't missing. The declared inputs `missingInput()` recorded
 * are added whatever the presence. When it checked any and `document` doesn't
 * report `presence` itself, `presence`: `absent` when none exists, else `present`. A `missingInputs` that isn't an
 * array of strings is left as given, for the runner to report. Fails when none exists but `document` has items: an
 * absent subject has none.
 */
export function withSubject(document: Record<string, unknown>): Record<string, unknown> {
  const subject = currentSubject()
  const anchors = !subject.found || document.presence === 'absent' ? [...subject.missing] : []
  const missing = [...subject.inputs, ...anchors]
  if (missing.length) {
    const given = document.missingInputs
    if (given === undefined || isStrings(given)) {
      document.missingInputs = [...new Set([...(given ?? []), ...missing])].toSorted(byBytes)
    }
  }
  if (subject.checked && document.presence === undefined) {
    const items = [document.entities, document.relationships].some(list => Array.isArray(list) && list.length > 0)
    if (!subject.found && items) {
      throw new Error(say('subjectAbsentWithItems', {missing: [...subject.missing].toSorted(byBytes).join(', ')}))
    }
    document.presence = subject.found ? 'present' : 'absent'
  }
  return document
}
