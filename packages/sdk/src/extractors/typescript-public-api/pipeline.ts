import path from 'node:path'
import {
  AddsNothingAlone,
  analysisFailure,
  code,
  describeExport,
  entryModule,
  entrySource,
  evidence,
  exportedSymbols,
  extraction,
  ExtractorFailure,
  foundPackage,
  hasRuntimeSurface,
  id,
  isTypeOnlyExport,
  MemberNodes,
  native,
  resolve,
  selectTypeScript,
  slash,
  sort,
  ignoredTypes,
  ignoredWarning,
  toleratedErrors,
  toleratedErrorsText,
  toleratedWarning,
  apiEntries,
  wildcardReporters,
  type Diagnostic,
  type Entity,
  type Extraction,
  type ExtractorContext,
  type Json,
  type Warned,
} from '@githubnext/projections-typescript-support/api'
import {Context, Pipeline, type Stage, type StageName, stageNames} from '../../extractor/pipeline.ts'
import {inTurn} from '../turns.ts'
import {analyzeNow, type Analysis} from './analysis.ts'
import {options, type Options} from './options.ts'
import {Api, ENTITY, NAMESPACE, RESERVED, type ApiContext, type Export} from './api.ts'
import {strippedInternal, strippedMember} from './internal.ts'
import {withoutInternal} from './internal-facts.ts'
import {newReporters, strippedExport} from './internal-exports.ts'
import {withoutInternalEnumMembers} from './internal-enums.ts'

/** A named step of typescript-public-api's composition. */
export type ApiStage = Stage<Api>

/** typescript-public-api's stage names, each `typescript-public-api/` and the stage's own name. */
export const TYPESCRIPT_PUBLIC_API = stageNames('typescript-public-api', {
  /** Finds the entry points: each package's `exports` (or `types`), or `inputs.entrypoints`. */
  ENTRIES: 'entries',
  /** Lists what each entry point exports, resolved through re-exports, without reading any declaration yet. */
  EXPORTS: 'exports',
  /** Reads each export's declaration and draws it: its signature and contract facts. */
  DECLARATIONS: 'declarations',
  /** Draws the public members of each drawn class and interface. */
  MEMBERS: 'members',
  /**
   * Under a tsconfig that sets `stripInternal`, leaves out the exports and members marked `@internal` that the compiler
   * leaves out of the declaration files it emits, so they are never the package's API.
   */
  STRIP_INTERNAL: 'strip-internal',
  /**
   * Records each drawn entity's declaration as TypeScript's declaration emit prints it (`contract.printed`), so a change
   * the other facts miss still shows. Not in `defaults(options)` yet: `printed()` composes it.
   */
  PRINTED: 'printed',
})

/** The extraction's schema. */
export const SCHEMA = 'api/v0'
/** The ecosystem the extraction declares in its metadata. */
export const ECOSYSTEM = 'typescript'

/** An export's entity ID: its package, public subpath and exported name. */
export function exportId(pkg: string, subpath: string, name: string): string {
  return id(NAMESPACE, pkg, subpath, name)
}

/** What the built-in's own stages threw, as they threw it, whichever stage ran them. */
const ownFailures = new WeakSet<object>()

/**
 * One of the built-in's own stages: what it throws is marked as the built-in's, so it fails the extraction as it is,
 * while a stage that replaces it under its name fails as an extension's, unless what fails is the built-in's own stage
 * it runs.
 */
function own(name: StageName, body: (context: ApiContext) => void): ApiStage {
  return {
    name,
    run(context: ApiContext) {
      try {
        body(context)
      } catch (error) {
        if (typeof error === 'object' && error !== null) ownFailures.add(error)
        throw error
      }
    },
  }
}

/** The entries stage (`TYPESCRIPT_PUBLIC_API.ENTRIES`): each package's entry points, or `inputs.entrypoints`. */
export function entries(): ApiStage {
  return own(TYPESCRIPT_PUBLIC_API.ENTRIES, context => {
    context.analysis.entries = apiEntries(context.analysis.analysis.project)
  })
}

/**
 * The exports stage (`TYPESCRIPT_PUBLIC_API.EXPORTS`): what each entry point exports (`exportsOf`). Not `exports`,
 * which CommonJS reserves.
 */
export function exportsStage(): ApiStage {
  return own(TYPESCRIPT_PUBLIC_API.EXPORTS, context => {
    context.analysis.exports = exportsOf(context.analysis)
  })
}

/**
 * Every name the entry points export, in their order, with the symbols spelled by name in signatures (`api.exported`
 * and `api.qualified`), which they set, and the entry points that export any (`api.listed`).
 */
export function exportsOf(api: Api): Export[] {
  const {project} = api.analysis
  const {exported, qualified} = exportedSymbols(project, api.entries)
  api.exported = exported
  api.qualified = qualified
  const found = api.entries.flatMap(entry => {
    const {checker} = entrySource(project, entry)
    const module = entryModule(project, entry)
    const aliases = checker.getExportsOfModule(module)
    if (aliases.length) api.listed.add(entry)
    return aliases.map((alias): Omit<Export, 'reported'> => {
      const symbol = resolve(checker, alias)
      const typeOnly = hasRuntimeSurface(symbol) && isTypeOnlyExport(checker, module, alias.name)
      return {
        entry,
        name: alias.name,
        id: exportId(entry.pkg.name, entry.subpath, alias.name),
        checker,
        symbol,
        declaration: symbol?.valueDeclaration ?? symbol?.declarations?.[0],
        ...(typeOnly ? {typeOnly: true} : {}),
      }
    })
  })
  return reporting(found)
}

/**
 * `found`, each export with whether its entry reports it among them alone (`Export.reported`): an export a stage left out
 * reports nothing, so the declaration it reported is reported by another that it kept.
 */
function reporting(found: readonly Omit<Export, 'reported'>[]): Export[] {
  const reports = wildcardReporters(found)
  return found.map(item => ({
    ...item,
    reported: item.declaration === undefined || reports(item.entry, item.name, item.declaration, item.typeOnly),
  }))
}

/** The declarations stage (`TYPESCRIPT_PUBLIC_API.DECLARATIONS`): each export's declaration, drawn (`declare`). */
export function declarations(): ApiStage {
  return own(TYPESCRIPT_PUBLIC_API.DECLARATIONS, context => {
    // Which entry reports each declaration is decided again among the exports the stages kept.
    context.analysis.exports = reporting(context.analysis.exports)
    // Every surface a subpath reaches is compared, including one another subpath reports, so a wildcard subpath's
    // conflicting conditions still fail.
    const surfaces = new Map<string, string>()
    for (const item of context.analysis.exports) declare(context.analysis, item, surfaces)
  })
}

/**
 * Read an export's declaration and draw it, unless an export with its ID is drawn or another entry reports it.
 * `surfaces` holds what each ID's exports declare: two that differ conflict.
 */
export function declare(api: Api, item: Export, surfaces: Map<string, string>): void {
  const {symbol, entry} = item
  const declaration = item.declaration ?? symbol?.declarations?.[0]
  if (symbol?.declarations === undefined || symbol.declarations.length === 0 || declaration === undefined) {
    throw new Error(`Cannot resolve public export ${code(`${entry.pkg.name}:${item.name}`)}; fix module diagnostics`)
  }
  const render = api.renderer(entry)
  const sources = new Set(api.analysis.project.sources.map(({source}) => native(source.fileName)))
  // An unresolved type met while rendering an export is looked for in its declaration.
  const described = render.within(declaration, () =>
    describeExport(item.checker, render, symbol, item.name, declaration, Boolean(item.typeOnly), sources),
  )
  const surface = surfaces.get(item.id)
  if (surface !== undefined && surface !== described.surface) {
    throw new Error(
      `Conflicting public exports for ${code(`${entry.pkg.name}:${entry.subpath}:${item.name}`)}; give entrypoints distinct subpath keys`,
    )
  }
  surfaces.set(item.id, described.surface)
  if (api.has(item.id) || !item.reported) return
  const entity: Entity = {
    id: item.id,
    kind: described.isType ? ENTITY.type : ENTITY.export,
    label: item.name,
    data: {signature: described.signature, package: entry.pkg.name, subpath: entry.subpath, contract: described.contract},
    evidence: evidence(api.analysis.project, declaration),
    confidence: 'authoritative',
  }
  api.draw({exported: {...item, symbol, declaration}, description: described, entity})
}

/** The members stage (`TYPESCRIPT_PUBLIC_API.MEMBERS`): the public members of each drawn class and interface. */
export function members(): ApiStage {
  return own(TYPESCRIPT_PUBLIC_API.MEMBERS, context => {
    for (const declaration of context.analysis.declarations()) {
      if (declaration.description.structured) drawMembers(context.analysis, declaration.entity.id)
    }
  })
}

/** Draw the public members of a drawn class or interface: its properties and methods, constructor, indexes and calls. */
export function drawMembers(api: Api, parent: string): void {
  const drawn = api.declaration(parent)
  if (!drawn) throw new Error(`No drawn export ${code(parent)}`)
  const {exported, description} = drawn
  const render = api.renderer(exported.entry)
  const nodes = new MemberNodes(api.analysis.project, exported.checker, render, (from, member, symbol) => api.member(from, member, symbol))
  render.within(exported.declaration, () =>
    nodes.add(parent, exported.symbol, exported.declaration, description.declared, Boolean(exported.typeOnly)),
  )
}

/**
 * The strip-internal stage (`TYPESCRIPT_PUBLIC_API.STRIP_INTERNAL`): under a tsconfig that sets `stripInternal`, each
 * export and drawn member the compiler leaves out of its declaration files is left out (`strippedInternal`,
 * `strippedExport`, `strippedMember`), an export with its members, and a kept export's facts are those its declaration
 * file gives (`withoutInternal`, `withoutInternalEnumMembers`): a class's nominal brands, a namespace of types' exports,
 * an enum's members.
 */
export function stripInternal(): ApiStage {
  return own(TYPESCRIPT_PUBLIC_API.STRIP_INTERNAL, context => {
    const api = context.analysis
    withoutStrippedExports(api)
    for (const declaration of api.declarations()) {
      withoutInternal(api, declaration)
      withoutInternalEnumMembers(api, declaration)
    }
    for (const member of api.members()) {
      if (strippedMember(api, member)) api.remove(member.entity.id)
    }
  })
}

/**
 * Leave out the exports the compiler strips, and draw each declaration one of them reported under the export that
 * reports it now: a public wildcard subpath's, say, in place of an `@internal` re-export's at the root. An export a
 * stage before this one left out stays out.
 */
function withoutStrippedExports(api: Api): void {
  const stripped = new Set(api.exports.filter(item => strippedInternal(api, item.checker, item.symbol) || strippedExport(api, item)))
  if (!stripped.size) return
  // An ID a kept variant shares (a format condition's) is drawn again from it.
  const removed = new Set([...stripped].map(item => item.id).filter(drawn => api.has(drawn)))
  for (const drawn of removed) api.remove(drawn)
  const kept = api.exports.filter(item => !stripped.has(item))
  api.exports = reporting(kept)
  const surfaces = new Map<string, string>()
  for (const item of newReporters(api, kept, removed)) {
    declare(api, item, surfaces)
    if (api.declaration(item.id)?.description.structured) drawMembers(api, item.id)
  }
}

/**
 * typescript-public-api's default composition, made of its stages' factories. No option changes its stages: the options
 * (the configurations and entry points to read) are the analysis's, and `options` keeps the shape a composition takes.
 */
export function defaults(_options: Options = {}): Pipeline<Api> {
  return new Pipeline([entries(), exportsStage(), declarations(), members(), stripInternal()])
}

/** A failure of an extension's stage, which names the stage and keeps what it threw as its cause. */
class StageFailure extends Error {
  constructor(name: string, cause: unknown) {
    super(`Stage ${JSON.stringify(name)} failed`, {cause})
    this.name = 'StageFailure'
  }
}

/**
 * Run each stage in order. A failure of the built-in's own stages is the extraction's failure as it is; another stage's,
 * even one named as the built-in's it replaces, names the stage.
 */
async function runStages(context: ApiContext, pipeline: Pipeline<Api>): Promise<void> {
  for (const stage of pipeline.stages) {
    try {
      await stage.run(context)
    } catch (error) {
      if (typeof error === 'object' && error !== null && ownFailures.has(error)) throw error
      throw new StageFailure(stage.name, error)
    }
  }
  context.finish()
}

/**
 * What the compiler reported explains most failures of the built-in's stages to find the API: such a failure is
 * reported as the analysis failure it is, with why the API couldn't be found ahead of its explanation. An extension's
 * stage fails as it threw.
 */
function failed(analysis: Analysis, error: unknown): unknown {
  const {project, scoped} = analysis
  if (!project.errors.length || !(error instanceof Error) || error instanceof StageFailure) return error
  const failure = analysisFailure(project, project.errors, scoped)
  return new ExtractorFailure(failure.summary, failure.first, `${error.message}\n${failure.message}`, {cause: error})
}

/**
 * The extraction of what the stages drew, judged against the programs' errors: one in a file that declares the API, a
 * type it names or an entry point, a configuration or global error, or an unresolved type in it, fails the extraction,
 * since its types may be wrong; any other error is recorded as a limitation, as it doesn't reach them.
 */
function judged(api: Api, context: ApiContext): Warned<Extraction> {
  const {project, scoped} = api.analysis
  const drawn = api.entities()
  const entities = sort([...drawn, ...context.graph.entities()])
  const relationships = sort([...api.relationships(), ...context.graph.relationships()])
  const relative = (file: string): string => slash(path.relative(project.root, native(file)))
  // An entry point whose every export a stage left out declares none of the API.
  const kept = new Set(api.exports.map(item => item.entry))
  const declaring = new Set([
    ...api.entries.filter(entry => kept.has(entry) || !api.listed.has(entry)).map(entry => relative(entry.file)),
    ...drawn.flatMap(entity => (entity.evidence ?? []).map(item => item.source)),
    ...[...api.named()].map(relative),
  ])
  // A configuration, options or global error can change every type, so it is the API's too.
  const inApi = (diagnostic: (typeof project.errors)[number]): boolean =>
    diagnostic.file === undefined || diagnostic.file.fileName.endsWith('.json') || declaring.has(relative(diagnostic.file.fileName))
  const fatal = project.errors.filter(inApi)
  const unresolved = api.unresolved()
  if (unresolved.length || fatal.length) {
    throw analysisFailure(project, [...fatal, ...project.errors.filter(error => !inApi(error))], scoped, unresolved, fatal)
  }
  const limitations = [
    'Format conditions (`import`, `require`) are combined; conflicting surfaces require explicit subpath entrypoints. Other conditions reaching different sources are their own entries.',
    'Declaration merging and structural types use checker-visible public shape.',
  ]
  if (api.entries.some(entry => entry.wildcard)) {
    limitations.push(
      'A wildcard subpath (`./*`) reaches every module it matches, except tests and tooling directories under its pattern, but each declaration is reported once: under a subpath of its own when one exports it, else under the wildcard subpath of the module declaring it, else under the first that re-exports it.',
    )
  }
  const warnings: Diagnostic[] = []
  // A type the compiler accepts unresolved, as an optional dependency's, is extracted by name, with what that misses.
  const ignored = api.ignored()
  if (ignored.length) {
    limitations.push(ignoredTypes(project.root, ignored))
    warnings.push(ignoredWarning(project.root, ignored))
  }
  if (project.errors.length) {
    // The run's log has TypeScript's messages; what may be shared names only where each error is and its code.
    process.stderr.write(`Warning: ${toleratedErrorsText(project.root, project.errors)}\n`)
    limitations.push(toleratedErrors(project.root, project.errors))
    warnings.push(toleratedWarning(project.root, project.errors))
  }
  // A stage's own limitations are added to the built-in's, never in place of them.
  const added = context.metadata.limitations
  const metadata: Record<string, Json> = {
    ecosystem: ECOSYSTEM,
    analysis: 'TypeScript checker public exports; implementation bodies and private members excluded',
    ...context.metadata,
    limitations: [...limitations, ...[added ?? []].flat()],
  }
  const result = extraction(SCHEMA, entities, relationships, metadata)
  return warnings.length ? {...result, warnings} : result
}

/** Run a composition over one analysis: the extraction, with the errors it tolerates as warnings beside it. */
export function run(analysis: Analysis, pipeline: Pipeline<Api>): Promise<Warned<Extraction>> {
  return inTurn(async () => {
    selectTypeScript(analysis.compiler)
    return runNow(analysis, pipeline)
  })
}

async function runNow(analysis: Analysis, pipeline: Pipeline<Api>): Promise<Warned<Extraction>> {
  const api = new Api(analysis)
  const context: ApiContext = new Context<Api>(api, RESERVED)
  try {
    await runStages(context, pipeline)
  } catch (error) {
    throw failed(analysis, error)
  }
  return judged(api, context)
}

/** An extraction without declarations: a revision without the API's sources, or a tsconfig read alone that holds none. */
export function emptyExtraction(): Extraction {
  return extraction(SCHEMA, [], [], {ecosystem: ECOSYSTEM})
}

/**
 * Analyze and run: the definition's inputs are read once (`options`), and `compose` gets them and returns the
 * composition, the default one unless given.
 * A grouped definition's tsconfig read alone (`context.only`) says which packages it read.
 */
export function extract(context: ExtractorContext, compose: (options: Options) => Pipeline<Api> = defaults): Promise<Warned<Extraction>> {
  return inTurn(async () => {
    const given = options(context.input.projection.definition)
    let analysis: Analysis
    try {
      analysis = await analyzeNow(context, given)
    } catch (error) {
      // A tsconfig of a group read alone that holds none of its API adds nothing to it.
      if (error instanceof AddsNothingAlone) return emptyExtraction()
      throw error
    }
    const result = await runNow(analysis, compose(given))
    if (context.only === undefined) return result
    // Read alone, it says which packages it read, so the native CLI can hold the group to one directory per name.
    const packages = analysis.project.packages.filter(foundPackage).map(({name, directory}) => ({name, directory}))
    return {...result, metadata: {...result.metadata, packages}}
  })
}
