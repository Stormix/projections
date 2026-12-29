// The documents the viewer commands print: `view show`, `current`, `refresh` and `screenshot`.
import Type from 'typebox'
import {Count, Document, Nullable, Passed} from './cli-common.js'
import {Closed, define} from './support.js'

// Viewer ---------------------------------------------------------------------------------------------------------

const Side = Closed({ref: Type.String(), commit: Nullable(Type.String())})

/** The JSON Schema of `projections.view`, what `projections view show`, `view current` and `view refresh` print with `--json`. */
export const CliViewSchema = define(
  'cli/view',
  undefined,
  Type.Union(
    [
      define(
        'cli/view',
        'nothingShown',
        Document(
          'projections.view',
          {
            shown: Type.Literal(false),
            viewer: Passed('The viewer.'),
            url: Passed("The viewer's page."),
            viewers: Passed('The other viewers running.'),
          },
          {description: 'Nothing is shown yet.'},
        ),
      ),
      define(
        'cli/view',
        'shown',
        Document(
          'projections.view',
          {
            shown: Type.Literal(true),
            surface: Type.Literal('viewer'),
            viewer: Passed('The viewer.'),
            url: Passed("The viewer's page."),
            chosenBy: Passed('Who chose the projection: the agent, or the person from the page.'),
            viewers: Passed('The other viewers running.'),
            pages: Count,
            seen: Passed('What the open pages saw.'),
            projection: Type.String(),
            title: Type.String(),
            choice: Passed('How the revisions were chosen.'),
            compared: Type.String(),
            description: Passed(
              'What is shown, described once for every surface: the choice, both sides, the definition applied (GET /api/view).',
            ),
            before: Nullable(Side),
            after: Side,
            scenario: Passed('The scenario shown, for fixtures.'),
            mode: Passed('The comparison mode.'),
            selection: Passed('What the person selected, from the current page.'),
            page: Passed("The current page's view."),
            failures: Passed("The current page's failures."),
            document: Nullable(
              Closed({
                path: Type.String(),
                format: Passed("The document's format."),
                renderer: Type.Union([Closed({builtIn: Passed('The built-in renderer.')}), Closed({bundle: Type.String()})]),
              }),
              {description: 'The saved document shown, instead of the repository.'},
            ),
            rendererBuild: Nullable(
              Closed({
                phase: Type.String(),
                error: Passed('Why the build failed.'),
                script: Passed('The build script.'),
                package: Passed("The renderer's package."),
                bundled: Type.Boolean(),
              }),
            ),
          },
          {description: 'What the viewer shows.'},
        ),
      ),
      define(
        'cli/view',
        'refusal',
        Closed({error: Type.String()}, {description: 'The viewer refused; the command fails. It has no `format`.'}),
      ),
    ],
    {description: 'What the viewer shows and what the person selected (`projections view show|current|refresh --json`).'},
  ),
)

/** The JSON Schema of `projections.screenshot`, what `projections view screenshot --json` prints. */
export const CliScreenshotSchema = define(
  'cli/screenshot',
  undefined,
  Type.Union(
    [
      define(
        'cli/screenshot',
        'rendered',
        Document(
          'projections.screenshot',
          {
            projection: Passed('The projection drawn.'),
            scenario: Passed('The scenario drawn, or `null`.'),
            before: Passed('The revision before, or `null`.'),
            after: Passed('The revision after, or `null` for a scenario.'),
            mode: Nullable(Type.String()),
            progress: Passed('The comparison progress drawn.'),
            theme: Type.String({
              description: 'The color mode drawn, `light` or `dark`, under its former name; `colorMode` holds the same.',
            }),
            colorMode: Type.Optional(Type.String({description: 'The color mode drawn, `light` or `dark`.'})),
            width: Count,
            height: Count,
            notices: Type.Array(Type.String()),
            complete: Type.Optional(
              Type.Boolean({
                description:
                  'False when the renderer did not finish painting in time: the image shows only what it had drawn, and the command fails.',
              }),
            ),
            bytes: Count,
            defaults: Type.Optional(Type.String({description: 'Which of the projection and revisions came from what the viewer shows.'})),
          },
          {description: 'A projection rendered by its renderer.'},
        ),
      ),
      define(
        'cli/screenshot',
        'page',
        Document(
          'projections.screenshot',
          {
            page: Type.Literal(true),
            viewer: Type.String(),
            projection: Type.String(),
            theme: Type.String({
              description: 'The color mode drawn, `light` or `dark`, under its former name; `colorMode` holds the same.',
            }),
            colorMode: Type.Optional(Type.String({description: 'The color mode drawn, `light` or `dark`.'})),
            width: Count,
            height: Count,
            notices: Type.Array(Type.String()),
            bytes: Count,
          },
          {description: "The viewer's page, captured with `--page`."},
        ),
      ),
      define(
        'cli/screenshot',
        'refusal',
        Closed({error: Type.String()}, {description: 'The viewer refused; the command fails. It has no `format`.'}),
      ),
    ],
    {description: 'The PNG `projections view screenshot --json` wrote, and what it shows.'},
  ),
)
