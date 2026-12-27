import Type from 'typebox'
import {
  comparisonModes,
  domainSchemas,
  maxDisplayNameLength,
  maxKindNounLength,
  maxRendererAccepts,
  maxRendererNouns,
  maxRendererHandles,
  maxRendererNests,
  maxCommandArguments,
  maxRendererSourcePathLength,
  vocabularyNames,
} from '../constants.js'
import {annotated, Closed, Dictionary, NonBlank} from './support.js'

const NounText = Type.String({minLength: 1, maxLength: maxKindNounLength, pattern: '\\S'})

/** The manifest's fields, which a renderer's source holds too. */
const manifestProperties = {
  format: Type.Literal('projections.renderer'),
  version: Type.Literal(0),
  name: Type.String({pattern: '^[a-z0-9][a-z0-9-]{0,63}$', description: 'The bundle directory name, such as `basic`.'}),
  title: NonBlank({maxLength: maxDisplayNameLength, description: "The renderer's name in hosts' messages and menus."}),
  handles: Type.Array(Type.String({pattern: '^[a-z0-9][a-z0-9/.-]{0,63}$'}), {
    maxItems: maxRendererHandles,
    description: 'The definition renderer names the bundle presents, such as `["graph", "dag"]`.',
  }),
  nests: Type.Optional(
    Type.Array(Type.String({pattern: '^[a-z0-9][a-z0-9-]{0,63}$'}), {
      minItems: 1,
      maxItems: maxRendererNests,
      uniqueItems: true,
      description:
        'The built-in renderers the bundle runs in frames of its own (`document-request`), by name or a name one handles. A host supplies a custom renderer only these; a page that carries a custom renderer carries only these besides the one for its schema.',
    }),
  ),
  comparisonModes: Type.Optional(
    Type.Array(Type.Enum([...comparisonModes]), {
      minItems: 1,
      uniqueItems: true,
      description: 'The comparison modes the bundle supports; absent means side by side, animated and swipe.',
    }),
  ),
  accepts: Type.Optional(
    Type.Array(Closed({schema: Type.Enum([...domainSchemas]), vocabulary: Type.Optional(Type.Enum([...vocabularyNames]))}), {
      minItems: 1,
      maxItems: maxRendererAccepts,
      uniqueItems: true,
      description: 'The extractions the bundle presents, by domain schema and optional vocabulary; absent means any.',
    }),
  ),
  nouns: Type.Optional(
    Dictionary(
      Type.Union([
        Type.Literal(false),
        Closed({
          singular: NounText,
          plural: NounText,
          summary: Type.Optional(Type.Literal(false, {description: 'The summary bar leaves the kind out, though the renderer names it.'})),
          parent: Type.Optional(
            Type.Union([Type.Literal(false), Type.String({pattern: '^(?:(?:entities|relationships):)?[\\s\\S]{1,256}$'})], {
              description:
                "The kind whose count the kind's count follows in the summary bar, as a count of a subset of it, by kind or by collection and kind (`relationships:precedes`); `false` keeps the count in its own place where the summary would place it after another kind's.",
            }),
          ),
        }),
      ]),
      {
        description:
          "The renderer's words for the kinds it draws, keyed by kind or by collection and kind (`entities:index`): a singular and plural noun, or `false` for a kind it never draws.",
        maxProperties: maxRendererNouns,
        propertyNames: {pattern: '^(?:(?:entities|relationships):)?[\\s\\S]{1,256}$'},
      },
    ),
  ),
}

/**
 * The JSON Schema of `renderer.json`, the manifest a renderer bundle ships beside its `index.html`, as the renderer
 * SDK's `parseRendererManifest` reads it.
 */
export const RendererManifestSchema = Closed(manifestProperties, {
  description:
    '`renderer.json`, the manifest a renderer bundle ships beside its `index.html`: its name, the definition renderers it presents, and optionally the comparison modes and extractions it supports and its words for the kinds it draws.',
})

/** A path in the renderer's package, relative to it, with `/` separators, that never leaves it. */
const SourcePath = Type.String({
  minLength: 1,
  maxLength: maxRendererSourcePathLength,
  pattern: '^(?!/)(?![A-Za-z]:)(?!.*(?:^|/)\\.\\.(?:/|$))[^\\\\]+$',
})

/**
 * The JSON Schema of a renderer package's own `renderer.json`, its source: the manifest's fields, plus where its output
 * is. Give exactly one of `output`, output that's already there, and `build`, a command the team's toolchain runs and
 * the directory it writes. Running `build.command` runs the team's code, so it needs trust.
 */
export const RendererSourceSchema = Closed(
  {
    ...manifestProperties,
    output: Type.Optional(
      annotated(SourcePath, {
        description:
          "Output that is already there: a built directory (committed, or written by the CI job's build), or a single HTML file, a raw HTML renderer.",
      }),
    ),
    build: Type.Optional(
      Closed(
        {
          command: Type.Array(Type.String({pattern: '^[^\\u0000]*$'}), {
            minItems: 1,
            maxItems: maxCommandArguments,
            prefixItems: [{type: 'string', minLength: 1, pattern: '^[^\\u0000]+$'}],
            description:
              'The argv the CLI runs in the package\'s directory, never through a shell, such as `["npm", "run", "build:renderer"]`.',
          }),
          output: annotated(SourcePath, {description: 'The directory the command writes.'}),
        },
        {description: "A command the team's own toolchain runs to build the renderer, and the directory it writes."},
      ),
    ),
  },
  {
    description:
      "A renderer package's own `renderer.json`: the manifest's fields, and where its output is, already there (`output`) or built by a command the team's toolchain runs (`build`).",
    oneOf: [{required: ['output']}, {required: ['build']}],
  },
)
