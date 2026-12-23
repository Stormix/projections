// The document `projections adopt` prints: what it writes, the bookmarks it chose and the candidates it left out.
import Type from 'typebox'
import {Count, Document, Nullable, Sha256Digest} from './cli-common.js'
import {SweepChangeSchema} from './cli-explore.js'
import {Identifier} from './definition.js'
import {annotated, Closed, define} from './support.js'

/** Something about how adopt chose bookmarks, what it reused from the latest sweep, or why a projection has none. */
export const AdoptNoteSchema = define(
  'cli/adopt',
  'note',
  Type.String({
    description:
      'How adopt chose bookmarks: the range it swept, the latest `explore --sweep` results it reused (and which projections it swept again, and why), or why a projection has no bookmarks.',
  }),
)

/** What a change's picture draws, as its renderer reported it when adopt drew it (the renderer message `drawn`). */
export const AdoptDrawnSchema = define(
  'cli/adopt',
  'drawn',
  Closed(
    {
      items: annotated(Count, {
        description:
          'What the picture lays out to be read on its own (each card, row, group or band once, a fold counting as one), after its folds and the Changes scope.',
      }),
      changes: annotated(Count, {description: 'Of `items`, those drawn as a change.'}),
    },
    {
      description:
        'What the picture draws, as its renderer reported it when adopt drew the change to measure it. Absent when it was judged by its changed items instead: it changed few enough, its renderer does not say, or nothing could draw it.',
    },
  ),
)

/** A change adopt passed over for a bookmark because its picture is too large to read, and which bound it exceeds. */
export const AdoptSkipSchema = define(
  'cli/adopt',
  'skipped',
  Closed({
    projection: Identifier,
    change: SweepChangeSchema,
    changes: Count,
    drawn: Type.Optional(AdoptDrawnSchema),
    reason: Type.Enum(['changes', 'steps', 'items'], {
      description:
        'Which bound it exceeds: more changes than a readable picture draws (those its picture draws, `drawn`, else the items its comparison changed), more steps than `rendererLimits.steps`, or more items than `rendererLimits.filterIds`.',
    }),
    message: Type.String(),
  }),
)

/** A candidate adopt was named but left out, and why. */
export const AdoptNotAdoptedSchema = define(
  'cli/adopt',
  'notAdopted',
  Closed(
    {
      projection: Identifier,
      reason: Type.Enum(['needs', 'blocked'], {
        description:
          "Why: `needs`, explore reports a need that blocks it (such as a setting it can't choose), so it was neither swept nor written; `blocked`, every extraction of it failed, in adopt's sweep or the latest `explore --sweep`.",
      }),
      message: Type.String({description: 'What it needs, or the first error, and what to do about it.'}),
    },
    {description: 'A named candidate adopt left out. Any makes adopt exit with status 1; the others are still adopted.'},
  ),
)

/** The JSON Schema of `projections.adopt`, what `projections adopt --json` prints. */
export const CliAdoptSchema = define(
  'cli/adopt',
  undefined,
  Document(
    'projections.adopt',
    {
      files: Type.Array(
        Closed({
          path: Type.String(),
          before: Nullable(Type.String(), {description: 'Its current content; `null` when it is absent.'}),
          after: Type.String(),
          created: Type.Boolean(),
          changed: Type.Boolean(),
        }),
        {description: 'The definitions and the bookmarks file it writes, or would write.'},
      ),
      digest: annotated(Sha256Digest, {description: "The files' contents before, which a write must still find."}),
      written: Type.Boolean({description: '`false` for `--dry-run`, and when nothing was adopted.'}),
      adopted: Type.Array(Identifier, {description: 'The candidates adopted: those named, less `notAdopted`.'}),
      bookmarked: Type.Array(
        Closed({id: Identifier, projection: Identifier, change: SweepChangeSchema, drawn: Type.Optional(AdoptDrawnSchema)}),
      ),
      skipped: Type.Array(AdoptSkipSchema, {description: 'Changes too large to read, which adopt did not bookmark.'}),
      notAdopted: Type.Optional(
        Type.Array(AdoptNotAdoptedSchema, {
          description:
            'The candidates named that adopt left out, in the order they were named: empty when it adopted them all. Absent from documents older CLIs printed.',
        }),
      ),
      notes: Type.Array(AdoptNoteSchema),
    },
    {description: 'The definitions and bookmarks adopting projections writes (`projections adopt --json`).'},
  ),
)
