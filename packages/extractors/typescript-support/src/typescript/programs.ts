import path from 'node:path'
import ts from 'typescript'
import {code, escape, slash, sourceExtension} from './model.js'
import {ambientTypes, defaults, scopeToEntries, type Configuration} from './scope.js'
import type {Unresolved} from './unresolved.js'
import {missingModules, type MissingModule} from './missing.js'
import type {SourceFiles} from './files.js'
import type {Hosts} from './hosts.js'
import {ExtractorFailure, type Diagnostic} from '../report.js'
import {
  MAX_DIAGNOSTICS_LISTED,
  MAX_RESOLUTION_PASSES,
  MAX_TOLERATED_ERRORS_LISTED,
  QUIET_COMPILER_OPTIONS,
  TS_NO_INPUTS,
} from '../constants.js'
import {textOrder} from './printing.js'

/** Where a diagnostic is, relative to `root`, when it names a file: its path and line (from 1). */
function where(root: string, diagnostic: ts.Diagnostic): {path: string; line: number} | undefined {
  if (!diagnostic.file || diagnostic.start === undefined) return undefined
  return {
    path: slash(path.relative(root, diagnostic.file.fileName)),
    line: diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1,
  }
}

/**
 * A diagnostic as the extractor protocol reports one: located, with its code, and only its headline. TypeScript nests
 * the reasons under it (`Type 'string | null' is not assignable …` under the property that doesn't fit), and the last of
 * those, often all a reader sees, says nothing about which file or declaration failed.
 */
export function located(root: string, diagnostic: ts.Diagnostic): Diagnostic {
  const [headline = ''] = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').split('\n')
  return {message: unrooted(root, headline), ...where(root, diagnostic), code: `TS${diagnostic.code}`}
}

/**
 * `text` with the repository's root written `<repository>`: as the platform writes it, and as the compiler names files,
 * with `/` (on Windows, `C:/…` as well as `C:\…`).
 */
function unrooted(root: string, text: string): string {
  return text.split(root).join('<repository>').split(slash(root)).join('<repository>')
}

function diagnosticText(root: string, diagnostics: readonly ts.Diagnostic[]): string {
  return diagnostics
    .slice(0, MAX_DIAGNOSTICS_LISTED)
    .map(diagnostic => {
      const place = where(root, diagnostic)
      const location = place ? `${place.path}:${place.line}: ` : ''
      return escape(`${location}TS${diagnostic.code}: ${unrooted(root, ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))}`)
    })
    .join('\n')
}

/**
 * A composite project's options without `composite`: nothing is emitted, so it need not list every file its roots
 * reach (TS6307). What `composite` implies stays: declarations, which options such as `declarationMap` require, and
 * the tsconfig's directory as `rootDir`, which lays its output out.
 */
function uncomposite(options: ts.CompilerOptions, directory: string): ts.CompilerOptions {
  if (!options.composite) return options
  return {...options, composite: false, declaration: options.declaration ?? true, rootDir: options.rootDir ?? directory}
}

/**
 * The configurations `configs` name; without any, one over the entry points or every source. A solution
 * configuration, which has no files of its own, stands for the projects it references. Any other configuration's
 * references are its dependencies: their sources stand in for their output, which may not be built.
 */
function configurations(
  files: SourceFiles,
  hosts: Hosts,
  configs: string[],
  entryFiles: string[],
  diagnostics: ts.Diagnostic[],
  owners?: Map<string, string>,
  adopt = false,
) {
  const {root, texts, aliases, within} = files
  const result: Configuration[] = []
  const visited = new Set<string>()
  const selected = new Set(configs.map(file => path.resolve(root, file)))
  const parseConfig = (file: string, origin: string): void => {
    if (visited.has(file)) return
    visited.add(file)
    const loaded = ts.readConfigFile(file, hosts.lookup)
    if (loaded.error) {
      diagnostics.push(loaded.error)
      return
    }
    const parsed = ts.parseJsonConfigFileContent(loaded.config, hosts.configHost, path.dirname(file), {noEmit: true}, file)
    // Entry points are the roots when given, so a configuration without inputs of its own is fine.
    diagnostics.push(...parsed.errors.filter(error => !(entryFiles.length && error.code === TS_NO_INPUTS)))
    const references = parsed.projectReferences ?? []
    for (const reference of references) {
      if (!within(ts.resolveProjectReferencePath(reference))) {
        throw new Error('TypeScript project references must stay within the repository')
      }
    }
    const solution = !parsed.fileNames.length && references.length > 0
    result.push({origin, roots: parsed.fileNames, options: uncomposite(parsed.options, path.dirname(file)), references, solution})
    if (!parsed.fileNames.length) {
      // A referenced project that is selected too is its own origin: it is parsed when its turn comes.
      for (const reference of references) {
        const referenced = ts.resolveProjectReferencePath(reference)
        if (!selected.has(path.resolve(referenced))) parseConfig(referenced, origin)
      }
    }
  }
  for (const file of configs) parseConfig(path.resolve(root, file), path.resolve(root, file))
  if (configs.length && entryFiles.length) {
    scopeToEntries(
      result,
      entryFiles.map(file => path.resolve(root, file)),
      texts,
      owners,
      adopt,
    )
  }
  if (!configs.length) {
    result.push({
      origin: '',
      roots: entryFiles.length
        ? entryFiles.map(file => path.resolve(root, file))
        : [...texts.keys()].filter(
            file => sourceExtension.test(file) && !aliases.has(file) && !file.includes(`${path.sep}node_modules${path.sep}`),
          ),
      options: defaults(),
      references: [],
    })
  }
  return result
}

/**
 * The checked programs of the selected configurations (each entry point in its owner's, given `owners`), the root
 * files of all of them (`roots`), built or not (see `only`), and those of the programs built (`ownRoots`). Neither
 * lists the ambient type packages a narrowed program keeps as roots: they add globals, not API. Each pass builds them
 * from the loaded texts and loads what the compiler asked for; the passes repeat
 * until resolution settles.
 */
export async function buildPrograms(
  files: SourceFiles,
  hosts: Hosts,
  configs: string[],
  entryFiles: string[],
  owners?: Map<string, string>,
  adopt = false,
  only?: string,
): Promise<{programs: ts.Program[]; errors: ts.Diagnostic[]; roots: string[]; ownRoots: string[]}> {
  // Read alone (`--only`), every selected tsconfig is still parsed, so origins, owners and adoption are the group's,
  // but only the programs that tsconfig is the origin of are built: the others are what ran out of memory.
  const origin = only === undefined ? undefined : path.resolve(files.root, only)
  let roots: string[] = []
  let ownRoots: string[] = []
  // Loaded texts never change, so each configuration parses (and binds) a file once
  // across resolution passes, as the language service's document registry does.
  // Programs themselves are rebuilt: reusing one would keep its failed resolutions.
  const parsed = new Map<string, Map<string, ts.SourceFile>>()
  let programs: ts.Program[] = []
  let diagnostics: ts.Diagnostic[] = []
  let settled = false
  for (let iteration = 0; iteration < MAX_RESOLUTION_PASSES; iteration++) {
    files.clearRequests()
    diagnostics = []
    const all = configurations(files, hosts, configs, entryFiles, diagnostics, owners, adopt).filter(
      configuration => configuration.roots.length,
    )
    const resolved = (some: Configuration[]): string[] => some.flatMap(configuration => configuration.roots.map(file => path.resolve(file)))
    const built = all.filter(configuration => origin === undefined || configuration.origin === origin)
    roots = resolved(all)
    ownRoots = resolved(built)
    programs = built.map(configuration => {
      const options = {...configuration.options, ...QUIET_COMPILER_OPTIONS}
      const key = JSON.stringify(options)
      const cache = parsed.get(key) ?? new Map<string, ts.SourceFile>()
      parsed.set(key, cache)
      const host = hosts.compilerHost(options, cache)
      const build = (rootNames: readonly string[]): ts.Program =>
        ts.createProgram({rootNames, options, projectReferences: configuration.references, host})
      // A narrowed program keeps the ambient type packages its tsconfig's full program loads; that one is only
      // resolved, never checked.
      const ambientRoots = configuration.full ? ambientTypes(build(configuration.full), configuration.roots) : []
      return build([...configuration.roots, ...ambientRoots])
    })
    if (await files.loadRequested()) continue
    // Checking is the expensive step, so it runs only once resolution has settled.
    // Should it ever consult a file resolution missed, the pass simply repeats.
    for (const program of programs) {
      diagnostics.push(...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics(), ...program.getSyntacticDiagnostics())
      diagnostics.push(...program.getSemanticDiagnostics())
    }
    if (!(await files.loadRequested())) {
      settled = true
      break
    }
  }
  if (!settled) {
    throw new Error('TypeScript module/config resolution exceeded 64 passes; simplify `inputs.tsconfigs` or check dependency cycles')
  }
  // Errors are judged once the public API is known: those in its declarations fail it (`analysisFailure`).
  return {programs, errors: diagnostics.filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error), roots, ownRoots}
}

/** Unresolved types, each placed relative to the repository (a file outside it by its name), in order of where. */
function placedUnresolved(root: string, items: readonly Unresolved[]): Unresolved[] {
  const place = (file: string): string => {
    const relative = slash(path.relative(root, file))
    return relative.startsWith('../') || path.isAbsolute(relative) ? path.basename(file) : relative
  }
  return items
    .map(item => ({...item, file: item.file && place(item.file)}))
    .toSorted((a, b) => textOrder(a.file, b.file) || a.line - b.line || textOrder(a.name, b.name))
}

/** Where an unresolved type is written: `Missing` (src/index.d.ts:3), relative to the repository. */
function unresolvedText(root: string, items: readonly Unresolved[]): string {
  return placedUnresolved(root, items)
    .slice(0, MAX_DIAGNOSTICS_LISTED)
    .map(item => `${code(item.name)}${item.file ? ` (${escape(item.file)}:${item.line})` : ''}`)
    .join(', ')
}

/**
 * Why analysis failed: `errors` of `programs`, with what to do about them; `scoped` when entry points limit the program; the
 * types the public API uses that didn't resolve, which TypeScript may not report (it doesn't check a declaration file
 * under `skipLibCheck`); and, of `errors`, those that fail the API (`fatal`, all of them unless given).
 */
export function analysisFailure(
  {root, programs}: {root: string; programs: readonly ts.Program[]},
  errors: readonly ts.Diagnostic[],
  scoped: boolean,
  unresolvedTypes: readonly Unresolved[] = [],
  fatal: readonly ts.Diagnostic[] = errors,
): ExtractorFailure {
  // Without entry points the program is everything the tsconfig includes, so its tests and scripts fail it too.
  const guidance = [
    'Public API collection requires resolved dependencies and valid types.',
    ...missingModules(errors, programs).map(({reason, action}) => `${reason}: ${action}.`),
    ...(unresolvedTypes.length
      ? [
          `Types the public API uses didn't resolve: ${unresolvedText(root, unresolvedTypes)}. Install the dependencies that declare them, or fix the names; TypeScript reports no error for them in a declaration file it skips under \`skipLibCheck\`.`,
        ]
      : []),
    ...(scoped
      ? []
      : [
          'If the errors are in files the public API doesn\'t import, such as tests or scripts, set `inputs.entrypoints` to its source entry points (for example `{".": "src/index.ts"}`), so the program holds only what they import.',
        ]),
  ].join(' ')
  return new ExtractorFailure(
    // The summary and first error are of what fails the API (`fatal`), not errors elsewhere listed beside them.
    failureSummary(fatal.length, missingModules(fatal, programs), unresolvedTypes.length),
    firstError(root, fatal, unresolvedTypes),
    `TypeScript analysis failed. Fix the project or select \`inputs.tsconfig\` or \`inputs.entrypoints\`. ${guidance}\n${diagnosticText(root, errors)}`,
  )
}

/**
 * The first error of a failed analysis: TypeScript's first, else, for types it reported nothing for (a declaration file
 * it skips under `skipLibCheck`), the first that didn't resolve, where it is written.
 */
function firstError(root: string, errors: readonly ts.Diagnostic[], unresolvedTypes: readonly Unresolved[]): Diagnostic | undefined {
  const [error] = errors
  if (error) return located(root, error)
  const [type] = placedUnresolved(root, unresolvedTypes)
  if (!type) return undefined
  return {message: `The type ${code(type.name)} didn't resolve`, ...(type.file ? {path: type.file, line: type.line} : {})}
}

/**
 * The one line that says why analysis failed, before its first error: how many errors TypeScript reported in what the
 * public API reads, what the modules that didn't resolve need (an install, a generated client's generating step), and
 * else that types it uses didn't.
 */
function failureSummary(errors: number, missing: readonly MissingModule[], unresolvedTypes: number): string {
  const needs = missing.map(({because, action}) => `; ${because}, so ${action}`).join('')
  if (errors) return `TypeScript reported ${errors} ${errors === 1 ? 'error' : 'errors'} in the sources the public API reads${needs}`
  return `${unresolvedTypes} ${unresolvedTypes === 1 ? 'type' : 'types'} the public API uses didn't resolve; install the dependencies that declare them`
}

/**
 * A diagnostic as a warning or limitation that may be shared names it: where it is and its code, never TypeScript's
 * message, which can quote the sources (a literal type, a name). The message is in the run's log.
 */
export function attributed(root: string, diagnostic: ts.Diagnostic): Diagnostic & {code: string} {
  return {message: `TypeScript reported TS${diagnostic.code}`, ...where(root, diagnostic), code: `TS${diagnostic.code}`}
}

/** How many errors TypeScript reported outside the public API's declarations. */
function toleratedCount(errors: readonly ts.Diagnostic[]): string {
  return `TypeScript reported ${errors.length} ${errors.length === 1 ? 'error' : 'errors'} outside the public API's declarations, which don't reach its types`
}

/** Errors outside the public API's declarations, as a warning: how many, located at the first, with its code. */
export function toleratedWarning(root: string, errors: readonly ts.Diagnostic[]): Diagnostic {
  const [first] = errors
  const count = toleratedCount(errors)
  if (!first) return {message: count}
  const {code: firstCode, ...place} = attributed(root, first)
  return {...place, code: firstCode, message: `${count}. The first is ${firstCode}`}
}

/**
 * Errors outside the public API's declarations, as a limitation of the extraction: how many, and where the first few
 * are with their codes. `toleratedErrorsText` is the same with TypeScript's messages, for the run's log.
 */
export function toleratedErrors(root: string, errors: readonly ts.Diagnostic[]): string {
  const listed = errors.slice(0, MAX_TOLERATED_ERRORS_LISTED).map(error => {
    const {path: file, line, code: errorCode} = attributed(root, error)
    return escape(file === undefined ? errorCode : `${file}:${line}: ${errorCode}`)
  })
  return `${toleratedCount(errors)}:\n${listed.join('\n')}`
}

/** How many types the public API uses didn't resolve where their declarations tell TypeScript to ignore the error. */
function ignoredCount(items: readonly Unresolved[]): string {
  const types = items.length === 1 ? '1 type' : `${items.length} types`
  return `${types} the public API uses didn't resolve where the declarations tell TypeScript to ignore the error (\`@ts-ignore\` or \`@ts-expect-error\`), as they do for an optional dependency that isn't installed`
}

/**
 * Types the public API uses that didn't resolve, which the compiler accepts because their declarations tell it to
 * ignore the error, as a limitation of the extraction: how many, where the first few are, and what that misses.
 */
export function ignoredTypes(root: string, items: readonly Unresolved[]): string {
  return `${ignoredCount(items)}: ${unresolvedText(root, items)}. Each is written by the name its declaration gives it, so a change to what it stands for isn't seen; install the dependency that declares it to read it.`
}

/** Types the public API uses that didn't resolve and the compiler accepts, as a warning: how many, at the first. */
export function ignoredWarning(root: string, items: readonly Unresolved[]): Diagnostic {
  const [first] = placedUnresolved(root, items)
  const count = ignoredCount(items)
  if (!first) return {message: count}
  return {message: `${count}. The first is ${code(first.name)}`, ...(first.file ? {path: first.file, line: first.line} : {})}
}

/** Errors outside the public API's declarations with TypeScript's messages, for the run's log only. */
export function toleratedErrorsText(root: string, errors: readonly ts.Diagnostic[]): string {
  return `${toleratedCount(errors)}:\n${diagnosticText(root, errors.slice(0, MAX_TOLERATED_ERRORS_LISTED))}`
}
