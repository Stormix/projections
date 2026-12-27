// A declaration's written form (api/v0 `data.written`): its text as its language writes it, as fragments pointing into
// its contract, read into where each overload, parameter list and parameter is written (decision 0049). The extractor
// wrote it; nothing here reads the language's syntax.

import type {Entity} from '@githubnext/projections-schemas'
import {isRecord, isSignature, listOf, type Parameter, type Signature} from './contract-shapes.js'
import type {Overload} from './overloads.js'

/** A parameter and where its text is in its overload: `start` to `end`. */
export interface WrittenParameter {
  parameter: Parameter
  start: number
  end: number
}

/**
 * An overload's parameter list, in its overload's text: where its items start (after its opening, the list's first
 * fragment of its own) and end (at its closing, its last), and its parameters in written order.
 */
export interface WrittenParameters {
  open: number
  close: number
  parameters: WrittenParameter[]
}

/** An overload of a written declaration, with its parameter list when it has one written. */
export interface WrittenOverload extends Overload {
  list?: WrittenParameters | undefined
}

/** One fragment of a written form (api/v0 `writtenFragment`). */
interface Fragment {
  text: string
  of?: string | undefined
  kind?: string | undefined
}

const optionalString = (value: unknown) => value === undefined || typeof value === 'string'
const isFragment = (value: unknown): value is Fragment =>
  isRecord(value) && typeof value.text === 'string' && optionalString(value.of) && optionalString(value.kind)

/** Where a structure's run is: `start` to `end` in the declaration's text. */
interface Run {
  start: number
  end: number
}

/** Each structure's run, by its pointer: every fragment belongs to its own `of` and each structure that prefixes it. */
function runsOf(fragments: readonly Fragment[]): Map<string, Run> {
  const runs = new Map<string, Run>()
  let at = 0
  for (const fragment of fragments) {
    const end = at + fragment.text.length
    const segments = fragment.of?.split('/').slice(1) ?? []
    for (let length = 1; length <= segments.length; length++) {
      const pointer = `/${segments.slice(0, length).join('/')}`
      const run = runs.get(pointer)
      if (run) run.end = end
      else runs.set(pointer, {start: at, end})
    }
    at = end
  }
  return runs
}

/**
 * A list's opening and closing: the list's own fragments without a kind at its start and at its end (its brackets),
 * as offsets in the declaration's text. A receiver, a marker or a separator carries its kind, so it is compared with the
 * items rather than taken for a bracket.
 */
function listEnds(fragments: readonly Fragment[], pointer: string, list: Run): {open: number; close: number} {
  const bracket = (fragment: Fragment) => fragment.of === pointer && fragment.kind === undefined
  let at = 0,
    open = list.start,
    close = list.end
  const offsets = fragments.map(fragment => {
    const start = at
    at += fragment.text.length
    return {fragment, start, end: at}
  })
  const inside = offsets.filter(({start, end}) => start >= list.start && end <= list.end)
  // The opening never takes the list's last fragment: `(` and `)` written alone are an opening and a closing.
  for (const {fragment, end} of inside.slice(0, -1)) {
    if (!bracket(fragment)) break
    open = end
  }
  for (const {fragment, start} of inside.toReversed()) {
    if (!bracket(fragment) || start < open) break
    close = start
  }
  return {open, close}
}

/** An overload's parameter list, from its runs, or nothing when it isn't written or leaves a parameter out. */
function writtenList(
  fragments: readonly Fragment[],
  runs: ReadonlyMap<string, Run>,
  overload: string,
  start: number,
  signature: Signature,
): WrittenParameters | undefined {
  const pointer = `${overload}/parameters`
  const list = runs.get(pointer)
  if (!list) return undefined
  const parameters: WrittenParameter[] = []
  for (const [index, parameter] of signature.parameters.entries()) {
    const run = runs.get(`${pointer}/${index}`)
    if (!run) return undefined
    parameters.push({parameter, start: run.start - start, end: run.end - start})
  }
  parameters.sort((a, b) => a.start - b.start)
  const {open, close} = listEnds(fragments, pointer, list)
  // A list whose opening and closing can't be told apart (`()` as one fragment, so no opening of its own) is compared as
  // text; `(` and `)` written apart enclose an empty list.
  if (!parameters.length && open === close && open === list.start && list.end > list.start) return undefined
  return {open: open - start, close: close - start, parameters}
}

/**
 * A declaration's overloads as its written form gives them: each `/signatures/N` run with the separator before it, and
 * its parameter list where written. Nothing when the declaration has no written form, it doesn't join to `signature`,
 * an overload has no run of its own, or text lies outside the overloads other than between them: the caller then
 * compares the text.
 */
export function writtenOverloads(entity: Entity | undefined, signature: string): WrittenOverload[] | undefined {
  const written = entity?.data?.written
  const fragments = listOf(written, isFragment)
  if (fragments === undefined || fragments.length === 0 || fragments.map(fragment => fragment.text).join('') !== signature) return undefined
  const contract = entity?.data?.contract
  const signatures = isRecord(contract) ? (listOf(contract.signatures, isSignature) ?? []) : []
  if (!signatures.length) return undefined
  const runs = runsOf(fragments)
  const overloads: WrittenOverload[] = []
  let previous = 0
  for (const [index, contractSignature] of signatures.entries()) {
    const pointer = `/signatures/${index}`
    const run = runs.get(pointer)
    if (!run || run.start < previous || (index === 0 && run.start > 0)) return undefined
    overloads.push({
      text: signature.slice(run.start, run.end),
      separator: signature.slice(previous, run.start),
      list: writtenList(fragments, runs, pointer, run.start, contractSignature),
    })
    previous = run.end
  }
  if (previous !== signature.length) return undefined
  return overloads
}
