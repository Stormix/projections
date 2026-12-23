import {Context, Pipeline, extraction, stageNames, type Data, type BuiltExtraction, type Stage} from '@githubnext/projections-sdk/extractor'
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

/** Insert stages that change a table's facts before this stage. */
export function entitiesStage(): DrizzleStage {
  return {name: DRIZZLE.ENTITIES, run: ({graph, analysis}) => emitEntities(graph, analysis)}
}

/** Link constraints to their columns and foreign keys to the referenced table and columns. */
export function relationshipsStage(): DrizzleStage {
  return {name: DRIZZLE.RELATIONSHIPS, run: ({graph, analysis}) => emitRelationships(graph, analysis)}
}

/** Create a fresh pipeline for a revision. Entity IDs must exist before relationships can use them. */
export function defaults(): Pipeline<Model> {
  return new Pipeline([entitiesStage(), relationshipsStage()])
}

/** Stages can override the supplied metadata through their context. */
export async function build(analysis: Model, pipeline: Pipeline<Model> = defaults(), metadata: Data = {}): Promise<BuiltExtraction> {
  const context = new Context(analysis, RESERVED)
  await pipeline.run(context)
  return extraction({
    schema: SCHEMA,
    entities: context.graph.entities(),
    relationships: context.graph.relationships(),
    metadata: {framework: 'drizzle', dialect: analysis.dialect, ...metadata, ...context.metadata},
  })
}
