// A matrix job's runs as a grid: its dimensions as rows, columns and, beyond two, small multiples, with each run's
// evaluated name, and in a comparison the rows, columns and runs that appear or disappear.
import {entries, orderFor, type Entry, type JobData, type Mark, type MatrixData, type Run, type Side} from './model.js'
import {allValues, constants, index, policy, runChanged, runnerKey, telling, unknownOf, valueText} from './runs.js'
import {axes, type Pair} from './axes.js'
import {apartFrom, sharedBy, sharedOnlyByGrid, unlike, type Shared} from './shared.js'
import {grids, notExpanded} from './panels.js'
import {presenceStatus, sideOf} from '@githubnext/projections-renderer-kit/policy'

/** One run: what tells it apart beyond its place in the grid (nothing when its row and column say it all), its name and runner. */
export interface GridCell {
  key: string
  label: string
  /** The run's evaluated name, which may still hold an expression only the run can evaluate. */
  name?: string
  /** The runner it asks for, when that varies by run and no row or column already says it. */
  runner?: string
  mark: Mark
  /** Before's name, when the run's name changed. */
  wasName?: string
}

export interface AxisValue {
  text: string
  mark: Mark
}

export interface Axis {
  key: string
  values: AxisValue[]
  /** The job's `runs-on` is this dimension: its values are runners. */
  runner: boolean
}

export interface Panel {
  key: string
  title: {key: string; value: AxisValue}[]
  mark: Mark
  /** Rows of cells, each keyed by its column; `cell` is `null` where no run is (an `exclude`d combination). */
  rows: {key: string; cells: {key: string; cell: GridCell | null}[]}[]
}

export type MatrixView =
  | {
      kind: 'grid'
      rows?: Axis
      columns?: Axis
      panels: Panel[]
      /** Runs an `include` entry adds of its own, and every run of a matrix with nothing to lay out across. */
      extra: GridCell[]
      /** Values every run has the same: what the grid needn't repeat. */
      constants: Entry[]
      /** Whose values `constants` are: every run's, or the grid's, when a run listed beside it has one otherwise. */
      constantsOf: 'runs' | 'grid'
      /** `fail-fast` off, `max-parallel`. */
      policy: Entry[]
      count: {before?: number; after?: number}
    }
  | {kind: 'unknown'; expression: string; policy: Entry[]; before?: string; after?: string}
  | {kind: 'exceeds'; limit: number; dimensions: Entry[]; policy: Entry[]}

/** Builds a run's cell from its two revisions, or `null` where the side shows none (with `shared`, a run off the grid). */
function cells(pair: Pair, keys: readonly string[], order: readonly string[], placed: ReadonlySet<string>) {
  const {old, now, oldRuns, nowRuns, side, runner} = pair
  const oldTelling = telling(old, oldRuns, order),
    nowTelling = telling(now, nowRuns, order)
  const varied = (runs: readonly Run[]) => new Set(runs.map(item => item.runsOn?.join(', '))).size > 1
  const runnerShown = runner !== undefined && placed.has(runner)
  return (key: string, was: Run | undefined, is: Run | undefined, shared?: Shared): GridCell | null => {
    const onGrid = shared === undefined
    const run = sideOf({before: was, after: is}, side)
    if (!run) return null
    const mark: Mark = presenceStatus(was !== undefined, is !== undefined, runChanged(was, is, keys))
    const mine = run === is ? nowTelling : oldTelling
    // In the grid, the row, column and grid say the axes' values: a cell says only what else tells its run apart. A run
    // off the grid also names a value it has unlike every grid run's (`experimental true` where they share `false`).
    const label = [
      ...mine.filter(name => !onGrid || !keys.includes(name)).map(name => valueText(run.values[name])),
      ...(shared ? unlike(run, run === is ? shared.now : shared.old) : []),
    ]
      .filter(text => text !== '' && text !== '—')
      .join(' · ')
    const runsOn = !runnerShown && varied(run === is ? nowRuns : oldRuns) ? run.runsOn : undefined
    return {
      key,
      label: label || (onGrid ? '' : 'run'),
      ...(run.name !== undefined ? {name: run.name} : {}),
      ...(runsOn ? {runner: runsOn.join(', ')} : {}),
      mark,
      // Only the diff reads a run's old name: a pane draws its own revision as it is.
      ...(side === 'diff' && mark === 'modified' && was?.name !== undefined && was.name !== is?.name ? {wasName: was.name} : {}),
    }
  }
}

/**
 * A matrix job's grid, for one revision or both. Dimensions that vary are the axes; a dimension with one value, and
 * anything else every run has alike, is a constant. In a comparison the axes take both revisions' values, so a value only
 * one has is a row, column or grid appearing or disappearing, and each run is matched by its place: added, removed, or
 * modified when its name, runner or other values changed. Expressions only a run can evaluate stay as written.
 */
export function matrixView(before: JobData, after: JobData, side: Side): MatrixView | undefined {
  // A pane shows its own revision's matrix; the diff After's, or Before's when the job no longer has one.
  const shown = sideOf({before: before.matrix, after: after.matrix}, side)
  if (!shown) return undefined
  const shownJob = shown === after.matrix ? after : before
  const policies = entries(policy(before.matrix), policy(after.matrix), side)
  const unexpanded = notExpanded(shown, before, after, policies)
  if (unexpanded) return unexpanded
  // The other revision: a matrix it expands to compares; none at all (a job that gains or loses its matrix) is a matrix
  // of no runs, so every run arrives or leaves; one only a run knows can't be compared, so the shown one stands alone.
  const otherJob = shownJob === after ? before : after
  const missing: MatrixData = {dimensions: [], named: [], runs: []}
  const other = otherJob.matrix ?? missing
  const comparable = other.runs !== undefined && unknownOf(other) === undefined
  const shownIsOld = shownJob === before && (side !== 'diff' || !after.matrix)
  const old = comparable && !shownIsOld ? other : shown
  const now = comparable && shownIsOld ? other : shown
  const pair: Pair = {old, now, oldRuns: old.runs ?? [], nowRuns: now.runs ?? [], side, runner: runnerKey(shownJob)}
  const plan = axes(pair)
  const order = [plan.rowKey, plan.columnKey, ...plan.panelKeys].filter(key => key !== undefined)
  const cellOf = cells(pair, plan.keys, order, new Set(order.slice(0, 2)))
  // With nothing to lay out across, or more cells than a card can hold, every run is listed.
  const drawn = plan.keys.length > 0 ? grids(pair, plan, cellOf) : undefined
  const gridded = drawn !== undefined
  const grid = drawn ?? {panels: []}
  const listed = (runs: readonly Run[]) => index(gridded ? runs.filter(run => run.added) : runs, allValues)
  const oldExtra = listed(pair.oldRuns),
    nowExtra = listed(pair.nowRuns)
  const fixed = (runs: readonly Run[]) => constants(sharedBy(runs, gridded)).filter(item => !plan.keys.includes(item.key))
  // Only a grid's runs share apart from the runs listed beside it; listed alone, the runs share what every run has.
  const apart = {old: apartFrom(pair.oldRuns, gridded, fixed), now: apartFrom(pair.nowRuns, gridded, fixed)}
  const extra = orderFor([...oldExtra.keys()], [...nowExtra.keys()], side).flatMap(key => {
    const cell = cellOf(key, oldExtra.get(key), nowExtra.get(key), apart)
    return cell ? [cell] : []
  })
  // A value every run now shares that some run had before isn't new: only one no run had is. Not the other way: a value
  // every run had that only some runs keep isn't every run's now, so it leaves.
  const notNew = (was: readonly {key: string; text: string}[], is: readonly {key: string; text: string}[]) => [
    ...was,
    ...is.filter(item => !was.some(own => own.key === item.key) && pair.oldRuns.some(run => valueText(run.values[item.key]) === item.text)),
  ]
  const oldFixed = fixed(pair.oldRuns),
    nowFixed = fixed(pair.nowRuns)
  // A revision without a matrix has no run count of its own to compare.
  const counted = (job: JobData, runs: readonly Run[]) => (job.matrix ? runs.length : undefined)
  const oldCount = counted(before, pair.oldRuns),
    nowCount = counted(after, pair.nowRuns)
  return {
    kind: 'grid',
    ...grid,
    extra,
    constants: entries(side === 'diff' ? notNew(oldFixed, nowFixed) : oldFixed, nowFixed, side),
    constantsOf: sharedOnlyByGrid(side, {old: [...oldExtra.values()], now: [...nowExtra.values()]}, apart) ? 'grid' : 'runs',
    policy: policies,
    count:
      side === 'diff' && comparable
        ? {...(oldCount !== undefined ? {before: oldCount} : {}), ...(nowCount !== undefined ? {after: nowCount} : {})}
        : {after: (shown.runs ?? []).length},
  }
}
