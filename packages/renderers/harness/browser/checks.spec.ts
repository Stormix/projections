import {devices, expect, test} from '@playwright/test'
import {allChecks} from '@githubnext/projections-renderer-testing'
import {checkScenario, type CheckId} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'
import {everyScenario, stress} from './scenarios.js'
import {scopeJumpDetail} from './scope-jumps.js'

/** Why the graph canvas's compound scenarios fail `link-craft`, until its router keeps to boundaries. */
const canvasBoundaries =
  "The graph canvas routes relationships round cards, not yet round its compound boundaries: some run along a boundary's outline, over its heading or through a boundary that holds neither end. routeBoxEdge keeps to boundaries; the canvas's router doesn't use them yet."

/**
 * Why the dependency-injection renderer fails `wrap-before-cut`, until its cards wrap: it draws its own SVG cards at a
 * fixed size and cuts a service's contract and implementation to one line each (`truncate` in its card.tsx).
 */
const diFixedCards =
  "The dependency-injection renderer draws its own SVG cards at a fixed height and cuts each service's contract and implementation to one line (truncate in its card.tsx), rather than wrapping them onto more lines and growing the card."

/** Why the file-packing renderer fails `wrap-before-cut`, until its labels wrap in cells tall enough to hold them. */
const filePackingCells =
  "The file-packing renderer sizes each cell by its data, so a label can't grow its cell, and cuts a file or folder's name to one line even in a cell tall enough to hold it on two or three."

/** Why the file-packing renderer fails `status-glyphs`, until its status lines draw the kit's change icons (#834). */
const filePackingGlyphs =
  "The file-packing renderer draws a file's status as text glyphs: + Added, ~ Modified and − Removed beside the words, and the glyph alone in a circle too small for them, rather than the kit's change icons (#834 draws the icons)."

/**
 * A known failure of a scoped part of a check: only the failure details `waives` accepts are waived, so any other
 * failure of that check (a tint, a status word, another endpoint) still fails.
 */
interface ScopedIssue {
  cause: string
  waives: (detail: string) => boolean
  /** The platforms whose fonts it fails with, when only some: elsewhere it isn't listed, so it isn't expected to fail. */
  platforms?: readonly NodeJS.Platform[]
  /** Read on some runs only (a frame of a move the check may or may not draw): waived where read, never required. */
  flaky?: true
}

/** A link-shape finding read only in a frame of a scope switch's move, which some runs draw and others don't. */
const movingShape = (cause: string): ScopedIssue => ({cause, waives: detail => detail.startsWith('Switching '), flaky: true})

/** Why some graph canvas routes leave their shape for a frame or two of a scope switch. */
const graphMovingShape = movingShape(
  "For a frame or two of a scope switch, a route's end sits a unit or two off its last run and the arrowhead's lead-in bends onto it, or a turn near the end is drawn tighter than the kit's: the kit carries square routes square (morphRoute, followEndpoints), but the cause of this offset at the end isn't yet found.",
)

/**
 * The scenarios whose switch between the Changes scope and All still jumps (`scope-switch`), each with what jumps and
 * why, until its renderer moves it. Merged into `knownIssues`.
 */
const scopeJumps: Record<string, string> = {
  'database/laravel-helpdesk':
    "Switching scope, the schema's natural height changes and the stage centres it again at once: a whole table and its rows shift about 30 px in one frame while the schema's own move (useFrameMorph) carries them within it.",
}

/**
 * The scenarios whose switch between the Changes scope and All jumps in a single element (a key's marker, a constraint
 * row, a link or a table drawn another way in the new layout), in the long frame the picture is laid out in: whether that frame
 * is short enough for `scope-switch` to read the jump (`motionJumpMs`) depends on the machine and the engine, so it
 * fails on some runs. Its failure is waived, but not required, until the schema's move carries those elements.
 */
const unsettledScopeJumps: Record<string, string> = {
  ...Object.fromEntries(
    ['drizzle-library', 'enum-value', 'ecto-storefront', 'go-orm-forge', 'prisma-shop', 'sql-circulation'].map(id => [
      `database/${id}`,
      "Switching scope, the schema draws a key's marker, a constraint row, a link or a table at its new place at once, in the frame it lays out the new scope in; the check reads it only when that frame is short enough.",
    ]),
  ),
}

/** Whether a known issue applies on the platform the checks run on. */
const applies = (issue: string | ScopedIssue | undefined) =>
  typeof issue === 'string' || (issue?.platforms?.includes(process.platform) ?? issue !== undefined)

/** How much of a text a neutral-endpoints failure quotes, in characters: `quotedText` in the testing package. */
const quotedText = 60

/** A text as a wrap leaves it: without the line breaks (`\a`) the check writes where a line wrapped. */
const unwrapped = (text: string) => text.replaceAll(String.raw`\a`, '').replaceAll(' ', '')

/**
 * Whether `detail` says only that an item wraps differently at Before: its text the same but for where its lines
 * break (when a quoted text is cut short, one may be the start of the other), or its box moved by a wrap above it.
 */
function wrapsAtBefore(detail: string): boolean {
  const at = /^At Before \(progress 0\), "[^"]+" is emphasized: compared with an unchanged comparison, (?<what>.*)\.$/u.exec(detail)
  const what = at?.groups?.what
  if (what === undefined) return false
  if (what.startsWith('it moves from ')) return true
  const texts = /^its text changes from "(?<from>.*)" to "(?<to>.*)"$/u.exec(what)?.groups
  if (texts?.from === undefined || texts.to === undefined) return false
  const [from, to] = [unwrapped(texts.from), unwrapped(texts.to)]
  if (texts.from.length < quotedText && texts.to.length < quotedText) return from === to
  return from.startsWith(to) || to.startsWith(from)
}

/**
 * Whether `detail` says only that a signature breaks right before a `,` an inserted run starts with: the kit keeps the
 * word before it whole as an inline block (`pk-token`), and WebKit breaks after an inline block before punctuation in
 * the next element, where text alone wouldn't break.
 */
const breaksBeforeInsertedComma = (detail: string) =>
  /^In the diff at [a-z ]+ width: pre\.api-signature\.pk-label breaks a line inside a word, at "[^"|]*\|, /u.test(detail)

/** Why the database renderer's links fail `link-shape`: its own corners take the room each leg leaves, not the kit's turn. */
const databaseCorners =
  "The database renderer rounds its links' corners itself, as large as each leg allows, rather than with the kit's standard turns (orthogonalSpline)."

/** Why two relationships drawn as one labelled arrow fail `link-shape`: the arrow averages their two routes. */
const averagedArrow =
  "Two relationships drawn as one labelled arrow follow the average of their two routes, so where those differ its turns aren't quarter turns."

/**
 * Advisory checks the built-in renderers are held to here: what they report fails as a failing check's would, so the
 * routes listed in `knownIssues` are the only ones left to change.
 */
const heldAdvice: ReadonlySet<CheckId> = new Set(['link-shape'])

/**
 * Known failures of the built-in checks, each with its cause, or scoped to the details it explains. A listed check
 * must still fail, so fixing the renderer means removing its entry here.
 */
const knownIssues: Record<string, Partial<Record<CheckId, string | ScopedIssue>>> = {
  ...Object.fromEntries(
    ['mix-phoenix-update', 'module-graph-layered', 'module-graph-wide', 'nuget-project-references', 'parallel-jobs'].map(id => [
      `graph/${id}`,
      {'link-shape': graphMovingShape},
    ]),
  ),
  ...Object.fromEntries(
    ['identical-timeouts', 'identical-timeouts-by-task'].map(id => [
      `graph/${id}`,
      {
        'link-shape': movingShape(
          "Switching scope, a containment link into an identical-jobs summary card is carried against the card's box as laid out, not as drawn while it moves: its end leaves the card, and the arrowhead falls back to a straight line from the route's start.",
        ),
      },
    ]),
  ),
  ...Object.fromEntries(
    ['column-defaults', 'enum-value', 'partial-index'].map(id => [
      `database/${id}`,
      {
        'link-shape': movingShape(
          "The database renderer moves its links itself while a scope switch moves the schema (useFrameMorph), not with the kit's square-route transitions, so a frame of the move can draw a turn of another radius.",
        ),
      },
    ]),
  ),
  'dependency-injection/large-shop': {
    'link-shape': movingShape(
      'Switching from All to the Changes scope, late in the move (1403 ms in), CI read one turn of the ReviewsRepository → ShopDbContext arrow at a radius of 17.2 px, not a standard turn: read once on Linux Chromium, never in 28 local runs, some under heavy load. Not yet investigated.',
    ),
  },
  'graph/bicep-private-endpoint': {'link-craft': canvasBoundaries},
  'graph/boundary-transports': {'link-craft': canvasBoundaries},
  'graph/go-request-flows': {'link-craft': canvasBoundaries},
  'graph/go-request-flows-band': {'link-craft': canvasBoundaries},
  'graph/module-architecture-now': {'link-craft': canvasBoundaries},
  'graph/openrewrite-junit5-migration': {'link-craft': canvasBoundaries},
  'graph/service-containers': {'link-craft': canvasBoundaries},
  'graph/terraform-database-replacement': {'link-craft': canvasBoundaries},
  'graph/terraform-modules-nat-per-az': {'link-craft': canvasBoundaries},
  'graph/terraform-plan-snapshot': {'link-craft': canvasBoundaries},
  'dependency-injection/forwarded-headers': {'wrap-before-cut': diFixedCards},
  'dependency-injection/keyed-generic': {'wrap-before-cut': diFixedCards},
  'dependency-injection/long-names': {'wrap-before-cut': diFixedCards},
  ...Object.fromEntries(
    ['opensource-tree', 'sample-app', 'sample-app-lines', 'settings-map', 'snapshot'].map(id => [
      `file-packing/${id}`,
      {
        'wrap-before-cut': filePackingCells,
        ...(['opensource-tree', 'sample-app', 'sample-app-lines'].includes(id) ? {'status-glyphs': filePackingGlyphs} : {}),
      },
    ]),
  ),
  'dependency-injection/wide': {
    'wrap-before-cut': diFixedCards,
    'neutral-endpoints':
      "A card's service name is truncated to leave room for its lifetime pill as wide as either revision draws it: ArchiveTaskHandler's lifetime changes from Scoped to Transient, so at Before its IRequestHandler<ArchiveTaskCommand> is cut shorter than Before alone cuts it. (Its wrapped layer's arrows may also share runs, which the renderer's routing test lists.)",
  },
  'database/prisma-licensing': {
    'neutral-endpoints':
      'Every stage shares one card width, from the ranks of all of them: the arriving Refund table adds a rank, so at Before the cards are narrower than Before alone draws them and User.currentLicenseId wraps.',
  },
  'api/laravel-helpdesk': {
    'text-breaks': {
      cause:
        "A middleware group's signature gains `, append Illuminate\\Http\\Middleware\\AddLinkHeadersForPreloadedAssets`: in the diff its inserted run starts with the comma, after the kit's whole-word token for HandleInertiaRequests, and WebKit breaks between the token's inline block and the comma.",
      waives: breaksBeforeInsertedComma,
      // Linux's fonts set the token where the line runs out; macOS's set it earlier on the line.
      platforms: ['linux'],
    },
  },
  'database/laravel-helpdesk': {
    'neutral-endpoints': {
      cause:
        'Every stage shares one card width, from the ranks of all of them: the arriving categories and ticket_events tables add a rank, so at Before the cards are narrower than Before alone draws them and a column typed unsignedBigInteger wraps.',
      waives: wrapsAtBefore,
    },
  },
  'database/sql-circulation': {
    'neutral-endpoints': {
      cause:
        'Every stage shares one card width, from the ranks of all of them: the arriving circulation.renewals table adds a rank, so at Before the cards are narrower than Before alone draws them and the longest types (timestamp without time zone, circulation.checkout_state) wrap.',
      waives: wrapsAtBefore,
      // Linux's fonts still fit them on one line in the narrower cards; macOS's don't.
      platforms: ['darwin'],
    },
  },
}

for (const [key, cause] of Object.entries(scopeJumps)) {
  knownIssues[key] = {...knownIssues[key], 'scope-switch': {cause, waives: scopeJumpDetail}}
}

/** Today's routes that `link-shape` advises on, by scenario, apart from `knownIssues` since those scenarios list others. */
const routeShapeIssues: Readonly<Partial<Record<string, string>>> = {
  'database/cleanup': databaseCorners,
  'database/django-library': databaseCorners,
  'database/django-migrations': databaseCorners,
  'database/drizzle-library': databaseCorners,
  'database/ecto-storefront': databaseCorners,
  'database/go-orm-forge': databaseCorners,
  'database/invoicing': databaseCorners,
  'database/laravel-helpdesk': databaseCorners,
  'database/large-schema': databaseCorners,
  'database/organizations': databaseCorners,
  'database/payments': databaseCorners,
  'database/prisma-licensing': databaseCorners,
  'database/prisma-lists': databaseCorners,
  'database/prisma-partners': databaseCorners,
  'database/prisma-shop': databaseCorners,
  'database/sql-billing': databaseCorners,
  // Until database links take the kit's one route primitive (#821, part 2).
  'database/sql-circulation': databaseCorners,
  'graph/aspire-branches': averagedArrow,
  'graph/aspire-ordering': averagedArrow,
}

/**
 * The Inspector's built-in checks (neutral endpoints, still holds, per-step
 * highlighting scope, affordances, a host-drawn legend, no overflow at phone, gallery and desktop widths,
 * the selection round trip, and colors, type and spacing from the theme) for every
 * built-in renderer scenario, the `stress` ones included. They size their own frames, so each scenario's run
 * is once, in desktop Chromium. They are the suite's longest tests, so each
 * scenario's checks are split into parts, and the parts are spread over the
 * first three projects, which CI shards separately, so that no one project's
 * jobs take them all: all of graph/terraform-modules-nat-per-az's checks in one
 * test took three minutes on a workstation and outgrew `test.slow()`'s six minutes
 * on CI's Linux runners. A `stress` scenario, whose every layout takes seconds, is split
 * into twice as many parts.
 */
test.use({...devices['Desktop Chrome']})
// Chromium, even in the WebKit project: no retry for WebKit's Wasm tier-up bug (webkit-wasm in the testing package).
test.describe.configure({retries: 0})
const projects = ['chromium-desktop', 'webkit-desktop', 'chromium-mobile']
const parts = 4
/** Every `count`th check of the catalog, from `part`, so the slowest checks fall in different parts. */
const checksOf = (part: number, count: number) => allChecks.filter((_, index) => index % count === part)

for (const [index, {key}] of everyScenario.entries()) {
  const count = stress.has(key) ? 2 * parts : parts
  for (let part = 0; part < count; part++) {
    test(`${key}: built-in renderer checks pass (part ${part + 1} of ${count})`, async ({page}, info) => {
      test.skip(info.project.name !== projects[(index * parts + part) % projects.length], 'Each check runs once, in desktop Chromium.')
      test.slow()
      const checks = checksOf(part, count)
      const known = Object.fromEntries(
        Object.entries({...knownIssues[key], ...(routeShapeIssues[key] ? {'link-shape': routeShapeIssues[key]} : {})}).filter(
          ([id, issue]) => checks.some(check => check === id) && applies(issue),
        ),
      )
      const results = await checkScenario(page, harnessInspector(), key, {checks})
      const failures = results.filter(result => result.status === 'fail' || (result.status === 'advice' && heldAdvice.has(result.id)))
      // A jump the check reads only on some runs is waived when read (`unsettledScopeJumps`), never required: its jumps
      // only, so a switch that never lands still fails.
      const unsettled = (id: string, detail: string) => id === 'scope-switch' && key in unsettledScopeJumps && scopeJumpDetail(detail)
      /** Whether a known issue waives `detail` of its check: every detail, or only those it is scoped to. */
      const waived = (issue: string | ScopedIssue | undefined, detail: string) =>
        typeof issue === 'string' || (issue?.waives(detail) ?? false)
      expect(
        failures.flatMap(result =>
          result.details
            .filter(detail => !waived(known[result.id], detail) && !unsettled(result.id, detail))
            .map(detail => `${result.title}: ${detail}`),
        ),
      ).toEqual([])
      const flaky = (issue: string | ScopedIssue | undefined) => typeof issue === 'object' && issue.flaky === true
      expect(
        Object.keys(known).filter(id => !failures.some(result => result.id === id) && !flaky(known[id])),
        'known issues that no longer fail; remove them',
      ).toEqual([])
    })
  }
}
