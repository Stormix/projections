import {extraction, type BuiltExtraction, type Pipeline, type Request} from '@githubnext/projections-sdk/extractor'
import {runExtractor} from './main.ts'
import type {Model} from './model.ts'
import {drizzleOptions, SNAPSHOT_OPTIONS, type Options} from './options.ts'
import {build, defaults, SCHEMA} from './pipeline.ts'
import {read} from './read.ts'

export {Context, Graph, Pipeline} from '@githubnext/projections-sdk/extractor'
export {emitEntities, emitRelationships} from './emit.ts'
export {itemId} from './ids.ts'
export {model, type Model, type Table, type Column, type Constraint, type Row, type Dialect, type Item, type Origin} from './model.ts'
export {SNAPSHOT_OPTIONS, type Options} from './options.ts'
export {build, defaults, DRIZZLE, entitiesStage, relationshipsStage, RESERVED, SCHEMA, type DrizzleStage} from './pipeline.ts'
export {read, type ReadResult} from './read.ts'

const snapshotLimitations = [
  "The schema of the latest migration drizzle-kit generated, read from its snapshot: not the TypeScript schema (a change not yet generated isn't seen), and not a live database.",
  "PostgreSQL, MySQL and SQLite (with Turso) snapshots are read; SingleStore, MSSQL, CockroachDB and Gel aren't. drizzle-kit 0.x snapshots must be of the versions 0.31 writes (`drizzle-kit up` upgrades older ones).",
  "Sequences, roles, row-level security policies, privileges and views' columns aren't drawn, and neither are views drizzle-kit doesn't manage (`.existing()`).",
  "A constraint name drizzle-kit made itself (`<table>_<columns>_fk`, `_fkey`, `_unique`, `_key`) isn't shown, and a primary key's never is, so the same schema reads the same from drizzle-kit 0.x and 1.0.",
  "An index's operator classes, storage parameters and nulls ordering aren't drawn; checks and partial indexes are their SQL, without their table's own qualifier.",
]

/** Build stages from validated Drizzle options and the full inputs for extensions. */
export type Compose = (options: Options, inputs: Readonly<Record<string, unknown>>) => Pipeline<Model>

/** A missing history yields an absent projection. An empty journal yields a present, empty graph. */
export async function extract(request: Request, compose: Compose = defaults): Promise<BuiltExtraction> {
  const options = drizzleOptions(SNAPSHOT_OPTIONS, request.inputs, compose !== defaults)
  const pipeline = compose(options, request.inputs)
  const snapshot = await read(request, options)
  const metadata = {
    framework: 'drizzle',
    authority: 'drizzle-kit migration snapshots, read by Projections',
    limitations: [...snapshotLimitations],
  }
  if ('missingInputs' in snapshot) {
    return extraction({schema: SCHEMA, presence: 'absent', metadata: {...metadata, sources: []}, ...snapshot})
  }
  const {analysis, ...history} = snapshot
  const details = {...metadata, ...history}
  if (!analysis) return extraction({schema: SCHEMA, metadata: details})
  return build(analysis, pipeline, details)
}

/**
 * Run the migration command. Pass a pipeline factory to add stages for the project's conventions.
 *
 * @example
 * ```ts
 * import {run} from '@githubnext/projections-drizzle'
 * await run()
 * ```
 */
export async function run(compose: Compose = defaults): Promise<void> {
  await runExtractor(
    request => extract(request, compose),
    'Invalid migration inputs. Set inputs.out to a migrations folder or inputs.config to a Drizzle config file.',
  )
}
