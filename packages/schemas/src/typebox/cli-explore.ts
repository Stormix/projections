// The documents `projections explore` prints: candidates and sweeps. What `projections adopt` prints is in cli-adopt.ts.
import Type from 'typebox'
import {Count, Document, Nullable} from './cli-common.js'
import {DefinitionSchema, Identifier} from './definition.js'
import {PrepareStepSchema} from './environment.js'
import {annotated, Closed, define, Dictionary, MaxTimeoutMs} from './support.js'

// Explore --------------------------------------------------------------------------------------------------------

/** Something a candidate needs before it can run, such as an install. */
export const CandidateNeedSchema = define(
  'cli/explore',
  'need',
  Closed({
    kind: Type.Enum(['configuration', 'install', 'build', 'environment', 'network'], {
      description:
        'What it needs: `configuration` (inputs or execution to set), `install` (a program on this machine), `build` or `environment` (a prepare step in the environment file), `network` (network access while it extracts, without which it fails).',
    }),
    message: Type.String(),
    blocking: Type.Optional(
      Type.Boolean({
        description:
          "Whether the definition can't extract as proposed until it is met; `projections adopt` leaves such a candidate out, and adopts the others.",
      }),
    ),
    fails: Type.Optional(
      Type.Boolean({
        description:
          'Whether every extraction of the working tree as proposed fails until it is met, though the definition can still be adopted to configure. Older revisions may still extract, so a sweep and `projections adopt` still try it.',
      }),
    ),
    prepare: Type.Optional(PrepareStepSchema),
    steps: Type.Optional(
      Type.Array(PrepareStepSchema, {
        description:
          "The prepare steps that meet it, in order, to add to the environment file's `prepare`; `prepare` holds the step when one is enough.",
      }),
    ),
  }),
)

/** The JSON Schema of one explore candidate, `cli/explore#/$defs/candidate`: a built-in projection that applies, as a trial definition. */
export const CandidateSchema = define(
  'cli/explore',
  'candidate',
  Closed(
    {
      id: Identifier,
      title: Type.String(),
      description: Type.String(),
      extractor: Identifier,
      schema: Type.String({description: 'The domain schema its extractions use, such as `graph/v0`.'}),
      renderer: Type.String(),
      requiresTrust: Type.Boolean({
        description:
          "Whether it runs repository code, its extractor's or the environment's prepare steps (`prepares`), so only with `--trust`.",
      }),
      prepares: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "The environment's prepare steps it runs, in a workspace, before reading another revision: they run repository code, so it needs `--trust`, and without it extracts without what they prepare.",
        }),
      ),
      timeoutMs: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: MaxTimeoutMs,
          description:
            "How long its extractor may run, in milliseconds: an adopted candidate's definition's `execution.timeoutMs`, else the proposal's, else the extractor's default.",
        }),
      ),
      basis: Closed(
        {
          pattern: Type.Optional(Type.String({description: 'The detection pattern that matched; absent for a candidate named by ID.'})),
          named: Type.Optional(Type.Literal(true, {description: '`adopt` named the built-in extractor; explore did not propose it.'})),
          count: Count,
          examples: Type.Array(Type.String()),
          file: Type.Optional(Type.String({description: 'The one file or manifest a per-file candidate reads.'})),
          skipped: Type.Optional(annotated(Count, {description: 'Files `.gitattributes` marks vendored or generated.'})),
          crates: Type.Optional(annotated(Count, {description: "The Rust workspace's crates."})),
          project: Type.Optional(
            Type.String({
              description: "The project directory a per-project candidate reads (`''` for the root), whose changes rank it in a sweep.",
            }),
          ),
          packages: Type.Optional(
            Type.Array(
              Closed({
                name: Type.String(),
                project: Type.String({description: "The package's directory."}),
              }),
              {description: 'The packages one candidate shows in one picture.'},
            ),
          ),
          reason: Type.Optional(
            Type.String({
              description:
                'Why the extractor applies, when explore checked more than a file matching: `python-public-api`’s `a library: pyproject.toml declares a [project] and publishes the package …`.',
            }),
          ),
        },
        {description: 'Why it was proposed: the detection pattern that matched, how many files and the first few.'},
      ),
      adopted: Nullable(Type.String(), {description: 'The authored definition that already uses it, if any.'}),
      definition: DefinitionSchema,
      needs: Type.Optional(Type.Array(CandidateNeedSchema)),
    },
    {description: 'A built-in projection that applies to the repository, as a trial definition.'},
  ),
)

/**
 * A project explore found but didn't propose, `cli/explore#/$defs/notProposed`, so none is dropped silently: a Rust
 * workspace's library crates past the 50 it proposes, for one.
 */
export const NotProposedSchema = define(
  'cli/explore',
  'notProposed',
  Closed(
    {
      projection: Type.String({description: 'The ID its candidate would have had.'}),
      extractor: Type.String(),
      project: Type.String({description: 'Its directory, relative to the project.'}),
      reason: Type.String({description: 'Why it was left out, and how to add it.'}),
    },
    {description: 'A project explore found but didn’t propose.'},
  ),
)

/** The JSON Schema of `projections.explore`, what `projections explore --list --json` prints. */
export const CliExploreSchema = define(
  'cli/explore',
  undefined,
  Document(
    'projections.explore',
    {candidates: Type.Array(CandidateSchema), notProposed: Type.Optional(Type.Array(NotProposedSchema))},
    {description: 'The built-in projections that apply to the repository (`projections explore --list --json`).'},
  ),
)

// Sweep ----------------------------------------------------------------------------------------------------------

/** The JSON Schema of a swept change, `cli/sweep#/$defs/change`: a revision compared with the one before it. */
export const SweepChangeSchema = define(
  'cli/sweep',
  'change',
  Closed({
    before: Type.String(),
    after: Type.String(),
    title: Type.String(),
    number: Nullable(Count, {description: 'The pull request number its message names, if any.'}),
    kind: Type.Enum(['merge', 'commit'], {description: 'A merge commit, or a first-parent commit.'}),
    date: Type.String({description: "The commit's date, ISO 8601."}),
    author: Type.Optional(Type.String({description: "Who made it: a commit's author, or the author of the pull request a merge merged."})),
    bot: Type.Boolean({
      description: 'Whether a bot made it (Renovate, Dependabot, a release bot), so it counts a quarter as much when ranking.',
    }),
  }),
)

/**
 * Whether a projection could be swept: `ready`, skipped because it needs `--trust`, failed to prepare, `timedOut`: its
 * extraction timed out on 3 consecutive revisions, so the sweep skipped the rest, or `blocked`: every extraction the
 * sweep made of it failed, those of changes outside its relevance hints included, so it can't run here as defined; its
 * `error` is the first, and it has no `signal`. A candidate with a need explore reports as unmet (an install, or one it
 * marks `blocking`) is `blocked` without being swept, with those `needs`, unless named with `-p`.
 */
export const SweepProjectionStatusSchema = define(
  'cli/sweep',
  'projectionStatus',
  Type.Enum(['ready', 'trust', 'failed', 'timedOut', 'blocked']),
)

/**
 * The JSON Schema of one swept projection, `cli/sweep#/$defs/projection`: its status and, once ready, its tally over
 * the cells. Rows are ranked best signal first. A streamed sweep prints one of these per projection.
 */
export const SweepProjectionSchema = define(
  'cli/sweep',
  'projection',
  Closed(
    {
      projection: Type.String({description: 'The projection, as given: a failed row keeps an ID that names no definition.'}),
      status: SweepProjectionStatusSchema,
      requiresTrust: Type.Optional(Type.Boolean()),
      error: Type.Optional(
        Type.String({
          description:
            'Why it was skipped or failed; for a `blocked` projection, the first error of its extractions, or, when it has `needs`, what it needs before it can run.',
        }),
      ),
      needs: Type.Optional(
        Type.Array(CandidateNeedSchema, {
          description:
            'The needs explore reported for a candidate. For a `blocked` one not swept (it has no tally), all of them, at least one unmet, each message saying what meets it; its `error` names those that stop it, and name it with `-p` to sweep it anyway. ' +
            'For one swept, those a failure may come from: all of them offline, and online all but the `network` ones, which a sweep that can download meets. Its `error` names them when every extraction failed.',
        }),
      ),
      prepares: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "For a projection an untrusted sweep skipped (`status` `trust`) because it runs the environment's prepare steps, which run repository code: those steps.",
        }),
      ),
      signal: Type.Optional(
        Type.Enum(['rare', 'steady', 'unknown', 'noisy', 'quiet', 'partial', 'failed'], {
          description:
            'How useful its changes look, for a ready projection: `rare` (changed on few of them, weighed by how often changes touch it: likely the structural ones), `steady` (more often than a rare one, less often than a noisy one), `noisy` (changed on nearly all of them), ' +
            '`quiet` (never changed apart from versions or bot changes, or no change touched it), ' +
            '`unknown` (not judged: fewer than 4 judged changes, because what it describes was added, removed or absent on most of them, see `presence`, or it was swept on fewer than 4; one swept on every change touching its files, in a window of at least 4, is judged however few, as long as at least one could be judged: one whose only changes added what it describes is `unknown`), ' +
            '`partial` or `failed` when it failed on some or all of them. A projection that failed before any change (`status` `failed`) is `failed`.',
        }),
      ),
      changed: Type.Optional(annotated(Count, {description: 'Changes it showed a change on, besides version-only ones.'})),
      bots: Type.Optional(annotated(Count, {description: 'Of the changes it changed on, those a bot made.'})),
      versionOnly: Type.Optional(
        annotated(Count, {description: "Changes where only the versions in its definition's `presentation.versionAttributes` moved."}),
      ),
      failed: Type.Optional(annotated(Count, {description: 'Changes it failed on.'})),
      presence: Type.Optional(
        Closed(
          {
            added: annotated(Count, {description: 'Changes that added what it describes.'}),
            removed: annotated(Count, {description: 'Changes that removed what it describes.'}),
            absent: annotated(Count, {description: 'Changes at neither of whose revisions what it describes exists.'}),
          },
          {
            description:
              'For a ready projection, the changes that added or removed what it describes, or lacked it on both sides ' +
              "(each such cell's `presence`): none of them is judged, counted in `changed` or ranked by its size. " +
              'Omitted when every change had it on both sides.',
          },
        ),
      ),
      timeouts: Type.Optional(annotated(Count, {description: 'For a `timedOut` projection, the revisions it timed out on.'})),
      skipped: Type.Optional(
        annotated(Count, {description: 'For a `timedOut` projection, the revisions the sweep skipped once it stopped.'}),
      ),
      touched: Type.Optional(
        annotated(Count, {
          description:
            "For a candidate of an extractor whose per-project candidates were capped: the window's changes that touched its project's files.",
        }),
      ),
      touching: Type.Optional(
        annotated(Count, {
          description:
            "The window's changes that touched the files it reads: the paths its `execution.scope` names; else its relevance hints, its definition's `relevance` or, without it, its built-in extractor's default for its inputs; else, for a projection that may read any file, all of them. " +
            'It sampled its changes from these, and its signal weighs how often it changed on them by how often changes touch it.' +
            " Absent for a projection the sweep doesn't run (one that needs `--trust`, failed to prepare or can't run yet), which samples none.",
        }),
      ),
      sampled: Type.Optional(
        annotated(Count, {
          description:
            "The changes it sampled from those `touching` it: people's first, spread across them, and bots' only in the slots left (all of them when fewer than `--last`), none when no change touched it." +
            " Absent for a projection the sweep doesn't run (one that needs `--trust`, failed to prepare or can't run yet), which samples none.",
        }),
      ),
      outsideHints: Type.Optional(
        annotated(Count, {
          description:
            "For a projection sampled by its relevance hints: the changes it also sampled from those touching none of them, one for every ten it samples from those `touching` it (at least one), spread across them. They check the hints rather than judge it: each one's cell is marked `outsideHints`, and none counts toward `changed` or its signal.",
        }),
      ),
      changedOutsideHints: Type.Optional(
        annotated(Count, {
          description:
            "For a projection sampled by its relevance hints, of the changes it sampled outside them (`outsideHints`), those it changed on: more than 0 means its hints miss files it reads, so it changes more often than its signal says. Widen its definition's `relevance`.",
        }),
      ),
      failedOutsideHints: Type.Optional(
        annotated(Count, {
          description:
            'For a projection sampled by its relevance hints, of the changes it sampled outside them (`outsideHints`), those it failed on: they checked nothing, and like the rest of them they count toward neither `failed` nor its signal.',
        }),
      ),
    },
    {description: 'One projection of the sweep, and its tally over the changes it sampled.'},
  ),
)

/** A sweep cell's outcome. */
export const SweepCellStatusSchema = define('cli/sweep', 'cellStatus', Type.Enum(['changed', 'unchanged', 'failed']))

/** The JSON Schema of one sweep cell, `cli/sweep#/$defs/cell`: one projection on one change. */
export const SweepCellSchema = define(
  'cli/sweep',
  'cell',
  Closed(
    {
      projection: Identifier,
      before: Type.String(),
      after: Type.String(),
      status: SweepCellStatusSchema,
      changes: Type.Optional(
        annotated(Count, {
          description:
            'Its changes as its picture counts them: those `counts` holds, of entities and relationships, a relationship that only places an item inside another counted with that item rather than on its own.',
        }),
      ),
      steps: Type.Optional(Count),
      counts: Type.Optional(
        Closed(
          {
            entities: Dictionary(Count, {description: 'Entity changes by status (`added`, `removed`, `modified`, `unchanged`).'}),
            relationships: Dictionary(Count, {
              description:
                'Relationship changes by status, apart from containment: a change to a relationship that only places an entity inside another counts with that entity (with its own change, else as it `modified`, having moved).',
            }),
          },
          {description: 'Its `changes` by collection and status; a status with none is left out.'},
        ),
      ),
      items: Type.Optional(annotated(Count, {description: "The items the comparison's picture draws: those of either side, each once."})),
      versionOnly: Type.Optional(
        Type.Literal(true, {
          description:
            "Changed, but only the versions in its definition's `presentation.versionAttributes` moved (a dependency's patch or minor bump, an action bump, a lockfile update that only moved transitive packages, or a public API constant that only holds a release version). A direct dependency's major upgrade is never version-only.",
        }),
      ),
      bot: Type.Optional(Type.Literal(true, {description: 'A bot made the change, so it counts a quarter as much when ranking.'})),
      outsideHints: Type.Optional(
        Type.Literal(true, {
          description:
            "The change touched none of the projection's relevance hints: sampled to check them, it isn't judged, and if it changed the projection its hints miss files it reads (the projection's `changedOutsideHints`).",
        }),
      ),
      presence: Type.Optional(
        Type.Enum(['added', 'removed', 'absent'], {
          description:
            "What the change did to what the projection describes, when it isn't there throughout: `added` (absent before, " +
            "present after, so every item shows as added), `removed`, or `absent` at both revisions. Read from each extraction's " +
            "`presence`, or inferred for one that omits it. Omitted while it is present on both sides or a side's presence is " +
            "unknown. Such a cell isn't judged: it counts toward the projection's `presence`, not `changed`, whether or not a bot made it, and is never `versionOnly`.",
        }),
      ),
      error: Type.Optional(Type.String()),
      extracted: Type.Optional(
        annotated(Type.Integer({minimum: 0, maximum: 2}), {
          description:
            'For a failed cell, how many of its two revisions extracted: 2 when only comparing them failed. A revision that lacks what the projection describes (before a change added it) is not counted, since running on nothing does not show the extractor can run here. A projection whose every extraction failed (none of its cells extracted either revision) is `blocked`.',
        }),
      ),
      reason: Type.Optional(
        Type.String({
          description:
            "Why a failed extractor failed, when it wrote to stderr: its own error, chosen from all of its stderr rather than the end `stderr` keeps, or the runner's reason for a timeout, cancellation or output limit.",
        }),
      ),
      stderr: Type.Optional(Type.String({description: "The end of a failed extractor's stderr."})),
      skipped: Type.Optional(
        Type.Literal(true, {
          description: 'Failed because a revision it compares was skipped once its projection timed out 3 times in a row.',
        }),
      ),
    },
    {description: 'One projection on one change: its comparison counts, or why it failed.'},
  ),
)

/**
 * The JSON Schema of a candidate a sweep left out, `cli/sweep#/$defs/notSwept`: of an extractor's per-project
 * candidates, the sweep tries the 5 whose project files the window's changes touched most.
 */
export const SweepNotSweptSchema = define(
  'cli/sweep',
  'notSwept',
  Closed(
    {
      projection: Identifier,
      extractor: Type.String(),
      touched: annotated(Count, {description: "The window's changes that touched its project's files."}),
    },
    {description: 'A candidate left out of the sweep: `--all`, or `-p` with its ID, sweeps it.'},
  ),
)

/** Something about the sweep as a whole, such as a shallow clone's missing history. */
export const SweepNoteSchema = define('cli/sweep', 'note', Type.String())

/** The changes a sweep swept: those the projections it runs sampled. */
const SweptChangesSchema = Type.Array(SweepChangeSchema, {
  description:
    "The changes swept: those the projections the sweep runs sampled. One it doesn't run (it needs `--trust`, failed to prepare or can't run yet) samples none, so its changes count neither here nor in `botChanges`.",
})

/** The JSON Schema of `projections.sweep`, what `projections explore --sweep --json` prints. */
export const CliSweepSchema = define(
  'cli/sweep',
  undefined,
  Document(
    'projections.sweep',
    {
      changes: SweptChangesSchema,
      window: Type.Optional(
        annotated(Count, {
          description:
            'The changes each projection sampled its own from (every change since `--since`, at most 5000 spread across them; else the last `--last`), those that touched its files.',
        }),
      ),
      botChanges: annotated(Count, {description: 'How many of the changes a bot made.'}),
      projections: Type.Array(SweepProjectionSchema),
      notSwept: Type.Optional(Type.Array(SweepNotSweptSchema)),
      notProposed: Type.Optional(Type.Array(NotProposedSchema)),
      cells: Type.Array(SweepCellSchema),
      notes: Type.Array(SweepNoteSchema),
    },
    {description: 'Each candidate and adopted projection tried on recent changes (`projections explore --sweep --json`).'},
  ),
)

// Sweep lines ----------------------------------------------------------------------------------------------------

/** The `start` line of `projections explore --sweep --json-lines`, `cli/sweep-line#/$defs/start`: what it sweeps. */
export const SweepStartLineSchema = define(
  'cli/sweep-line',
  'start',
  Closed(
    {
      type: Type.Literal('start'),
      format: Type.Literal('projections.sweep'),
      version: Type.Literal(0),
      changes: SweptChangesSchema,
      window: Type.Optional(
        annotated(Count, {
          description:
            'The changes each projection sampled its own from (every change since `--since`, at most 5000 spread across them; else the last `--last`), those that touched its files.',
        }),
      ),
      botChanges: annotated(Count, {description: 'How many of the changes a bot made.'}),
      notSwept: Type.Optional(Type.Array(SweepNotSweptSchema)),
      notProposed: Type.Optional(Type.Array(NotProposedSchema)),
      notes: Type.Array(SweepNoteSchema),
    },
    {description: 'The first line: the changes the sweep tries, the candidates it leaves out and its notes.'},
  ),
)

/** A `cell` line, `cli/sweep-line#/$defs/cell`: one projection on one change, as soon as it's finished. */
export const SweepCellLineSchema = define(
  'cli/sweep-line',
  'cell',
  Closed(
    {type: Type.Literal('cell'), ...SweepCellSchema.properties},
    {description: 'One projection on one change (`cli/sweep#/$defs/cell`).'},
  ),
)

/**
 * A `projection` line, `cli/sweep-line#/$defs/projection`: a candidate once it's finished, at once when it can't run,
 * else after its last cell, with its tally.
 */
export const SweepProjectionLineSchema = define(
  'cli/sweep-line',
  'projection',
  Closed(
    {type: Type.Literal('projection'), ...SweepProjectionSchema.properties},
    {description: 'A finished candidate and its tally (`cli/sweep#/$defs/projection`).'},
  ),
)

/** The `summary` line, `cli/sweep-line#/$defs/summary`: the last, the `projections.sweep` document with its `type`. */
export const SweepSummaryLineSchema = define(
  'cli/sweep-line',
  'summary',
  Closed(
    {type: Type.Literal('summary'), ...CliSweepSchema.properties},
    {description: 'The whole sweep, as `projections explore --sweep --json` prints it (`cli/sweep`).'},
  ),
)

/**
 * The JSON Schema of one line `projections explore --sweep --json-lines` prints, told apart by its `type`. Each line is
 * complete once it ends in a newline; a sweep killed mid-write can leave a last line without one.
 */
export const CliSweepLineSchema = define(
  'cli/sweep-line',
  undefined,
  Type.Union([SweepStartLineSchema, SweepCellLineSchema, SweepProjectionLineSchema, SweepSummaryLineSchema], {
    description: 'One line of a streamed sweep (`projections explore --sweep --json-lines`).',
  }),
)
