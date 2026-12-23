// Building a renderer with Vite from its package's source `renderer.json`: reading it, and the build options it gives.
import type {UserConfig} from 'vite'
import {packagePath, readSourceFile, sourceFileExists} from '../build/source.mjs'
import type {RendererBuildOptions, RendererJsx} from './vite.js'
import {parseRendererSource, type RendererSource} from './source.js'

/** What went wrong, in words. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The directory a source file is in, absolute. */
function sourceDirectory(file: string): string {
  return packagePath(file, '..')
}

/** Where `rendererConfig()` reads a renderer's source when given none: the package's own `renderer.json`. */
export const defaultRendererSource = 'renderer.json'

/**
 * Reads and validates the renderer source at `file` (relative to the current directory; see `parseRendererSource`).
 *
 * @throws `Error` naming the file and its first problem.
 */
export function readRendererSource(file: string): RendererSource {
  let value: unknown
  try {
    value = readSourceFile(file)
  } catch (error) {
    throw new Error(`Cannot read the renderer source ${file}: ${message(error)}`, {cause: error})
  }
  try {
    return parseRendererSource(value)
  } catch (error) {
    throw new Error(`${file}: ${message(error)}`, {cause: error})
  }
}

/** The manifest's fields, which the package's source `renderer.json` holds and `rendererConfig` may give too. */
type ManifestOptions = 'name' | 'title' | 'handles' | 'comparisonModes' | 'accepts' | 'nouns' | 'nests'

/**
 * A renderer build whose manifest comes from the package's source `renderer.json` (see `RendererSource`), and whose
 * view or entry, JSX settings, stylesheets and capabilities come from code, in the team's Vite config, where its dev
 * server reads them too. A manifest field given here as well joins the source's: a field only one of them gives is
 * taken from it, and one both give must be the same, or the build fails naming it. So `{view, name}` is one: its
 * `title` comes from the source, and without a source the build fails asking for it.
 */
export type RendererSourceBuildOptions = Omit<RendererBuildOptions, ManifestOptions | 'outDir'> &
  Partial<Pick<RendererBuildOptions, ManifestOptions>> & {
    /** The source `renderer.json`, relative to the current directory (default `renderer.json`). */
    source?: string
    /** Output directory; default the source's `build.output`, else its `output` when that's a directory, else `dist`. */
    outDir?: string
  }

/**
 * `value` with its objects' keys sorted by code unit (an object's keys are distinct, so no two compare equal, as
 * `"\u00e9"` and `"e\u0301"` would by locale) and undefined fields left out, so equal JSON compares equal.
 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, field]) => [key, canonical(field)]),
  )
}

/**
 * The manifest field `name` of a build: the source's or the code's, whichever gives it.
 *
 * @throws `Error` when both give it, differently: a field set in two places would drop one silently.
 */
function joinedField<T>(name: ManifestOptions, code: T | undefined, source: T, file: string): T {
  if (code === undefined) return source
  if (source === undefined) return code
  if (JSON.stringify(canonical(code)) === JSON.stringify(canonical(source))) return source
  throw new Error(
    `${file}: ${name} differs: rendererConfig gives ${JSON.stringify(code)}, ${file} gives ${JSON.stringify(source)}. ` +
      `Set it in one place, ${file}, which holds the manifest`,
  )
}

/**
 * Where a source's build writes by default: its `build.output`, always a directory, or its `output` unless that's a
 * single HTML file.
 */
function sourceOutDir(source: RendererSource, directory: string): string | undefined {
  if (source.build) return packagePath(directory, source.build.output)
  if (source.output === undefined || /\.html?$/iu.test(source.output)) return undefined
  return packagePath(directory, source.output)
}

/**
 * The build options for the renderer source read from `file`: its manifest's fields, joined with any `options` gives
 * (see `RendererSourceBuildOptions`), and the rest of the build (the view or entry) from code.
 *
 * @throws `Error` naming a manifest field `options` and the source both give, differently.
 */
export function rendererSourceOptions(
  source: RendererSource,
  file: string,
  options: Omit<RendererSourceBuildOptions, 'source'> = {},
): RendererBuildOptions {
  const {outDir, ...build} = options
  const output = outDir ?? sourceOutDir(source, sourceDirectory(file))
  const comparisonModes = joinedField('comparisonModes', build.comparisonModes, source.comparisonModes, file)
  const accepts = joinedField('accepts', build.accepts, source.accepts, file)
  const nouns = joinedField('nouns', build.nouns, source.nouns, file)
  const nests = joinedField('nests', build.nests, source.nests, file)
  return {
    ...build,
    name: joinedField('name', build.name, source.name, file),
    title: joinedField('title', build.title, source.title, file),
    handles: joinedField('handles', build.handles, source.handles, file),
    ...(comparisonModes ? {comparisonModes} : {}),
    ...(accepts ? {accepts} : {}),
    ...(nouns ? {nouns} : {}),
    ...(nests ? {nests} : {}),
    ...(output === undefined ? {} : {outDir: output}),
  }
}

/**
 * The build options `rendererConfig` builds from: `options` joined with the package's source `renderer.json` (its
 * `source`, default `renderer.json`) when there is one, which gives any manifest field `options` doesn't, `title`
 * included. A package without one, as the built-in renderers are, gives its whole manifest in `options`.
 *
 * @throws `Error` when there is no source and `options` gives no `name` or no `title`, when the source can't be read or
 * is invalid, or when a manifest field differs between the two.
 */
export function rendererBuildOptions(options: RendererBuildOptions | RendererSourceBuildOptions): RendererBuildOptions {
  const {source, ...build} = 'source' in options ? options : {...options, source: undefined}
  const file = source ?? defaultRendererSource
  const {name, title} = build
  if (source === undefined && !sourceFileExists(file)) {
    if (name === undefined || title === undefined) {
      throw new Error(`rendererConfig needs a name and a title, or a ${file} beside it that holds the manifest; there is no ${file}`)
    }
    return {...build, name, title}
  }
  return rendererSourceOptions(readRendererSource(file), file, build)
}

/** Vite's esbuild options for `jsx`: the automatic runtime of a package, or a classic factory. */
export function esbuildJsx(jsx: RendererJsx): NonNullable<UserConfig['esbuild']> {
  if ('importSource' in jsx) return {jsx: 'automatic', jsxImportSource: jsx.importSource}
  return {jsx: 'transform', jsxFactory: jsx.factory, ...(jsx.fragment ? {jsxFragment: jsx.fragment} : {})}
}

/** Imports of `styles` (absolute or root-relative paths), one per line. */
export function styleImports(styles: readonly string[] | undefined): string {
  return (styles ?? []).map(style => `import ${JSON.stringify(style)}\n`).join('')
}
