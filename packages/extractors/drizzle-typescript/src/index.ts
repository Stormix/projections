import {extraction, readRequest, result, type Extraction, type Pipeline, type Request} from '@githubnext/projections-sdk/extractor'
import {parseOptions} from '@githubnext/projections-sdk/extractor/options'
import {Type, type Static} from 'typebox'
import {readFolders} from './folders.ts'
import {readJournal} from './journal.ts'
import {locate} from './locate.ts'
import {model, type Model} from './model.ts'
import {build, defaults, SCHEMA} from './pipeline.ts'

export {Context, Graph, Pipeline} from '@githubnext/projections-sdk/extractor'
export {emitEntities, emitRelationships, itemId} from './emit.ts'
export {model, type Model, type Table, type Column, type Constraint, type Row, type Dialect, type Item, type Origin} from './model.ts'
export {build, defaults, DRIZZLE, entitiesStage, relationshipsStage, RESERVED, SCHEMA, type DrizzleStage} from './pipeline.ts'

/** Choose a migrations directory directly or read its literal path from a Drizzle config. */
export const SNAPSHOT_OPTIONS = Type.Object(
  {
    out: Type.Optional(Type.String({minLength: 1})),
    config: Type.Optional(Type.String({minLength: 1})),
  },
  {additionalProperties: false},
)

/** Validated inputs to the snapshot reader. */
export type Options = Static<typeof SNAPSHOT_OPTIONS>

/** Select the stages for a revision after its inputs have been checked. */
export type Compose = (options: Options) => Pipeline<Model>

/** Read committed migrations without importing project code. A missing history and an empty journal are distinct. */
export async function read(request: Request, options: Options) {
  const folder = await locate(request, options)
  if ('missingInputs' in folder) return folder
  const database = folder.journal
    ? await readJournal(request.root, folder, folder.journal)
    : await readFolders(request.root, folder.snapshots)
  if (!database) return {sources: folder.journal ? [folder.journal] : []}
  return {
    analysis: model(database.dialect, database.rows),
    sources: database.sources,
    migrations: folder.out,
    latest: database.latest,
    format: folder.journal ? 'drizzle-kit 0.x journal' : 'drizzle-kit 1.0 migration folders',
  }
}

/** Build the snapshot graph for the requested revision using the selected stages. */
export async function extract(request: Request, compose: Compose = defaults): Promise<Extraction> {
  const options = parseOptions(SNAPSHOT_OPTIONS, request.inputs)
  const pipeline = compose(options)
  const snapshot = await read(request, options)
  if ('missingInputs' in snapshot) return extraction({schema: SCHEMA, presence: 'absent', ...snapshot})
  if (!snapshot.analysis) return extraction({schema: SCHEMA, metadata: {framework: 'drizzle', sources: snapshot.sources}})
  const {analysis, ...metadata} = snapshot
  return build(analysis, pipeline, metadata)
}

/** Run the snapshot reader over the SDK's stdin and stdout protocol. */
export async function main(compose: Compose = defaults): Promise<void> {
  result(await extract(readRequest(), compose))
}
