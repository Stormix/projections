import {Context, Pipeline, extraction, stageNames, type Data, type Extraction, type Stage} from '@githubnext/projections-sdk/extractor'
import {emitEntities, emitRelationships} from './emit.ts'
import type {Model} from './model.ts'

/** Document format shared with the built-in Drizzle extractor. */
export const SCHEMA = 'database/v0'

/** Use these names to insert, replace or remove a stage in either reader. */
export const DRIZZLE = stageNames('drizzle', {ENTITIES: 'entities', RELATIONSHIPS: 'relationships'})

/** Entity namespaces that extensions must leave to the default stages. */
export const RESERVED = ['table', 'column', 'constraint', 'enum', 'view'] as const

/** A stage can enrich the model before emission or add its own items afterwards. */
export type DrizzleStage = Stage<Model>

/** Emit the tables, columns, constraints, enums and views in the model. */
export function entitiesStage(): DrizzleStage {
  return {name: DRIZZLE.ENTITIES, run: ({graph, analysis}) => emitEntities(graph, analysis)}
}

/** Connect the emitted items, including both ends of each foreign key. */
export function relationshipsStage(): DrizzleStage {
  return {name: DRIZZLE.RELATIONSHIPS, run: ({graph, analysis}) => emitRelationships(graph, analysis)}
}

/** Both readers build the same graph from a normalized schema. */
export function defaults(): Pipeline<Model> {
  return new Pipeline([entitiesStage(), relationshipsStage()])
}

/** Run a pipeline on a schema, keeping source information alongside the graph. */
export async function build(analysis: Model, pipeline: Pipeline<Model> = defaults(), metadata: Data = {}): Promise<Extraction> {
  const context = new Context(analysis, RESERVED)
  await pipeline.run(context)
  return extraction({
    schema: SCHEMA,
    entities: context.graph.entities(),
    relationships: context.graph.relationships(),
    metadata: {framework: 'drizzle', dialect: analysis.dialect, ...metadata, ...context.metadata},
  })
}
