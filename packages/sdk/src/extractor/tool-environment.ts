// The environment and limits a tool the SDK's runner runs (tool-runner.ts) gets, as every SDK gives its tools: a base
// environment, the variables the definition grants, and stdout bounded by the definition's `execution.maxOutputBytes`.
import {DEFAULT_STDOUT, MAX_STDOUT} from './constants/contract.generated.ts'

/**
 * The variables every tool's base environment copies from the extractor's environment when it has them: the search
 * path, the Windows directory, the temporary directory the runner gives the extractor, the toolchain caches the runner
 * gives every extractor (Go's build and module caches, Cargo's target directory, and the list of those it set), and on
 * Windows the machine's locations and settings the runner gives every extractor and the empty stand-ins for the user's
 * data folders it gives one unless the definition grants the real ones; and, offline, the ecosystems' offline variables
 * the runner sets.
 */
export const BASE_VARIABLES: readonly string[] = [
  'PATH',
  'SystemRoot',
  'TMPDIR',
  'TMP',
  'TEMP',
  'GOCACHE',
  'GOMODCACHE',
  'CARGO_TARGET_DIR',
  'PROJECTIONS_TOOLCHAIN_CACHES',
  'SystemDrive',
  'windir',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'CommonProgramW6432',
  'ProgramData',
  'ALLUSERSPROFILE',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_ARCHITEW6432',
  'PATHEXT',
  'ComSpec',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'APPDATA',
  'LOCALAPPDATA',
  // Set only offline (`--offline`), by the runner, so the tools an extractor runs download nothing where they can help it.
  'CARGO_NET_OFFLINE',
  'GOPROXY',
  'GONOPROXY',
  'npm_config_offline',
  'YARN_ENABLE_OFFLINE_MODE',
  'COREPACK_ENABLE_NETWORK',
  'PIP_NO_INDEX',
  'UV_OFFLINE',
  'COMPOSER_DISABLE_NETWORK',
  'MAVEN_ARGS',
  'GIT_NO_LAZY_FETCH',
]

/** The definition's `execution` setting `key`, when it has it. */
function setting(definition: unknown, key: string): unknown {
  const settings: unknown = typeof definition === 'object' && definition !== null ? Reflect.get(definition, 'execution') : undefined
  return typeof settings === 'object' && settings !== null ? Reflect.get(settings, key) : undefined
}

/**
 * The most a tool may write to stdout: what the extractor itself may write, the definition's `execution.maxOutputBytes`
 * (`DEFAULT_STDOUT` unless it says otherwise, never more than `MAX_STDOUT`).
 */
export function maxToolOutput(definition: unknown): number {
  const bytes = setting(definition, 'maxOutputBytes')
  if (typeof bytes !== 'number' || !Number.isInteger(bytes)) return DEFAULT_STDOUT
  return Math.min(Math.max(bytes, 1), MAX_STDOUT)
}

/** The names of the environment variables the definition grants its tools (`execution.environment`). */
export function grantedVariables(definition: unknown): string[] {
  const granted = setting(definition, 'environment')
  if (granted === undefined) return []
  if (!Array.isArray(granted) || !granted.every(name => typeof name === 'string')) {
    throw new TypeError("The definition's execution.environment must be an array of variable names")
  }
  return [...granted]
}

/**
 * The environment a tool runs with: the base one (a UTF-8 locale, UTC, and {@link BASE_VARIABLES}) plus each of
 * `names` the extractor's environment `from` has, all with its values.
 */
export function toolEnvironment(names: readonly string[], from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const environment: Record<string, string> = {LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TZ: 'UTC'}
  for (const name of [...BASE_VARIABLES, ...names]) {
    const value = from[name]
    if (value !== undefined) environment[name] = value
  }
  return environment
}
