// The scenarios the comment model explores, and what each checkout's comparisons are meant to show (its profile).
// Each scenario bounds the world: how many re-runs, base moves, new heads and reopens may happen, the outcomes a run
// may end with, and which head and base pairs change a projection (`changed`, as `H1B1`).

/** Whether `index` compared nothing, compared some projections, or compared them all: higher is more complete. */
const baseCompleteness = index => {
  if (index.base.missing) return 0
  if (index.base.withheld?.length) return 1
  return 2
}

/** What the comparisons of each checkout are meant to show. */
export const profiles = {
  main: {
    finishedAlways: false,
    completeness: baseCompleteness,
    notable: index => Boolean(index.base.missing) || index.projections.some(projection => projection.notable),
  },
  // #1476: a projection one side didn't produce makes a comparison partial, and the comment shows it; one neither side
  // produced is nothing to show.
  pr1476: {
    finishedAlways: true,
    completeness: index => {
      if (index.base.missing) return 0
      const incomplete = new Set(['not-produced', 'unavailable', 'withheld'])
      if (index.base.withheld?.length || index.projections.some(projection => incomplete.has(projection.status))) return 1
      return 2
    },
    notable: index =>
      Boolean(index.base.missing) ||
      index.projections.some(
        projection =>
          projection.notable || projection.status === 'unavailable' || (projection.status === 'not-produced' && projection.modelBase),
      ),
  },
  current: {
    finishedAlways: false,
    observed: true,
    newestRun: true,
    detectMove: true,
    planAll: true,
    anyRun: true,
    upgradeMoved: true,
    reRunArtifacts: true,
    uploadOrder: true,
    baseWindow: true,
    completeness: baseCompleteness,
    notable: index => Boolean(index.base.missing) || index.projections.some(projection => projection.notable),
  },
}

const tables = {
  'changes against B1 only': ['H1B1'],
  'changes against B2 only': ['H1B2'],
  'changes against both': ['H1B1', 'H1B2'],
  'changes nothing': [],
}
const gaps = {pr: ['full', 'gap'], push: ['full', 'gap', 'cancelled']}
// Every run uploads: which of two base runs' artifacts is newest is all that varies.
const uploads = {pr: ['full'], push: ['full']}
// A pull request run that fails before it uploads its artifact.
const failures = {pr: ['full', 'failed'], push: ['full', 'cancelled']}
// A run that uploads its artifact and is cancelled after, which the caller compares like any other.
const lateCancels = {pr: ['full', 'late-cancel'], push: ['full', 'late-cancel']}
// A projection that fails at the head, and at the base or not: whether the head's failure is news depends on the base.
const errors = {pr: ['error'], push: ['full', 'error']}

/** Every scenario: each bound of the world with each table of changes. */
export const scenarios = Object.entries(tables).flatMap(([table, changed]) => [
  {group: 're-runs', name: `re-runs, ${table}`, changed, budget: {reruns: 2}},
  {group: 're-runs', name: `re-runs with gaps, ${table}`, changed, budget: {reruns: 1}, outcomes: gaps},
  {group: 'base runs', name: `two base runs with re-runs, ${table}`, changed, budget: {basePushes: 1, reruns: 1}, outcomes: uploads},
  // A second push run of the base commit, made after the pull request's run, and the branch moving on before it ends.
  {group: 'base runs', name: `two base runs and a base move, ${table}`, changed, budget: {basePushes: 1, moves: 1}, outcomes: uploads},
  // Two push runs of the base commit, either of which may end without an artifact, in either order.
  {group: 'base runs', name: `two base runs with gaps, ${table}`, changed, budget: {basePushes: 1}, outcomes: gaps},
  {group: 'base moves', name: `base moves, ${table}`, changed, budget: {moves: 1, reopens: 1}},
  {group: 'base moves', name: `base moves with re-runs, ${table}`, changed, budget: {moves: 1, reruns: 1}},
  {group: 'base moves', name: `base moves with gaps, ${table}`, changed, budget: {moves: 1}, outcomes: gaps},
  {group: 'new head', name: `new head, ${table}`, changed, budget: {heads: 1, reruns: 1}},
  {group: 'reopen', name: `reopen with re-runs, ${table}`, changed, budget: {reopens: 1, reruns: 1}},
  // A fork's pull request: its runs list no pull request, so the comment step finds it from its number.
  {group: 'forks', name: `a fork's reopen with re-runs, ${table}`, changed, budget: {reopens: 1, reruns: 1}, fork: true},
  {group: 'failures', name: `failed runs, ${table}`, changed, budget: {reopens: 1, reruns: 1}, outcomes: failures},
  {group: 'failures', name: `failed runs on a new head, ${table}`, changed, budget: {heads: 1, reruns: 1}, outcomes: failures},
  // A newer run at the head, made after the base moved, that fails before it uploads: the older run's comparison decides.
  {group: 'failures', name: `failed runs after a base move, ${table}`, changed, budget: {moves: 1, reopens: 1}, outcomes: failures},
  // A run cancelled after it uploaded its artifact: its completion still compares (the caller runs on every one).
  {group: 'failures', name: `runs cancelled after they upload, ${table}`, changed, budget: {reopens: 1, reruns: 1}, outcomes: lateCancels},
  {
    group: 'failures',
    name: `failing projections, base moves with re-runs, ${table}`,
    changed,
    budget: {moves: 1, reruns: 1},
    outcomes: errors,
  },
])
