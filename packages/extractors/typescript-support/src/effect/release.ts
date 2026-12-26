import path from 'node:path'
import ts from 'typescript'
import {ExtractorError} from '../report.js'
import {slash, type Project} from '../typescript/model.js'

/** What effect-di reads differently in each Effect major it supports. */
export interface Release {
  major: number
  /** The directory, inside the package, holding each module's declarations as `<Module>.d.ts`. */
  declarations: string
  /** The `Context` constructors that declare a tag as a value keyed by its string: `Context.GenericTag(…)`. */
  valueTags: ReadonlySet<string>
  /** The Layer constructors whose name says they tie what they acquire to the Layer's scope (`Layer.scoped`). */
  scopedConstructors: ReadonlySet<string>
  /**
   * The Layer constructors that close the scope their effect requires over the Layer's own (`Layer.effect`), so one
   * built from an effect that requires `Scope` acquires a resource with a finalizer.
   */
  scopeClosing: ReadonlySet<string>
  /** The Layer constructors that take the tag they provide first (`Layer.succeed(Database, …)`). */
  taggedConstructors: ReadonlySet<string>
  /** Whether `Effect.provide` takes `{local: true}` to build its Layers in a memo map of their own. */
  localProvide: boolean
}

/**
 * The Effect majors effect-di reads, by major. Effect 4 moved each module's declarations from `dist/dts` to `dist`,
 * declares a tag value with `Context.Service` rather than `Context.GenericTag`, and dropped `Layer.scoped` for a
 * `Layer.effect` that closes the scope its effect requires.
 */
const releases: Readonly<Record<string, Omit<Release, 'major'>>> = {
  '3': {
    declarations: 'dist/dts',
    valueTags: new Set(['GenericTag']),
    scopedConstructors: new Set(['scoped', 'scopedDiscard', 'scopedContext']),
    scopeClosing: new Set(),
    taggedConstructors: new Set(['succeed', 'sync', 'effect', 'scoped']),
    localProvide: false,
  },
  '4': {
    declarations: 'dist',
    valueTags: new Set(['Service']),
    scopedConstructors: new Set(),
    scopeClosing: new Set(['effect', 'effectContext', 'effectDiscard']),
    taggedConstructors: new Set(['succeed', 'sync', 'effect']),
    localProvide: true,
  },
}

const supported = Object.keys(releases).join(' and ')

/** The major of a semantic version (`4` for `4.2.0`, `4.0.0-beta.1`), or undefined when it isn't one. */
const majorOf = (version: string): string | undefined => /^(\d+)\.\d+\.\d+/u.exec(version)?.[1]

/** The release effect-di reads `version` as, or undefined for a major it doesn't read. */
function releaseFor(version: string): Release | undefined {
  const major = majorOf(version)
  const release = major === undefined ? undefined : releases[major]
  return major !== undefined && release ? {major: Number(major), ...release} : undefined
}

/** An installed copy of Effect: its directory, the version its manifest declares, and that major's release. */
export interface Installed {
  directory: string
  version: string
  release: Release | undefined
}

/**
 * The installed Effect packages the compiler read, found by their manifests among the texts it loaded. A file belongs
 * to the package whose manifest is nearest above it, so a module is Effect's only when that manifest names `effect`.
 */
class Packages {
  private readonly directories = new Map<string, Installed | undefined>()
  private readonly texts: ReadonlyMap<string, string>

  constructor(texts: ReadonlyMap<string, string>) {
    this.texts = texts
  }

  /** The Effect package `file` is part of, if it is part of one. */
  of(file: string): Installed | undefined {
    return this.at(path.dirname(path.resolve(file)))
  }

  private at(directory: string): Installed | undefined {
    if (this.directories.has(directory)) return this.directories.get(directory)
    const manifest = this.manifest(directory)
    const parent = path.dirname(directory)
    let found: Installed | undefined
    if (manifest?.name === 'effect' && typeof manifest.version === 'string') {
      found = {directory, version: manifest.version, release: releaseFor(manifest.version)}
    } else if (manifest?.name === undefined && parent !== directory) {
      // A manifest without a name (`{"type": "module"}`) only sets how its directory's files load.
      found = this.at(parent)
    }
    this.directories.set(directory, found)
    return found
  }

  /** A manifest as the compiler reads one: what parses of it, so one it can't read names no package, as for the compiler. */
  private manifest(directory: string): {name?: unknown; version?: unknown} | undefined {
    const file = path.join(directory, 'package.json')
    const text = this.texts.get(file)
    if (text === undefined) return undefined
    const {config} = ts.parseConfigFileTextToJson(file, text) as {config?: unknown}
    return typeof config === 'object' && config !== null ? config : undefined
  }
}

/**
 * The Effect packages of each source file's extraction, which tell a declaration of Effect's from any other. Keyed by
 * the source files themselves, so extractions running side by side each read their own.
 */
const packagesOf = new WeakMap<ts.SourceFile, Packages>()

/** The installed Effect package that declares `node`, as its extraction found it. */
const installedAt = (node: ts.Node): Installed | undefined => {
  const source = node.getSourceFile()
  return packagesOf.get(source)?.of(source.fileName)
}

/** The Effect release that declares `node`, when Effect declares it. */
export function releaseOf(node: ts.Node): Release | undefined {
  return installedAt(node)?.release
}

/** The module of the Effect release that declares `node` (`Layer` for `dist/Layer.d.ts` in Effect 4), if Effect does. */
export function effectModule(node: ts.Node): {module: string; release: Release} | undefined {
  const installed = installedAt(node)
  const release = installed?.release
  if (!installed || !release) return undefined
  const relative = slash(path.relative(installed.directory, path.resolve(node.getSourceFile().fileName)))
  const declared = new RegExp(`^${release.declarations}/([^/]+)\\.d\\.ts$`, 'u').exec(relative)
  const source = /^src\/([^/]+)\.ts$/u.exec(relative)
  const module = declared?.[1] ?? source?.[1]
  return module === undefined ? undefined : {module, release}
}

/**
 * The Effect each program resolves `effect` to, as its own module resolution finds it, read from the manifest of the
 * package installed there. A program that doesn't resolve `effect` doesn't use it. Fails when a program resolves a
 * major effect-di doesn't read, rather than reading its declarations as another major's.
 */
export function detectReleases(project: Project): Installed[] {
  const packages = new Packages(project.texts)
  for (const program of project.programs) {
    for (const source of program.getSourceFiles()) packagesOf.set(source, packages)
  }
  const host: ts.ModuleResolutionHost = {
    fileExists: file => project.texts.has(path.resolve(file)),
    readFile: file => project.texts.get(path.resolve(file)),
  }
  const found: Installed[] = []
  for (const program of project.programs) {
    const [containing] = program.getRootFileNames()
    if (containing === undefined) continue
    const resolved = ts.resolveModuleName('effect', containing, program.getCompilerOptions(), host).resolvedModule
    const installed = resolved && packages.of(resolved.resolvedFileName)
    if (!installed) continue
    if (!installed.release) {
      const manifest = slash(path.relative(project.root, path.join(installed.directory, 'package.json')))
      const inside = !manifest.startsWith('../') && !path.isAbsolute(manifest)
      const summary = `effect-di reads Effect ${supported}; this project resolves effect ${installed.version}`
      throw new ExtractorError(
        summary,
        {message: summary, ...(inside ? {path: manifest} : {})},
        `${summary}. Upgrade Effect to a supported major, or point inputs.tsconfig at a project that uses one.`,
      )
    }
    found.push(installed)
  }
  return found
}
