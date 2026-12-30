// Swift in the repository's tools: the Swift packages in the package map (each directory under packages/ with a
// `Package.swift` that isn't inside a workspace, a crate or another Swift package's directory), and the `swift` gate.
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import type {Gate, GateContext, Plan} from './gates.ts'
import {git, onPath} from './repo.ts'

/** A Swift package's manifest. */
export const swiftManifest = 'Package.swift'

/** Each Swift package's swift-format configuration, which the gate lints its sources with. */
const formatConfiguration = '.swift-format'

/** Directories of the Swift packages under packages/ that Git tracks or would add, outside `inside`. */
export function swiftPackages(root: string, inside: readonly string[]): string[] {
  const listed = git(root, [
    '-c',
    'core.fsmonitor=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    `packages/**/${swiftManifest}`,
  ])
  // NUL-separated, so git never quotes a path (one with an `é`, say) that wouldn't then end with Package.swift.
  const directories = (listed ?? '')
    .split('\0')
    .filter(path => path.endsWith(`/${swiftManifest}`) && existsSync(join(root, path)))
    .map(path => path.slice(0, -`/${swiftManifest}`.length))
  const within = (path: string, parents: readonly string[]) => parents.some(parent => path.startsWith(`${parent}/`))
  return [...new Set(directories)].filter(path => !within(path, inside) && !within(path, directories)).toSorted()
}

/** The script that packs the Swift SDK's source archive and proves it, as the release does. */
const packageCheck = 'packages/extractors/sdk-swift/scripts/check-package.mjs'

/** The Swift packages to check: every one, or those the change touches. */
const swiftUnits = (context: GateContext) =>
  context.units.filter(unit => unit.kinds.includes('swift') && (!context.affected || context.affected.changed.includes(unit.path)))

/**
 * Each Swift package built with its tests and every warning an error, a nested package beside it (the SDK's
 * conformance driver) too, and its sources held to swift-format's lint as its configuration sets it, and the Swift
 * SDK's source archive packed and proved as the release packs it; without a Swift toolchain, a problem in CI and a skip
 * elsewhere.
 */
export function swiftPlan(context: GateContext): Plan {
  const units = swiftUnits(context)
  if (!units.length) return {skip: context.affected ? 'no Swift package changed' : 'no Swift package'}
  if (!onPath('swift')) {
    if (!process.env.CI) return {skip: 'needs Swift 6.4 or newer (https://www.swift.org/install)'}
    return {
      internal: () => [
        {file: undefined, line: undefined, message: 'No Swift toolchain is installed, so the Swift packages went unchecked'},
      ],
    }
  }
  const sdk = units.some(unit => existsSync(join(context.root, unit.path, 'scripts/check-package.mjs')))
  return {
    commands: [
      ...units.flatMap(unit => {
        const nested = existsSync(join(context.root, unit.path, 'Conformance', swiftManifest))
        const formatted = existsSync(join(context.root, unit.path, formatConfiguration))
        return [
          {argv: ['swift', 'build', '--build-tests', '-Xswiftc', '-warnings-as-errors'], cwd: unit.path},
          ...(nested
            ? [{argv: ['swift', 'build', '--package-path', 'Conformance', '-Xswiftc', '-warnings-as-errors'], cwd: unit.path}]
            : []),
          ...(formatted
            ? [{argv: ['swift', 'format', 'lint', '--strict', '--recursive', '--configuration', formatConfiguration, '.'], cwd: unit.path}]
            : []),
        ]
      }),
      ...(sdk ? [{argv: ['node', packageCheck]}] : []),
    ],
  }
}

/** The `swift` gate. */
export const swiftGate: Gate = {
  name: 'swift',
  // Not part of `check --fast`: it builds the packages, and the 6.4 toolchain it needs is installed only where the full
  // checks run, not for a draft pull request's quick checks.
  description: 'Swift packages build with their tests and every warning an error, and pass swift-format lint (npm run check:swift)',
  plan: swiftPlan,
}
