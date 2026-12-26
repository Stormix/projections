// Java in the repository's tools: the Java projects in the package map (each directory under packages/ with a
// `Build.java`, the JDK-only build the Java extractor SDK uses, that isn't inside a workspace, a crate or another
// project's directory), and the `java` gate.
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import type {GateContext, Plan} from './gates.ts'
import {git, onPath} from './repo.ts'

/** A Java project's build: a program the JDK's source launcher runs (`java Build.java compile`, `test`). */
export const javaBuild = 'Build.java'

/**
 * The JDK of the Java projects' floor (Java 17) where CI installed it beside a newer one, as setup-java names it on x64
 * and on Arm; undefined elsewhere.
 */
export function floorJdk(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.JAVA_HOME_17_X64 ?? env.JAVA_HOME_17_AARCH64
}

/** Where a project builds on the floor JDK: apart from the newer JDK's build, whose classes hold the jar's Java 22 ones. */
export const floorOutput = 'build/java-17'

/** Directories of the Java projects under packages/ that Git tracks or would add, outside `inside`. */
export function javaProjects(root: string, inside: readonly string[]): string[] {
  const listed = git(root, [
    '-c',
    'core.fsmonitor=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    `packages/**/${javaBuild}`,
  ])
  // NUL-separated, so git never quotes a path (one with an `é`, say) that wouldn't then end with Build.java.
  const directories = (listed ?? '')
    .split('\0')
    .filter(path => path.endsWith(`/${javaBuild}`) && existsSync(join(root, path)))
    .map(path => path.slice(0, -`/${javaBuild}`.length))
  const within = (path: string, parents: readonly string[]) => parents.some(parent => path.startsWith(`${parent}/`))
  return [...new Set(directories)].filter(path => !within(path, inside) && !within(path, directories)).toSorted()
}

/** The Java projects to check: every one, or those the change touches. */
const javaUnits = (context: GateContext) =>
  context.units.filter(unit => unit.kinds.includes('java') && (!context.affected || context.affected.changed.includes(unit.path)))

/** The script that packs the Java SDK's Maven repository and proves it, as the release does. */
const mavenCheck = 'packages/extractors/sdk-java/scripts/check-maven.mjs'

/**
 * Each Java project compiled for its floor (Java 17) with every lint as an error, by its own `Build.java`, and the
 * Java SDK's Maven repository packed and proved as the release packs it; without a JDK, a problem in CI and a skip
 * elsewhere.
 */
export function javaPlan(context: GateContext): Plan {
  const units = javaUnits(context)
  if (!units.length) return {skip: context.affected ? 'no Java project changed' : 'no Java project'}
  if (!onPath('javac')) {
    if (!process.env.CI) return {skip: 'needs a JDK, 17 or newer (https://adoptium.net)'}
    return {internal: () => [{file: undefined, line: undefined, message: 'No JDK is installed, so the Java projects went unchecked'}]}
  }
  const sdk = units.some(unit => existsSync(join(context.root, unit.path, 'scripts/check-maven.mjs')))
  return {
    commands: [
      ...units.map(unit => ({argv: ['java', javaBuild, 'compile'], cwd: unit.path})),
      ...(sdk ? [{argv: ['node', mavenCheck]}] : []),
    ],
  }
}
