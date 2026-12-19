import {
  Context,
  Pipeline,
  extraction,
  fail,
  readRequest,
  result,
  stageNames,
  type Data,
  type Extraction,
  type Request,
  type Stage,
} from '@githubnext/projections-sdk/extractor'
import {parseOptions} from '@githubnext/projections-sdk/extractor/options'
import {Type, type Static} from 'typebox'
import {readFolders} from './folders.ts'
import {readJournal} from './journal.ts'
import {locate, safePath} from './locate.ts'
import {emitEntities, emitRelationships, model, type Model} from './model.ts'
import {readSchema} from './schema.ts'

export type {Model, Table, Column, Constraint} from './model.ts'
export const OptionsSchema = Type.Object({
  mode: Type.Optional(Type.Union([Type.Literal('snapshots'), Type.Literal('schema')])),
  schema: Type.Optional(Type.String({minLength: 1})),
  out: Type.Optional(Type.String({minLength: 1})),
  config: Type.Optional(Type.String({minLength: 1})),
})
export type Options = Static<typeof OptionsSchema>

export const DRIZZLE = stageNames('drizzle-ts', {ENTITIES: 'entities', RELATIONSHIPS: 'relationships'})
export const RESERVED = ['table', 'column', 'constraint', 'enum', 'view']
export type DrizzleStage = Stage<Model>
export type Compose = (options: Options, inputs: Request['inputs']) => Pipeline<Model>

export function entities(): DrizzleStage {
  return {name: DRIZZLE.ENTITIES, run: ({graph, analysis}) => emitEntities(graph, analysis)}
}

export function relationships(): DrizzleStage {
  return {name: DRIZZLE.RELATIONSHIPS, run: ({graph, analysis}) => emitRelationships(graph, analysis)}
}

export function defaults(_options: Options = {}): Pipeline<Model> {
  return new Pipeline([entities(), relationships()])
}

const schema = 'database/v0'

async function build(analysis: Model, pipeline: Pipeline<Model>, metadata: Data): Promise<Extraction> {
  const context = new Context(analysis, RESERVED)
  await pipeline.run(context)
  return extraction({
    schema,
    entities: context.graph.entities(),
    relationships: context.graph.relationships(),
    metadata: {framework: 'drizzle', dialect: analysis.dialect, ...metadata, ...context.metadata},
  })
}

export async function extract(request: Request, compose: Compose = defaults): Promise<Extraction> {
  const options = parseOptions(OptionsSchema, request.inputs)
  const pipeline = compose(options, request.inputs)
  if (options.mode === 'schema') {
    if (!request.trusted) throw new Error('Loading a Drizzle schema module requires --trust')
    if (!options.schema) throw new Error('Set inputs.schema to the PostgreSQL module to import')
    if (options.out || options.config) throw new Error('Use inputs.out and inputs.config only in snapshot mode')
    const path = await safePath(request.root, options.schema)
    if (!request.subjectExists(path)) return extraction({schema})
    const rows = await readSchema(request.root, path)
    return build(model('postgresql', rows), pipeline, {format: 'PostgreSQL schema module', sources: [path]})
  }
  if (options.schema) throw new Error('Set inputs.mode to "schema" to load inputs.schema')
  const folder = await locate(request, options)
  if ('missingInputs' in folder) return extraction({schema, presence: 'absent', ...folder})
  const database = folder.journal
    ? await readJournal(request.root, folder, folder.journal)
    : await readFolders(request.root, folder.snapshots)
  if (!database) return extraction({schema, metadata: {framework: 'drizzle', sources: folder.journal ? [folder.journal] : []}})
  return build(model(database.dialect, database.rows), pipeline, {
    sources: database.sources,
    migrations: folder.out,
    latest: database.latest,
    format: folder.journal ? 'drizzle-kit 0.x journal' : 'drizzle-kit 1.0 migration folders',
  })
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return error.cause === undefined ? error.message : `${error.message}: ${describe(error.cause)}`
}

export async function main(compose: Compose = defaults): Promise<void> {
  try {
    result(await extract(readRequest(), compose))
  } catch (error) {
    fail(describe(error))
  }
}
