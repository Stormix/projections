// `check`: the repository's gates, for everything or for what a change touches.
import {z} from 'incur'
import {TOOLS, gates, runGate, type GateContext, type GateResult} from '../../lib/gates.ts'
import {hasPullRequestFragment} from '../../lib/changelog.ts'
import {changedFiles, type Base} from '../../lib/git.ts'
import type {Affected} from '../../lib/affected.ts'
import {changeSet, split, UsageError} from './change-set.ts'
import {
  checkNextCommands,
  gateProblemLimit,
  millisecondsPerSecond,
  millisecondsPerTenthOfSecond,
  oneDecimalPlace,
  suggestedTestCommands,
} from '../../constants.ts'

export const preflightSchema = z
  .object({
    base: z.object({ref: z.string(), commit: z.string(), reason: z.string()}).nullable(),
    committedFiles: z.number().nullable(),
    warnings: z.array(z.string()),
    waiting: z.array(z.object({gate: z.string(), workspace: z.string(), build: z.string(), recheck: z.string()})),
  })
  .optional()

export interface CheckOptions {
  affected?: boolean | undefined
  fast?: boolean | undefined
  since?: string | undefined
  only?: string[] | undefined
  clippy?: boolean | undefined
  limit?: number | undefined
}

/**
 * What to do after a check: fix and recheck each failed gate, as this check ran (fast, scoped to what changed, which a
 * fast check is, or whole); else the narrowest tests and the whole check of what the change touches after a fast check,
 * the affected tests after a scoped one, or every test.
 */
function checkNext(failed: GateResult[], scope: {fast: boolean; scoped: boolean}, affected: Affected): string[] {
  if (failed.length) {
    const scopeFlag = scope.fast ? ' --fast' : ' --affected'
    const againScope = scope.scoped ? scopeFlag : ''
    return failed.flatMap(result => {
      const first = result.problems?.find(problem => problem.file)
      return [
        ...(result.fix ? [result.fix] : []),
        ...(first?.file ? [`${TOOLS} explain ${first.file}`] : []),
        `${TOOLS} check --only ${result.gate}${againScope}`,
      ]
    })
  }
  if (scope.fast) {
    return [...affected.changed.slice(0, suggestedTestCommands).map(path => `${TOOLS} test ${path}`), `${TOOLS} check --affected`]
  }
  return scope.scoped ? [`${TOOLS} test --affected${affected.kinds.includes('rust') ? ' --rust' : ''}`] : [`${TOOLS} test`]
}

export async function checkReport(root: string, options: CheckOptions, progress?: (line: string) => void) {
  const only = split(options.only)
  const unknown = only.filter(name => !gates.some(gate => gate.name === name))
  if (unknown.length) throw new UsageError(`Unknown gate ${unknown.join(', ')}`, `Gates: ${gates.map(gate => gate.name).join(', ')}`)
  const fast = options.fast === true
  const scoped = fast || options.affected === true || options.since !== undefined
  const set = changeSet(root, options.since)
  const context: GateContext = {
    root,
    units: set.units,
    affected: scoped ? set.affected : undefined,
    files: scoped ? set.changes.filter(change => change.status !== 'deleted').map(change => change.path) : undefined,
    deleted: scoped ? set.changes.filter(change => change.status === 'deleted').map(change => change.path) : undefined,
    fast,
    base: set.base?.commit,
  }
  // The gates a check runs: the fast ones (of those named) with --fast, else those named, else every gate that isn't
  // optional, and clippy when asked for.
  const runs = (gate: (typeof gates)[number]) => {
    if (fast) return gate.fast && (!only.length || only.includes(gate.name))
    if (only.length) return only.includes(gate.name)
    return !gate.optional || (gate.name === 'clippy' && options.clippy)
  }
  const selected = gates.filter(runs)
  const results: GateResult[] = []
  for (const gate of selected) {
    const blocked = (gate.after ?? []).find(name => results.some(result => result.gate === name && result.status === 'fail'))
    if (blocked) {
      results.push({gate: gate.name, status: 'skip', reason: `${blocked} failed`})
      continue
    }
    progress?.(`▸ ${gate.name}`)
    const result = await runGate(gate, context, {limit: options.limit ?? gateProblemLimit, ...(progress ? {progress} : {})})
    progress?.(
      `  ${result.status}${result.durationMs !== undefined ? ` (${Math.round(result.durationMs / millisecondsPerSecond)}s)` : ''}${result.reason ? `: ${result.reason}` : ''}`,
    )
    results.push(result)
  }
  const failed = results.filter(result => result.status === 'fail')
  const next = checkNext(failed, {fast, scoped}, set.affected)
  return {
    status: failed.length ? ('fail' as const) : ('pass' as const),
    scope: scoped
      ? `${fast ? 'fast: changed, ' : ''}affected since ${set.base?.ref ?? 'HEAD'} (${set.changes.length} files)`
      : 'everything',
    ...(fast ? {preflight: preflightReport(root, set.base, results)} : {}),
    gates: results.map(result => ({
      gate: result.gate,
      status: result.status,
      seconds: result.durationMs === undefined ? 0 : Math.round(result.durationMs / millisecondsPerTenthOfSecond) / oneDecimalPlace,
      note:
        result.status === 'fail'
          ? [`${(result.problems?.length ?? 0) + (result.moreProblems ?? 0)} problems`, result.reason].filter(Boolean).join('; ')
          : (result.reason ?? ''),
    })),
    failures: failed.map(result => ({
      gate: result.gate,
      commands: result.commands ?? [],
      problems: result.problems ?? [],
      ...(result.moreProblems !== undefined && result.moreProblems !== 0 ? {moreProblems: result.moreProblems} : {}),
      ...(result.tail ? {tail: result.tail} : {}),
      ...(result.fix ? {fix: result.fix} : {}),
    })),
    next: [...new Set(next)].slice(0, checkNextCommands),
  }
}

export function preflightReport(root: string, base: Base | undefined, results: readonly GateResult[]) {
  const changes = base ? changedFiles(root, base, 'HEAD') : undefined
  const warnings: string[] = []
  if (!base) warnings.push('No comparison base found. Pass --since with the pull request merge-base commit.')
  else if (!changes) warnings.push('The committed diff could not be checked for a changelog fragment. Check the git diff and try again.')
  if (changes !== undefined && changes.length > 0 && !hasPullRequestFragment(changes)) {
    warnings.push(
      'The committed diff has no changelog fragment. Commit one or use the “no changelog” label on GitHub if users will not notice this change.',
    )
  }
  const waiting = results.flatMap(result =>
    (result.waitingFor ?? []).map(workspace => ({
      gate: result.gate,
      workspace,
      build: `${TOOLS} build ${workspace}`,
      recheck: `${TOOLS} check --fast --only ${result.gate}${base ? ` --since ${base.commit}` : ''}`,
    })),
  )
  return {base: base ?? null, committedFiles: changes?.length ?? null, warnings, waiting}
}
