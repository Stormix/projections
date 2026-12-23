import type {Request} from '@githubnext/projections-sdk/extractor'
import {parseOptions} from '@githubnext/projections-sdk/extractor/options'
import {Type, type Static, type TSchema} from 'typebox'
import {Value} from 'typebox/value'

export function drizzleOptions<S extends TSchema>(schema: S, inputs: Request['inputs'], extended: boolean): Static<S> {
  const options = extended ? Value.Clean(schema, {...inputs}) : inputs
  return parseOptions(schema, options)
}

/** An explicit `out` overrides the path declared in `config`. */
export const SNAPSHOT_OPTIONS = Type.Object(
  {
    out: Type.Optional(Type.String({minLength: 1})),
    config: Type.Optional(Type.String({minLength: 1})),
  },
  {additionalProperties: false},
)

/** Project-relative paths. If both are omitted, the reader looks for a single migration history. */
export type Options = Static<typeof SNAPSHOT_OPTIONS>

/** The module must export its PostgreSQL tables by name. */
export const SCHEMA_OPTIONS = Type.Object(
  {
    schema: Type.String({minLength: 1}),
    casing: Type.Optional(Type.Union([Type.Literal('snake_case'), Type.Literal('camelCase')])),
  },
  {additionalProperties: false},
)

/** Project-relative schema module and optional Drizzle Kit 0.x naming convention for inferred column names. */
export type SchemaOptions = Static<typeof SCHEMA_OPTIONS>
