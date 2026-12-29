// Ruby in the repository's tools: the Ruby projects in the package map (each directory under packages/ with a
// `*.gemspec`, as a gem's root has, that isn't inside a workspace, a crate or another project's directory), how their
// tasks run (`rake`, through Ruby, so Windows needs no batch file), and the `ruby` gate.
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import type {GateContext, Plan} from './gates.ts'
import {git, onPath} from './repo.ts'

/** A Rake task of a Ruby project, as its `Rakefile` declares it, run by Ruby's own `rake`. */
export const rake = (...task: string[]) => ['ruby', '-S', 'rake', ...task]

/** Directories of the Ruby projects under packages/ that Git tracks or would add, outside `inside`. */
export function rubyProjects(root: string, inside: readonly string[]): string[] {
  const listed = git(root, [
    '-c',
    'core.fsmonitor=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    'packages/**/*.gemspec',
  ])
  // NUL-separated, so git never quotes a path (one with an `é`, say) that wouldn't then end with .gemspec.
  const directories = (listed ?? '')
    .split('\0')
    .filter(path => path.endsWith('.gemspec') && existsSync(join(root, path)))
    .map(path => path.slice(0, path.lastIndexOf('/')))
  const within = (path: string, parents: readonly string[]) => parents.some(parent => path.startsWith(`${parent}/`))
  return [...new Set(directories)].filter(path => !within(path, inside) && !within(path, directories)).toSorted()
}

/** The Ruby projects to check: every one, or those the change touches. */
const rubyUnits = (context: GateContext) =>
  context.units.filter(unit => unit.kinds.includes('ruby') && (!context.affected || context.affected.changed.includes(unit.path)))

/** The script that builds the Ruby SDK's gem and proves it, as the release does. */
const gemCheck = 'packages/extractors/sdk-ruby/scripts/check-gem.mjs'

/**
 * Each Ruby project's files parse, and its library loads, each without a warning (`rake check`), and the Ruby SDK's gem
 * built and proved as the release builds it, except in `check --fast`, which builds nothing and may run on a runner's own
 * Ruby, older than the gem's floor; without Ruby, a problem in CI and a skip elsewhere.
 */
export function rubyPlan(context: GateContext): Plan {
  const units = rubyUnits(context)
  if (!units.length) return {skip: context.affected ? 'no Ruby project changed' : 'no Ruby project'}
  if (!onPath('ruby')) {
    if (!process.env.CI) return {skip: 'needs Ruby, 3.3 or newer (https://www.ruby-lang.org/en/downloads/)'}
    return {internal: () => [{file: undefined, line: undefined, message: 'No Ruby is installed, so the Ruby projects went unchecked'}]}
  }
  const sdk = !context.fast && units.some(unit => existsSync(join(context.root, unit.path, 'scripts/check-gem.mjs')))
  return {
    commands: [...units.map(unit => ({argv: rake('check'), cwd: unit.path})), ...(sdk ? [{argv: ['node', gemCheck]}] : [])],
  }
}
