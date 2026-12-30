// The release version (docs/maintainers/releasing.md). Everything that ships, or that something shipped depends on, is
// in `packages/` (CONTRIBUTING.md#layout), and all of it releases together at one version: the Cargo workspace's
// `[workspace.package] version`, which every crate in `packages/` inherits, and the version of every npm workspace in
// `packages/`. Workspaces and crates elsewhere (`tools/`, `examples/`) are never released: they stay private at 0.0.0.
// Workspaces and crates depend on each other at exact versions, and both lockfiles record them. The workspaces and
// crates come from the root package.json's `workspaces` and Cargo.toml's `members`, the Python packages from the
// `pyproject.toml` manifests `.sdks/` names and the distributions of the Python libraries `.built-ins/` declares, the
// .NET packages from the `Directory.Build.props` manifest `.sdks/` names, the Maven artifacts from the `pom.xml` files of
// an SDK whose manifest is one, the Hex packages from the `mix.exs` manifests `.sdks/` names and the Mix projects of
// the Elixir libraries `.built-ins/` declares, and the Ruby gems from its `version.rb` manifests, so nothing here lists
// paths.
import {existsSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {parse} from 'yaml'
import {cargoMembers, npmWorkspaces} from './packages.ts'
import {readText} from './repo.ts'
import {arrayOf, either, isRecord, isString, optional, parseJson, recordOf, shape} from './guards.ts'

/** The version of everything that is never released. */
export const unreleasedVersion = '0.0.0'

/** A release version: `MAJOR.MINOR.PATCH`, optionally with a prerelease (`0.2.0-beta.1`). */
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

export interface VersionProblem {
  file: string
  line?: number
  message: string
}

/** Whether the workspace or crate at `path` (relative to the root, POSIX) is released. */
export const isReleased = (path: string): boolean => path.startsWith('packages/')

export const isVersion = (text: string): boolean => versionPattern.test(text)

/** The version a release tag names: `v0.1.0` is 0.1.0. Anything else is not a release tag. */
export function tagVersion(tag: string): string | undefined {
  const version = tag.startsWith('v') ? tag.slice(1) : undefined
  return version && isVersion(version) ? version : undefined
}

export const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length

/** `text` as a regular expression that matches it literally. */
const regexLiteral = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/gu, '\\$&')

/** The body of the TOML table `[name]`: from its header to the next header. */
export function table(text: string, name: string): {start: number; body: string} | undefined {
  const header = new RegExp(`^\\[${regexLiteral(name)}\\][ \\t]*$`, 'm').exec(text)
  if (!header) return undefined
  const start = header.index + header[0].length
  const next = /^\[/mu.exec(text.slice(start))
  return {start, body: text.slice(start, next ? start + next.index : undefined)}
}

/** `version = "…"` in a TOML table body: its value and index in the file, or `inherited` for `version.workspace = true`. */
export function tableVersion(text: string, name: string): {value: string; index: number} | 'inherited' | undefined {
  const found = table(text, name)
  if (!found) return undefined
  if (/^version\.workspace\s*=\s*true\s*$/mu.test(found.body)) return 'inherited'
  const match = /^version\s*=\s*"([^"]*)"/mu.exec(found.body)
  const value = match?.[1]
  if (!match || value === undefined) return undefined
  else return {value, index: found.start + match.index}
}

export interface Crate {
  path: string
  file: string
  name: string
  text: string
  version: string | undefined
  released: boolean
}
export interface Workspace {
  path: string
  file: string
  name: string
  manifest: Record<string, unknown>
  text: string
  released: boolean
}

export const dependencyFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

/** Inline-table dependencies with a path and a version requirement: `name = { path = "…", version = "…" }`. */
export const pathDependencies = (text: string) =>
  [...text.matchAll(/^\s*([\w-]+)\s*=\s*\{[^}\n]*\bpath\s*=\s*"[^"]+"[^}\n]*\}/gmu)].flatMap(match => {
    const requirement = /\bversion\s*=\s*"([^"]*)"/u.exec(match[0])
    const [name, range] = [match[1], requirement?.[1]]
    return requirement && name !== undefined && range !== undefined
      ? [{name, requirement: range, index: match.index + requirement.index}]
      : []
  })

/** `[[package]]` entries of Cargo.lock without a source: the workspace's own crates. */
export function lockedCrates(text: string) {
  let offset = 0
  return text.split(/^(?=\[\[package\]\])/mu).flatMap(block => {
    const start = offset
    offset += block.length
    const name = /^name = "([^"]+)"$/mu.exec(block)?.[1]
    const version = /^version = "([^"]+)"$/mu.exec(block)
    const value = version?.[1]
    if (!block.startsWith('[[package]]') || !name || !version || value === undefined || /^source = /mu.test(block)) return []
    return [{name, version: value, index: start + version.index}]
  })
}

/** A manifest in `packages/` that holds its own version: the file, its text and the version, with its index in the text. */
export interface VersionedManifest {
  file: string
  text: string
  version: {value: string; index: number} | undefined
}

/**
 * A Python package in `packages/`: its `pyproject.toml`, the `[project] version` in it, and its exact requirements
 * (`name==version`) of the Python packages that release with it.
 */
export interface PythonPackage extends VersionedManifest {
  dependencies: {name: string; value: string; index: number}[]
}

/** The Ruby gems in `packages/`: their `version.rb`, and the `VERSION` in it, which the gemspec builds at. */
export type RubyPackage = VersionedManifest

/** The .NET packages in `packages/`: their `Directory.Build.props`, and the `<Version>` in it, which every project shares. */
export type DotnetPackages = VersionedManifest

/** A Maven artifact in `packages/`: its published `pom.xml`, its own `<version>`, and its dependencies on its group's artifacts. */
export interface MavenPackage {
  file: string
  text: string
  version: {value: string; index: number} | undefined
  dependencies: {artifactId: string; value: string; index: number}[]
}

/** A Composer package in `packages/`: its `composer.json`, and the `version` in it, which Composer's artifact repositories read. */
export type ComposerPackage = VersionedManifest

/** The Hex packages in `packages/`: their `mix.exs`, and the `@version` in it, which the project's `version:` reads. */
export type MixPackage = VersionedManifest

export interface Release {
  /** The Cargo workspace's version. */
  version: string | undefined
  crates: Crate[]
  workspaces: Workspace[]
  python: PythonPackage[]
  dotnet: DotnetPackages[]
  maven: MavenPackage[]
  composer: ComposerPackage[]
  mix: MixPackage[]
  ruby: RubyPackage[]
}

const isSdkDeclaration = shape({manifest: optional(isString), root: optional(isString)})

/** The directories a POM's search never enters: build output and installed dependencies. */
const unsearched = new Set(['build', 'target', 'node_modules'])

/** Every `pom.xml` under `directory` (repository-relative), its build output aside. */
function pomsUnder(root: string, directory: string): string[] {
  const absolute = join(root, directory)
  if (!existsSync(absolute)) return []
  return readdirSync(absolute, {withFileTypes: true})
    .flatMap(entry => {
      if (entry.isDirectory() && !unsearched.has(entry.name)) return pomsUnder(root, `${directory}/${entry.name}`)
      else if (entry.isFile() && entry.name === 'pom.xml') return [`${directory}/pom.xml`]
      else return []
    })
    .toSorted()
}

/** A POM's text before its dependencies, with its `<parent>` blanked out: where its own coordinates are. */
const pomHead = (text: string) => {
  const end = text.indexOf('<dependencies>')
  return (end < 0 ? text : text.slice(0, end)).replace(/<parent>[\s\S]*?<\/parent>/u, parent => ' '.repeat(parent.length))
}

/** A POM's own `<version>`: the first after its `<artifactId>`, outside its `<parent>` and before its dependencies. */
export function pomVersion(text: string): {value: string; index: number} | undefined {
  const found = /<artifactId>[^<]*<\/artifactId>\s*<version>([^<]*)<\/version>/u.exec(pomHead(text))
  const value = found?.[1]
  if (!found || value === undefined) return undefined
  return {value, index: found.index + found[0].length - '</version>'.length - value.length}
}

/** A POM's dependencies on artifacts of `group`, each with its version and where it is. */
export function pomDependencies(text: string, group: string): {artifactId: string; value: string; index: number}[] {
  return [...text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/gu)].flatMap(found => {
    const body = found[1] ?? ''
    const artifactId = /<artifactId>([^<]*)<\/artifactId>/u.exec(body)?.[1]
    const version = /<version>([^<]*)<\/version>/u.exec(body)
    const value = version?.[1]
    if (!body.includes(`<groupId>${group}</groupId>`) || !artifactId || !version || value === undefined) return []
    const index = found.index + '<dependency>'.length + version.index + '<version>'.length
    return [{artifactId, value, index}]
  })
}

/**
 * The Maven artifacts that release: each `pom.xml` under an extractor SDK (`.sdks/`) whose manifest is a POM, with its
 * dependencies on its own group's artifacts, which release with it.
 */
export function mavenPackages(root: string): MavenPackage[] {
  const directory = join(root, '.sdks')
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter(name => name.endsWith('.yaml'))
    .toSorted()
    .flatMap(name => {
      const declared: unknown = parse(readText(root, `.sdks/${name}`) ?? '')
      if (!isSdkDeclaration(declared) || !declared.manifest?.endsWith('pom.xml') || !declared.root || !isReleased(declared.root)) return []
      return pomsUnder(root, declared.root).flatMap(file => {
        const text = readText(root, file)
        if (text === undefined) return []
        const group = /<groupId>([^<]*)<\/groupId>/u.exec(pomHead(text))?.[1] ?? ''
        return [{file, text, version: pomVersion(text), dependencies: pomDependencies(text, group)}]
      })
    })
}

/** The manifests that the extractor SDKs (`.sdks/`) name, whose file name ends with `suffix`. */
function sdkManifests(root: string, suffix: string): string[] {
  const directory = join(root, '.sdks')
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter(name => name.endsWith('.yaml'))
    .toSorted()
    .flatMap(name => {
      const declared: unknown = parse(readText(root, `.sdks/${name}`) ?? '')
      const file = isSdkDeclaration(declared) ? declared.manifest : undefined
      return file?.endsWith(suffix) ? [file] : []
    })
}

const isBuiltInDeclaration = shape({parts: optional(recordOf(shape({library: optional(either(isString, arrayOf(isString)))})))})

/** The libraries the built-ins declare (`.built-ins/`), in the order their declarations list them. */
function builtInLibraries(root: string): string[] {
  const directory = join(root, '.built-ins', 'extractors')
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter(name => name.endsWith('.yaml'))
    .toSorted()
    .flatMap(name => {
      const declared: unknown = parse(readText(root, `.built-ins/extractors/${name}`) ?? '')
      if (!isBuiltInDeclaration(declared)) return []
      return Object.values(declared.parts ?? {}).flatMap(part => [part.library ?? []].flat())
    })
}

/**
 * The `pyproject.toml` of each distribution that ships a Python library a built-in declares (`.built-ins/`): the nearest
 * one above a library that is a package (it has an `__init__.py`).
 */
function builtInDistributions(root: string): string[] {
  return builtInLibraries(root).flatMap(library => {
    if (readText(root, `${library}/__init__.py`) === undefined) return []
    const parts = library.split('/')
    for (let length = parts.length - 1; length > 0; length--) {
      const file = `${parts.slice(0, length).join('/')}/pyproject.toml`
      if (readText(root, file) !== undefined) return [file]
    }
    return []
  })
}

/**
 * The Python packages that release: each `pyproject.toml` in `packages/` an extractor SDK (`.sdks/`) names as its
 * manifest, or that ships a built-in's Python library (`.built-ins/`).
 */
export function pythonPackages(root: string): PythonPackage[] {
  const files = [...new Set([...sdkManifests(root, 'pyproject.toml'), ...builtInDistributions(root)])]
  const manifests = files.flatMap(file => {
    if (!isReleased(file)) return []
    const text = readText(root, file)
    if (text === undefined) return []
    const version = tableVersion(text, 'project')
    const name = /^name\s*=\s*"([^"]+)"/mu.exec(table(text, 'project')?.body ?? '')?.[1]
    return [{file, text, name, version: typeof version === 'object' ? version : undefined}]
  })
  const released = new Set(manifests.flatMap(manifest => (manifest.name ? [manifest.name] : [])))
  return manifests.map(({file, text, version}) => ({file, text, version, dependencies: pythonRequirements(text, released)}))
}

/** A `[project]` table's exact requirements (`"name==version"`) of the packages in `released`, each with its index. */
export function pythonRequirements(text: string, released: ReadonlySet<string>): {name: string; value: string; index: number}[] {
  const found = table(text, 'project')
  if (!found) return []
  return [...found.body.matchAll(/"([A-Za-z0-9][\w.-]*)==([^"]*)"/gu)].flatMap(match => {
    const [whole, name, value] = match
    if (name === undefined || value === undefined || !released.has(name)) return []
    return [{name, value, index: found.start + match.index + whole.length - 1 - value.length}]
  })
}

/** `<Version>…</Version>` in an MSBuild file: its value and the index of the value in the file. */
export function msbuildVersion(text: string): {value: string; index: number} | undefined {
  const match = /<Version>([^<]*)<\/Version>/u.exec(text)
  const value = match?.[1]
  return match && value !== undefined ? {value, index: match.index + '<Version>'.length} : undefined
}

/**
 * The .NET packages that release: each `Directory.Build.props` in `packages/` an extractor SDK (`.sdks/`) names as its
 * manifest, whose `<Version>` every project under it packs with.
 */
export function dotnetPackages(root: string): DotnetPackages[] {
  return sdkManifests(root, 'Directory.Build.props').flatMap(file => {
    if (!isReleased(file)) return []
    const text = readText(root, file)
    if (text === undefined) return []
    return [{file, text, version: msbuildVersion(text)}]
  })
}

/** A `composer.json`'s own `"version"`, a top-level member written two spaces in: its value and the index of the value. */
export function composerVersion(text: string): {value: string; index: number} | undefined {
  const match = /^ {2}"version":\s*"([^"]*)"/mu.exec(text)
  const value = match?.[1]
  if (!match || value === undefined) return undefined
  else return {value, index: match.index + match[0].length - value.length - 1}
}

/**
 * The `composer.json` of each Composer package that ships a PHP library a built-in declares (`.built-ins/`): the nearest
 * one at or above the library's directory, below the PHP SDK's own.
 */
function builtInComposerPackages(root: string): string[] {
  const sdk = 'packages/extractors/sdk-php'
  return builtInLibraries(root).flatMap(library => {
    if (!library.startsWith(`${sdk}/`)) return []
    const parts = library.split('/')
    for (let length = parts.length; length > sdk.split('/').length; length--) {
      const file = `${parts.slice(0, length).join('/')}/composer.json`
      if (readText(root, file) !== undefined) return [file]
    }
    return []
  })
}

/**
 * The Composer packages that release: each `composer.json` in `packages/` an extractor SDK (`.sdks/`) names as its
 * manifest, or that ships a built-in's PHP library (`.built-ins/`).
 */
export function composerPackages(root: string): ComposerPackage[] {
  const files = [...new Set([...sdkManifests(root, 'composer.json'), ...builtInComposerPackages(root)])]
  return files.flatMap(file => {
    if (!isReleased(file)) return []
    const text = readText(root, file)
    if (text === undefined) return []
    return [{file, text, version: composerVersion(text)}]
  })
}

/** `@version "…"` in a mix.exs: its value and the index of the value in the file. */
export function mixVersion(text: string): {value: string; index: number} | undefined {
  const match = /^[ \t]*@version "([^"]*)"$/mu.exec(text)
  const value = match?.[1]
  return match && value !== undefined ? {value, index: match.index + match[0].length - value.length - 1} : undefined
}

/**
 * The Hex packages that release: each `mix.exs` in `packages/` an extractor SDK (`.sdks/`) names as its manifest, or
 * that is a built-in's Elixir library (`.built-ins/`), a Mix project.
 */
export function mixPackages(root: string): MixPackage[] {
  const libraries = builtInLibraries(root)
    .map(library => `${library}/mix.exs`)
    .filter(file => readText(root, file) !== undefined)
  return [...new Set([...sdkManifests(root, 'mix.exs'), ...libraries])].flatMap(file => {
    if (!isReleased(file)) return []
    const text = readText(root, file)
    if (text === undefined) return []
    return [{file, text, version: mixVersion(text)}]
  })
}

/** `VERSION = "…"` in a Ruby file: its value and the index of the value in the file. */
export function rubyVersion(text: string): {value: string; index: number} | undefined {
  const match = /^\s*VERSION = "([^"]*)"$/mu.exec(text)
  const value = match?.[1]
  if (!match || value === undefined) return undefined
  return {value, index: match.index + match[0].length - value.length - 1}
}

/** The Ruby gems that release: each `version.rb` in `packages/` an extractor SDK (`.sdks/`) names as its manifest. */
export function rubyPackages(root: string): RubyPackage[] {
  return sdkManifests(root, 'version.rb').flatMap(file => {
    if (!isReleased(file)) return []
    const text = readText(root, file)
    if (text === undefined) return []
    return [{file, text, version: rubyVersion(text)}]
  })
}

/** The release version in a Cargo.toml's text: its `[workspace.package] version`. */
export function cargoVersion(cargo: string): string | undefined {
  const workspaceVersion = tableVersion(cargo, 'workspace.package')
  return typeof workspaceVersion === 'object' ? workspaceVersion.value : undefined
}

export function readRelease(root: string): Release {
  const version = cargoVersion(readText(root, 'Cargo.toml') ?? '')
  const crates = cargoMembers(root).flatMap(path => {
    const file = `${path}/Cargo.toml`
    const text = readText(root, file) ?? ''
    const name = /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/u.exec(text)?.[1]
    if (!name) return []
    const own = tableVersion(text, 'package')
    return [{path, file, name, text, version: own === 'inherited' ? version : own?.value, released: isReleased(path)}]
  })
  const workspaces = npmWorkspaces(root).flatMap(path => {
    const file = `${path}/package.json`
    const text = readText(root, file)
    if (text === undefined) return []
    const manifest = parseJson(text, isRecord, file)
    return [{path, file, name: String(manifest.name), manifest, text, released: isReleased(path)}]
  })
  return {
    version,
    crates,
    workspaces,
    python: pythonPackages(root),
    dotnet: dotnetPackages(root),
    maven: mavenPackages(root),
    composer: composerPackages(root),
    mix: mixPackages(root),
    ruby: rubyPackages(root),
  }
}
