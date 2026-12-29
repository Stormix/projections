// Toolchains: what the repository requires (package.json engines, .node-version, rust-toolchain.toml, global.json, the
// .NET SDK each .NET solution's global.json pins and the optional native toolchains the CI check action installs)
// against what is installed.
import {dotnetSdk} from './dotnet.ts'
import {loadUnits} from './packages.ts'
import {probe, readJson, readText} from './repo.ts'
import {compareVersions, satisfies, versionIn} from './versions.ts'
import {firstGroups, isString, optional, shape} from './guards.ts'

export type Status = 'ok' | 'warn' | 'fail'

export interface Toolchain {
  name: string
  required: string | undefined
  installed: string | undefined
  status: Status
  source: string
  optional: boolean
  /** What an optional toolchain is for, when it isn't the native extractor suites. */
  purpose?: string
  /** How to install it, when `install <name> <required>` doesn't say. */
  fix?: string
}

/** `channel = "1.101.0"` and the components and targets of rust-toolchain.toml. */
export function rustToolchainFile(root: string): {channel: string; targets: string[]} | undefined {
  const text = readText(root, 'rust-toolchain.toml')
  const channel = text && /^channel\s*=\s*"([^"]+)"/mu.exec(text)?.[1]
  if (!text || !channel) return undefined
  const targets = firstGroups(/targets\s*=\s*\[([^\]]*)\]/u.exec(text)?.[1] ?? '', /"([^"]+)"/gu)
  return {channel, targets}
}

/** Installed rustup toolchains (names such as `1.101.0-aarch64-apple-darwin`), or undefined without rustup. */
export function rustupToolchains(root: string): string[] | undefined {
  const list = probe(root, ['rustup', 'toolchain', 'list'])
  return list === undefined ? undefined : list.split('\n').map(line => line.replace(/ .*/su, ''))
}

/** The toolchains this repository uses, required versus installed. */
export function toolchains(root: string, options: {optional?: boolean} = {}): Toolchain[] {
  const found: Toolchain[] = []
  const engines = readJson(root, 'package.json', shape({engines: optional(shape({node: optional(isString)}))}))?.engines?.node
  const pinned = readText(root, '.node-version')?.trim()
  const node = process.versions.node
  const nodeOk = (!engines || satisfies(node, engines)) && (!pinned || satisfies(node, `>=${pinned}`))
  found.push({
    name: 'node',
    required: [engines, pinned && `.node-version ${pinned}`].filter(Boolean).join(', ') || undefined,
    installed: node,
    status: nodeOk ? 'ok' : 'fail',
    source: 'package.json engines, .node-version',
    optional: false,
  })
  const rust = rustToolchainFile(root)
  if (rust) {
    const installed = rustupToolchains(root)
    const has = installed?.some(name => name === rust.channel || name.startsWith(`${rust.channel}-`))
    const rustc = versionIn(probe(root, ['rustc', '--version']))
    let targetsMissing: string[] = []
    if (has) {
      const targets = probe(root, ['rustup', 'target', 'list', '--installed', '--toolchain', rust.channel])?.split('\n') ?? []
      targetsMissing = rust.targets.filter(target => !targets.includes(target))
    }
    // What rustup has: rustc's version without rustup, the pinned channel (and any targets it lacks), or rustc's.
    const rustupHas = has ? `${rust.channel}${targetsMissing.length ? ` (missing ${targetsMissing.join(', ')})` : ''}` : rustc
    found.push({
      name: 'rust',
      required: `${rust.channel}${rust.targets.length ? ` + ${rust.targets.join(', ')}` : ''}`,
      installed: installed === undefined ? (rustc ?? undefined) : rustupHas,
      status: has && !targetsMissing.length ? 'ok' : 'fail',
      source: 'rust-toolchain.toml',
      optional: false,
    })
  }
  const globalJson = readJson(root, 'global.json', shape({sdk: optional(shape({version: optional(isString)}))}))
  if (globalJson?.sdk?.version) {
    const installed = versionIn(probe(root, ['dotnet', '--version']))
    found.push({
      name: 'dotnet',
      required: globalJson.sdk.version,
      installed,
      status: installed && satisfies(installed, `>=${globalJson.sdk.version}`) ? 'ok' : 'fail',
      source: 'global.json',
      optional: false,
    })
  }
  if (options.optional) found.push(...optionalToolchains(root, globalJson?.sdk?.version !== undefined), ...dotnetSolutionSdks(root))
  return found
}

/** The .NET SDK each .NET solution's global.json pins (the .NET extractor SDK's); a missing one only warns. */
export function dotnetSolutionSdks(root: string): Toolchain[] {
  return loadUnits(root)
    .filter(unit => unit.kinds.includes('dotnet'))
    .map(unit => {
      const sdk = dotnetSdk(root, unit.path)
      return {
        name: `dotnet (${unit.path})`,
        required: sdk.version,
        installed: sdk.installed,
        status: sdk.installed ? 'ok' : 'warn',
        source: `${unit.path}/global.json`,
        optional: true,
        purpose: `for ${unit.path}`,
        fix: `install ${sdk.wanted} from https://dotnet.microsoft.com/download`,
      } satisfies Toolchain
    })
}

/** The native extractor suites' toolchains, as the CI check action installs them; missing ones only warn. */
export function optionalToolchains(root: string, skipDotnet = false): Toolchain[] {
  const action = readText(root, '.github/actions/check/action.yml') ?? ''
  const pin = (key: string) => new RegExp(`${key}:\\s*['"]?([^'"\\s]+)`).exec(action)?.[1]
  const tools: [string, string | undefined, string[]][] = [
    ['dotnet', pin('dotnet-version'), ['dotnet', '--version']],
    ['python', pin('python-version'), ['python3', '--version']],
    ['go', pin('go-version'), ['go', 'version']],
    ['java', pin('java-version'), ['java', '-version']],
    // `elixir --version` names the OTP and its runtime's version first.
    ['elixir', pin('elixir-version'), ['elixir', '-e', 'IO.puts(System.version())']],
    ['ruby', pin('ruby-version'), ['ruby', '--version']],
    ['terraform', pin('terraform_version'), ['terraform', 'version']],
  ]
  return tools
    .flatMap(([name, required, argv]) => (required && !(skipDotnet && name === 'dotnet') ? [{name, required, argv}] : []))
    .map(({name, required, argv}) => {
      const installed = versionIn(probe(root, argv))
      const wanted = required.replace(/\.x$/u, '')
      return {
        name,
        required,
        installed,
        status: installed && (installed.startsWith(wanted) || compareVersions(installed, wanted) >= 0) ? 'ok' : 'warn',
        source: '.github/actions/check/action.yml (native extractor suites)',
        optional: true,
      } satisfies Toolchain
    })
}

/** The pinned nightly the reference docs' Rust SDK pages need, and whether it is installed. */
export function nightly(root: string): {name: string | undefined; installed: boolean} {
  const name = probe(root, ['node', 'tools/scripts/reference-docs.mjs', '--nightly'])?.split('\n').pop()
  const installed = name ? (rustupToolchains(root)?.some(toolchain => toolchain.startsWith(name)) ?? false) : false
  return {name, installed}
}
