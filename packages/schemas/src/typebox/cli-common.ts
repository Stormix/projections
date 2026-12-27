// What every CLI document shares: its kind and version, and the failure reports and diagnostics several carry.
import Type, {type TProperties, type TSchema} from 'typebox'
import {Closed, define} from './support.js'

/** A non-negative safe integer. */
export const Count = Type.Integer({minimum: 0, maximum: Number.MAX_SAFE_INTEGER})
/** `schema`, or `null`. */
export const Nullable = <T extends TSchema>(schema: T, options: {description?: string} = {}) => Type.Union([schema, Type.Null()], options)
/** A `sha256:` digest. */
export const Sha256Digest = Type.String({pattern: '^sha256:[0-9a-f]{64}$'})
/** A value the CLI passes through from another component without shaping it here. */
export const Passed = (description: string) => Type.Unknown({description})

/** A CLI document's kind and version: `format` names it, `version` is its major version. */
export function Document<F extends string, P extends TProperties>(format: F, properties: P, options: {description: string}) {
  return Closed({format: Type.Literal(format), version: Type.Literal(0), ...properties}, options)
}

// Errors ---------------------------------------------------------------------------------------------------------

/** One problem the engine or runner found: where (`path`, a JSON pointer or file), and what. */
export const CliDiagnosticSchema = define(
  'cli/error',
  'diagnostic',
  Closed(
    {
      severity: Type.Enum(['error', 'warning']),
      code: Type.String(),
      path: Type.String({
        description:
          'A JSON pointer into the extraction; for `INVALID_DEFINITION`, the definition file, relative to the repository; or empty.',
      }),
      message: Type.String(),
      entityId: Type.Optional(Type.String({description: 'The entity the problem is about, when there is one.'})),
      location: Type.Optional(
        Closed(
          {path: Type.String(), line: Count, column: Count},
          {description: 'For `INVALID_DEFINITION`, the line and column of the problem in the definition file.'},
        ),
      ),
      pointer: Type.Optional(
        Type.String({description: 'For `INVALID_DEFINITION`, a JSON pointer to the invalid value, when the error names one.'}),
      ),
    },
    {description: 'One problem the engine or runner found.'},
  ),
)

/** The JSON Schema of a failure report, `cli/error#/$defs/report`: a `projections.error` document's `error`, and a failed `check` step's. */
export const CliErrorReportSchema = define(
  'cli/error',
  'report',
  Closed(
    {
      code: Type.Enum([
        'TRUST_REQUIRED',
        'INSTALL_NEEDS_NETWORK',
        'EXTRACTOR_FAILED',
        'INVALID_EXTRACTION',
        'INVALID_INPUT',
        'INVALID_DEFINITION',
        'ERROR',
      ]),
      message: Type.String(),
      hint: Type.Optional(Type.String({description: 'What to do next.'})),
      diagnostics: Type.Array(CliDiagnosticSchema),
      stderr: Type.Optional(Type.String({description: "A failed extractor's standard error, for `EXTRACTOR_FAILED`."})),
    },
    {description: 'What failed (a stable code), where, the evidence and what to do next.'},
  ),
)

/** The JSON Schema of `projections.error`, what a command run with `--json` or `--output` prints when it fails. */
export const CliErrorSchema = define(
  'cli/error',
  undefined,
  Document(
    'projections.error',
    {error: CliErrorReportSchema},
    {description: 'What a command run with `--json` or `--output` prints to stdout when it fails, besides its message on stderr.'},
  ),
)

// Definitions ----------------------------------------------------------------------------------------------------

/** An invalid definition file's diagnostic: its code, the file and the line and column of the problem. */
export const DefinitionDiagnosticSchema = define(
  'cli/list',
  'definitionDiagnostic',
  Closed({
    code: Type.String(),
    severity: Type.Enum(['error', 'warning']),
    message: Type.String(),
    path: Type.String({description: 'The definition file, relative to the repository.'}),
    location: Closed({path: Type.String(), line: Count, column: Count}),
    pointer: Type.Optional(Type.String({description: 'A JSON pointer to the invalid value, when the error names one.'})),
  }),
)

/** A definition file that doesn't load: its ID when it has a readable one, its path and why. */
export const InvalidDefinitionSchema = define(
  'cli/list',
  'invalidDefinition',
  Closed({
    id: Nullable(Type.String(), {description: "The file's `id`, when it has a readable one."}),
    path: Type.String(),
    diagnostics: Type.Array(DefinitionDiagnosticSchema),
  }),
)
