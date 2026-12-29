// `affected`: the changed workspaces and crates, their dependants and what to regenerate.
import {TOOLS} from '../../lib/gates.ts'
import {changeSet} from './change-set.ts'
import {otherFilesListed, shortCommitLength, suggestedTestCommands} from '../../constants.ts'
import {present} from '../../lib/guards.ts'

export function affectedReport(root: string, since?: string) {
  const {base, changes, units, affected: change} = changeSet(root, since)
  const byPath = new Map(units.map(unit => [unit.path, unit]))
  const label = (path: string) => {
    const unit = present(byPath.get(path), `The workspace or crate at ${path}`)
    return {path, kind: unit.kinds.join('+'), name: unit.names.join(', ')}
  }
  const tests = [...change.changed, ...change.dependants].filter(path => {
    const unit = byPath.get(path)
    return (
      unit?.scripts.includes('test') === true ||
      unit?.kinds.some(
        kind =>
          kind === 'crate' ||
          kind === 'go' ||
          kind === 'dotnet' ||
          kind === 'java' ||
          kind === 'swift' ||
          kind === 'elixir' ||
          kind === 'php' ||
          kind === 'ruby',
      ) === true
    )
  })
  return {
    base: base
      ? {ref: base.ref, commit: base.commit.slice(0, shortCommitLength), reason: base.reason}
      : {ref: 'HEAD', commit: '', reason: 'no base found; uncommitted changes only'},
    files: changes.length,
    changed: change.changed.map(label),
    dependants: change.dependants.map(label),
    other: change.unowned.slice(0, otherFilesListed),
    ...(change.unowned.length > otherFilesListed ? {moreOther: change.unowned.length - otherFilesListed} : {}),
    regenerate: change.regenerate,
    kinds: change.kinds,
    next: changes.length
      ? [
          `${TOOLS} check --affected${since ? ` --since ${since}` : ''}`,
          `${TOOLS} test --affected${since ? ` --since ${since}` : ''}${change.kinds.includes('rust') ? ' --rust' : ''}`,
          ...change.regenerate.map(generator => `${TOOLS} generated check --only ${generator.name}`),
          ...tests.slice(0, suggestedTestCommands).map(path => `${TOOLS} test ${path}`),
        ]
      : [`${TOOLS} check`],
  }
}
