import {builtinComparator, customComparator, customRendererPath} from '@githubnext/projections-schemas'
import type {ProjectionFailure} from '../protocol.js'
import type {DefinitionPolicy, InvalidDefinition, Definition} from './definitions.ts'

/** What a projection tab last reported: its pair, extraction status and change counts. */
export interface TabSummary {
  projection?: string
  pair?: {before?: string; after?: string}
  status?: 'idle' | 'extracting' | 'failed' | 'ok' | 'trust'
  /** What the tab's job is doing now: extracting a side of its pair, or comparing the two. */
  running?: 'extracting' | 'comparing'
  /** Whether the tab's page moves less: VS Code's reduce motion (`vscode-reduce-motion`), or the system's. */
  reducedMotion?: boolean
  comparison?: {compared: boolean; rows: number; changes: Record<string, number>}
  error?: string
  /** The revision whose definition it applied (`HEAD`, or `working-tree`). */
  definitionRevision?: string
  /** The shown pair's extractions, by ref: the job and the result's identity (its definition digest and execution). */
  results?: Record<
    string,
    {
      job?: string
      definitionDigest?: string
      execution?: {source?: string; fidelity?: string; tree?: string; strategy?: string}
    }
  >
  /** The tab's switch of pair it shows (`ControlMessage`'s `generation`), once it was switched. */
  generation?: number
  /** How the tab shows it: its comparison mode and the modes offered, playback, the view kind and changes only. */
  view?: {mode?: string; modes?: string[]; playing?: boolean; showAs?: string; changesOnly?: boolean; zoom?: string[]}
}

/** The codicon for a renderer's kind; custom bundles and unknown renderers get a generic one. */
export function rendererIcon(renderer: Definition['renderer'] | undefined): string {
  if (typeof renderer !== 'string') return 'symbol-misc'
  const icons: Record<string, string> = {
    graph: 'type-hierarchy',
    dependencies: 'package',
    dag: 'git-merge',
    infrastructure: 'server-environment',
    database: 'database',
    api: 'symbol-interface',
    'file-packing': 'files',
    'code-statistics': 'graph',
    'dependency-injection': 'plug',
    'text-diff': 'diff',
    'runtime-policy': 'shield',
    'agentic-workflows': 'robot',
    'github-actions': 'github-action',
  }
  return icons[renderer] ?? 'symbol-structure'
}

/** The number of changes a compared summary counts (every status but unchanged). */
export function changeCount(summary: TabSummary): number | undefined {
  if (!summary.comparison?.compared) return undefined
  return Object.entries(summary.comparison.changes)
    .filter(([status]) => status !== 'unchanged')
    .reduce((total, [, count]) => total + (Number.isFinite(count) ? count : 0), 0)
}

/** What a row says of one revision by its tab's status: extracted, or extracting; any other, not extracted. */
const singleStates: Partial<Record<NonNullable<TabSummary['status']>, string>> = {ok: 'extracted', extracting: 'extracting…'}

/**
 * What a projection's row says: "3 changes", "no change", "needs trust", "failed", or "not compared" before a tab
 * compares it. On one revision (Now: no comparison) it says "extracted" once a tab showed it, else "not extracted".
 */
export function statusText({
  invalid,
  policy,
  executionAuthorized,
  summary,
  single = false,
}: {
  invalid?: boolean
  policy?: DefinitionPolicy
  executionAuthorized: boolean
  summary?: TabSummary
  single?: boolean
}): string {
  if (invalid) return 'failed'
  if (summary?.status === 'failed' || summary?.error) return 'failed'
  if (summary?.status === 'trust' || (policy?.requiresTrust && !executionAuthorized)) return 'needs trust'
  if (single) return singleStates[summary?.status ?? 'idle'] ?? 'not extracted'
  const count = summary ? changeCount(summary) : undefined
  if (count !== undefined) return count === 0 ? 'no change' : `${count} ${count === 1 ? 'change' : 'changes'}`
  if (summary?.status === 'extracting') return 'comparing…'
  return 'not compared'
}

/** A definition's extractor as the tree shows it: a built-in's ID, a script with the built-in it composes, or a command. */
function extractorPart(extractor: Definition['extractor']): {part: 'extractor'; label: string; file?: string} {
  if (typeof extractor === 'string') return {part: 'extractor', label: extractor}
  if ('script' in extractor) return {part: 'extractor', label: `${extractor.builtin} + ${extractor.script}`, file: extractor.script}
  const file = extractor.command[1]
  return {part: 'extractor', label: extractor.command.join(' '), ...(file && !file.startsWith('-') ? {file} : {})}
}

/** A definition's parts as the tree shows them: what each is, and the repository file it names, if any. */
export function parts(definition: Definition): {part: 'extractor' | 'comparator' | 'renderer'; label: string; file?: string}[] {
  const extractor = extractorPart(definition.extractor)
  const comparatorFile = customComparator(definition.comparator)?.file
  const builtin = builtinComparator(definition.comparator)?.builtin
  const comparator = comparatorFile
    ? {part: 'comparator' as const, label: comparatorFile, file: comparatorFile}
    : {part: 'comparator' as const, label: builtin ?? 'default'}
  const renderer =
    typeof definition.renderer === 'string'
      ? {part: 'renderer' as const, label: definition.renderer}
      : {part: 'renderer' as const, label: customRendererPath(definition.renderer)}
  return [extractor, comparator, renderer]
}

/** A projection tab's failure page for an invalid definition. */
export function failureFor(invalid: InvalidDefinition): ProjectionFailure {
  return {
    title: `${invalid.id ?? invalid.path} can't load: its definition is invalid`,
    diagnostics: invalid.diagnostics.map(diagnostic => ({
      message: diagnostic.message,
      path: diagnostic.location.path,
      line: diagnostic.location.line,
      column: diagnostic.location.column,
    })),
  }
}
