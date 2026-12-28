// PHP in the repository's tools: the PHP projects in the package map (each directory under packages/ with a
// `composer.json` naming a githubnext package, outside a workspace, a crate or another project's directory, so the
// fixtures extractors read stay theirs), their tests (`php tests/run.php`, the projects' own runner) and the `php` gate.
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {GateContext, Plan} from './gates.ts'
import {git, onPath} from './repo.ts'

/** A PHP project's manifest. */
export const phpManifest = 'composer.json'

/** A PHP project's tests: a program PHP runs (`php -n tests/run.php [filter]`), without php.ini. */
export const phpTests = 'tests/run.php'

/** A PHP project's lint: every PHP file it has, checked by `php -l`. */
export const phpLint = 'scripts/lint.php'

/** Whether `path`'s manifest names a package of ours (`githubnext/projections-php`), rather than a fixture's. */
function ours(root: string, path: string): boolean {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(root, path), 'utf8'))
    const name = manifest !== null && typeof manifest === 'object' && 'name' in manifest ? manifest.name : undefined
    return typeof name === 'string' && name.startsWith('githubnext/')
  } catch {
    return false
  }
}

/** Directories of the PHP projects under packages/ that Git tracks or would add, outside `inside`. */
export function phpProjects(root: string, inside: readonly string[]): string[] {
  const listed = git(root, [
    '-c',
    'core.fsmonitor=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    `packages/**/${phpManifest}`,
  ])
  const directories = (listed ?? '')
    .split('\0')
    .filter(path => path.endsWith(`/${phpManifest}`) && existsSync(join(root, path)) && ours(root, path))
    .map(path => path.slice(0, -`/${phpManifest}`.length))
  const within = (path: string, parents: readonly string[]) => parents.some(parent => path.startsWith(`${parent}/`))
  return [...new Set(directories)].filter(path => !within(path, inside) && !within(path, directories)).toSorted()
}

/** The script that packs the PHP SDK's Composer archive and proves it, as the release does. */
const packageCheck = 'scripts/check-package.mjs'

/** The PHP projects to check: every one, or those the change touches. */
const phpUnits = (context: GateContext) =>
  context.units.filter(unit => unit.kinds.includes('php') && (!context.affected || context.affected.changed.includes(unit.path)))

/**
 * Each PHP project's files checked by `php -l`, its own lint, and a package's Composer archive packed and proved as the
 * release packs it; without PHP, a problem in CI and a skip elsewhere.
 */
export function phpPlan(context: GateContext): Plan {
  const units = phpUnits(context)
  if (!units.length) return {skip: context.affected ? 'no PHP project changed' : 'no PHP project'}
  if (!onPath('php')) {
    if (!process.env.CI) return {skip: 'needs PHP, 8.3 or newer (https://www.php.net/downloads)'}
    return {internal: () => [{file: undefined, line: undefined, message: 'No PHP is installed, so the PHP projects went unchecked'}]}
  }
  return {
    commands: units.flatMap(unit => [
      {argv: ['php', '-n', phpLint], cwd: unit.path},
      ...(existsSync(join(context.root, unit.path, packageCheck)) ? [{argv: ['node', packageCheck], cwd: unit.path}] : []),
    ]),
  }
}
