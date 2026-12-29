// Elixir in the repository's tools: the Mix projects in the package map (each directory under packages/ with a
// `mix.exs` that isn't inside a workspace or a crate; a Mix project inside another's, as the Elixir built-ins' libraries
// are beside the SDK, is one of its own), their tests and the `elixir` gate.
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import type {GateContext, Plan} from './gates.ts'
import {git, onPath} from './repo.ts'

/** A Mix project's manifest. */
export const mixManifest = 'mix.exs'

/** Directories of the Mix projects under packages/ that Git tracks or would add, outside `inside`, nested ones included. */
export function elixirProjects(root: string, inside: readonly string[]): string[] {
  const listed = git(root, [
    '-c',
    'core.fsmonitor=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    `packages/**/${mixManifest}`,
  ])
  // NUL-separated, so git never quotes a path (one with an `é`, say) that wouldn't then end with mix.exs.
  const directories = (listed ?? '')
    .split('\0')
    .filter(path => path.endsWith(`/${mixManifest}`) && existsSync(join(root, path)))
    .map(path => path.slice(0, -`/${mixManifest}`.length))
  const within = (path: string, parents: readonly string[]) => parents.some(parent => path.startsWith(`${parent}/`))
  return [...new Set(directories)].filter(path => !within(path, inside)).toSorted()
}

/**
 * `mix` with `args`: on Windows through cmd.exe, which alone runs Mix's batch file, given only these fixed words, never
 * text from elsewhere.
 */
export function mix(...args: string[]): string[] {
  return process.platform === 'win32' ? ['cmd.exe', '/d', '/s', '/c', 'mix', ...args] : ['mix', ...args]
}

/** The variable a Mix project's `test_helper.exs` reads the test filter from, as ExUnit's `test:` tag. */
export const elixirTestFilterVariable = 'PROJECTIONS_TEST_FILTER'

/**
 * A Mix project's tests (`mix test`), those whose full name (`test reads the request`) is `filter`. The filter goes
 * through the environment, never the command line, which on Windows cmd.exe would read as more commands or variables.
 */
export function elixirTestCommand(filter: string | undefined): {argv: string[]; env?: Record<string, string>} {
  return {argv: mix('test'), ...(filter === undefined ? {} : {env: {[elixirTestFilterVariable]: filter}})}
}

/** The Mix projects to check: every one, or those the change touches. */
const elixirUnits = (context: GateContext) =>
  context.units.filter(unit => unit.kinds.includes('elixir') && (!context.affected || context.affected.changed.includes(unit.path)))

/** The script that packs the Elixir SDK's Hex package and proves it, as the release does. */
const hexCheck = 'packages/extractors/sdk-elixir/scripts/check-hex.mjs'

/**
 * Each Mix project formatted as `mix format` formats it and compiled with every warning an error, its conformance
 * driver too (MIX_ENV=conformance), and the Elixir SDK's Hex package packed and proved as the release packs it; without
 * Elixir, a problem in CI and a skip elsewhere.
 */
export function elixirPlan(context: GateContext): Plan {
  const units = elixirUnits(context)
  if (!units.length) return {skip: context.affected ? 'no Elixir project changed' : 'no Elixir project'}
  if (!onPath('mix')) {
    if (!process.env.CI) return {skip: 'needs Elixir, 1.16 or newer (https://elixir-lang.org/install.html)'}
    return {internal: () => [{file: undefined, line: undefined, message: 'Elixir is not installed, so the Mix projects went unchecked'}]}
  }
  const sdk = units.some(unit => existsSync(join(context.root, unit.path, 'scripts/check-hex.mjs')))
  return {
    commands: [
      ...units.flatMap(unit => [
        {argv: mix('format', '--check-formatted'), cwd: unit.path},
        {argv: mix('compile', '--force'), cwd: unit.path},
        {argv: mix('compile', '--force'), cwd: unit.path, env: {MIX_ENV: 'conformance'}},
      ]),
      ...(sdk ? [{argv: ['node', hexCheck]}] : []),
    ],
  }
}
