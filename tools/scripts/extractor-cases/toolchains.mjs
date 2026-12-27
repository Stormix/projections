// The toolchains an end-to-end case requires (`requires` in its case.yaml): which are installed, at which version.
// A case whose toolchain is missing is skipped with the reason, unless PROJECTIONS_REQUIRE_TOOLCHAINS names it, as a CI
// job that installs it does: then it fails.
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'

/** The variable naming the toolchains a missing one of fails a case rather than skipping it, comma-separated. */
export const REQUIRE_VARIABLE = 'PROJECTIONS_REQUIRE_TOOLCHAINS'

/** The longest a version probe may take, in milliseconds: a JVM or .NET starting cold. */
const PROBE_TIMEOUT_MS = 60_000

/** A version's dotted numbers, as a toolchain prints them. */
const DOTTED = String.raw`(\d+(?:\.\d+)*)`

/**
 * How to ask each toolchain a case can require for its version: the programs to try in order (Windows has only
 * `python`), in `bin` of the directory the `home` variable names when it is set, their arguments, and where in their
 * output the version is.
 */
export const TOOLCHAINS = {
  go: {programs: ['go'], args: ['env', 'GOVERSION'], version: new RegExp(`go${DOTTED}`, 'u')},
  python: {
    programs: ['python3', 'python'],
    args: ['-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'],
    version: new RegExp(`^${DOTTED}`, 'mu'),
  },
  // A JDK in JAVA_HOME is the one Java's built-ins run, as the projections-spring library chooses it; else the one on PATH.
  java: {programs: ['java'], home: 'JAVA_HOME', args: ['-version'], version: new RegExp(`version "${DOTTED}`, 'u')},
  dotnet: {programs: ['dotnet'], args: ['--version'], version: new RegExp(`^${DOTTED}`, 'mu')},
  node: {programs: ['node'], args: ['--version'], version: new RegExp(`^v${DOTTED}`, 'mu')},
}

/** A requirement as case.yaml writes it: a toolchain, alone or with the oldest version it may be (`go>=1.24`). */
const REQUIREMENT = new RegExp(`^([a-z]+)(?:\\s*>=\\s*${DOTTED})?$`, 'u')

/** `text` (`go`, `python>=3.9`) as `{name, minimum, text}`; throws for a toolchain this runner can't probe. */
export function requirement(text) {
  const match = typeof text === 'string' ? REQUIREMENT.exec(text.trim()) : null
  if (!match) throw new Error(`requires names a toolchain, alone or as name>=version (go>=1.24), not ${JSON.stringify(text)}`)
  const [, name, minimum] = match
  if (!Object.hasOwn(TOOLCHAINS, name)) {
    throw new Error(`requires names ${name}, which isn't a toolchain this runner knows: ${Object.keys(TOOLCHAINS).join(', ')}`)
  }
  return {name, minimum, text: text.trim()}
}

/** Whether dotted `version` is `minimum` or later. */
export function atLeast(version, minimum) {
  const have = version.split('.').map(Number)
  const want = minimum.split('.').map(Number)
  for (let index = 0; index < Math.max(have.length, want.length); index++) {
    const difference = (have[index] ?? 0) - (want[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return true
}

/** The toolchains `value` (PROJECTIONS_REQUIRE_TOOLCHAINS) names; throws for one this runner can't probe. */
export function required(value = '') {
  const names = value
    .split(',')
    .map(name => name.trim())
    .filter(Boolean)
  const unknown = names.filter(name => !Object.hasOwn(TOOLCHAINS, name))
  if (unknown.length) {
    throw new Error(`${REQUIRE_VARIABLE} names ${unknown.join(', ')}; the toolchains are ${Object.keys(TOOLCHAINS).join(', ')}`)
  }
  return new Set(names)
}

/** The installed version of toolchain `name`, or why there is none: `{version}` or `{missing}`. */
export function probe(name, environment = process.env) {
  const {programs: named, home, args, version} = TOOLCHAINS[name]
  const directory = home === undefined ? undefined : environment[home]
  const programs = directory
    ? named.map(program => join(directory, 'bin', `${program}${process.platform === 'win32' ? '.exe' : ''}`))
    : named
  for (const program of programs) {
    const ran = spawnSync(program, args, {encoding: 'utf8', timeout: PROBE_TIMEOUT_MS})
    if (ran.error || ran.status !== 0) continue
    const found = version.exec(`${ran.stdout}\n${ran.stderr}`)
    if (found) return {version: found[1]}
  }
  return {missing: `${programs.join(' or ')} isn't installed`}
}

/**
 * Why `requires` (a case's [`requirement`]s) isn't met here, one reason each, with `installed` (a name's [`probe`],
 * remembered across cases).
 */
export function unmet(requires, installed) {
  return requires.flatMap(({name, minimum, text}) => {
    const found = installed(name)
    if (found.missing) return [{name, reason: `needs ${text}: ${found.missing}`}]
    if (minimum !== undefined && !atLeast(found.version, minimum)) return [{name, reason: `needs ${text}: ${name} is ${found.version}`}]
    return []
  })
}
