import {extraction, type Extraction, type Pipeline, type Request} from '@githubnext/projections-sdk/extractor'
import {parseOptions} from '@githubnext/projections-sdk/extractor/options'
import {runExtractor} from './main.ts'
import type {Model} from './model.ts'
import {build, defaults, SCHEMA} from './pipeline.ts'
import {read, SNAPSHOT_OPTIONS, type Options} from './read.ts'

export {Context, Graph, Pipeline} from '@githubnext/projections-sdk/extractor'
export {emitEntities, emitRelationships} from './emit.ts'
export {itemId} from './ids.ts'
export {model, type Model, type Table, type Column, type Constraint, type Row, type Dialect, type Item, type Origin} from './model.ts'
export {build, defaults, DRIZZLE, entitiesStage, relationshipsStage, RESERVED, SCHEMA, type DrizzleStage} from './pipeline.ts'
export {read, SNAPSHOT_OPTIONS, type Options, type ReadResult} from './read.ts'

const snapshotLimitations = [
  "The schema of the latest migration drizzle-kit generated, read from its snapshot: not the TypeScript schema (a change not yet generated isn't seen), and not a live database.",
  "PostgreSQL, MySQL and SQLite (with Turso) snapshots are read; SingleStore, MSSQL, CockroachDB and Gel aren't. drizzle-kit 0.x snapshots must be of the versions 0.31 writes (`drizzle-kit up` upgrades older ones).",
  "Sequences, roles, row-level security policies, privileges and views' columns aren't drawn, and neither are views drizzle-kit doesn't manage (`.existing()`).",
  "A constraint name drizzle-kit made itself (`<table>_<columns>_fk`, `_fkey`, `_unique`, `_key`) isn't shown, and a primary key's never is, so the same schema reads the same from drizzle-kit 0.x and 1.0.",
  "An index's operator classes, storage parameters and nulls ordering aren't drawn; checks and partial indexes are their SQL, without their table's own qualifier.",
]

/** Select the stages for a revision after its inputs have been checked. */
export type Compose = (options: Options) => Pipeline<Model>

/** A missing history yields an absent projection. An empty journal yields a present, empty graph. */
export async function extract(request: Request, compose: Compose = defaults): Promise<Extraction> {
  const options = parseOptions(SNAPSHOT_OPTIONS, request.inputs)
  const pipeline = compose(options)
  const snapshot = await read(request, options)
  const metadata = {
    framework: 'drizzle',
    authority: 'drizzle-kit migration snapshots, read by Projections',
    limitations: [...snapshotLimitations],
    sources: 'sources' in snapshot ? snapshot.sources : [],
  }
  if ('missingInputs' in snapshot) return extraction({schema: SCHEMA, presence: 'absent', metadata, ...snapshot})
  if (!snapshot.analysis) return extraction({schema: SCHEMA, metadata})
  const {analysis, ...history} = snapshot
  return build(analysis, pipeline, {...metadata, ...history})
}

/**
 * Run the migration command. Pass a pipeline factory to add stages for the project's conventions.
 *
 * @example
 * ```ts
 * import {main} from '@githubnext/projections-drizzle'
 * await main()
 * ```
 */
export async function main(compose: Compose = defaults): Promise<void> {
  await runExtractor(
    request => extract(request, compose),
    'Invalid migration inputs. Set inputs.out to a migrations folder or inputs.config to a Drizzle config file.',
  )
}
