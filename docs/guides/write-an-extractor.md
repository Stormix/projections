# Write an extractor in TypeScript

[Write your first extractor](first-extractor.md) shows the simplest extractor: a
script that reads the request, builds the items and writes them. This guide
builds an extractor the way the built-ins are built, as a **pipeline of named
stages sharing a context**:

- **Read**: one function turns the revision's files into a typed model.
- **Stages**: each named stage adds items to the extraction's graph from that
  model. The extractor's default pipeline is a short list of them.
- **Extraction**: the items the stages added, written as the extraction.

Because every stage has a public name, a team that wants its own conventions in
the projection adds a stage before or after one of yours, replaces one or
removes one, in a few lines of its own. It doesn't fork your extractor.

The example reads a [Turborepo](https://turborepo.com) monorepo's `turbo.json`
and draws its task graph: each task, and the tasks it depends on. The same shape
fits any tool whose configuration you can read: an ORM's schema, a job queue's
definitions, a router's routes.

You need Node.js 22.18 or later (it runs `.ts` files directly), npm, the
[Projections CLI](../setup/install.md), and a Git repository with at least one
commit, since Projections reads revisions through Git.

The pipeline, options, and testing examples require Projections v0.10.0 or
later.

## 1. Install the SDK

Put the extractor in a directory of its own in the repository it describes, as
an [npm workspace](https://docs.npmjs.com/cli/using-npm/workspaces) of the
repository, so the repository's one lockfile pins its packages along with the
project's:

```text
tools/turbo-extractor/
  package.json
  tsconfig.json
  src/turbo.ts      the extractor: options, read, stages, defaults, extract, main
  src/main.ts       the process Projections runs
  test/turbo.test.ts
  test/fixtures/
```

Add `"tools/turbo-extractor"` to the root `package.json`'s `workspaces` (beside
any your repository already has), and give it its own `package.json`:

```json
{
  "name": "turbo-extractor",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test \"test/**/*.test.ts\"",
    "typecheck": "tsc --noEmit"
  }
}
```

From the repository root, install the SDK tarball that shipped with your CLI:

```sh
npm install   # once, so npm knows the new workspace
version=$(projections --version | cut -d' ' -f2)
npm install --save-dev --workspace tools/turbo-extractor "https://github.com/githubnext/projections/releases/download/v$version/githubnext-projections-sdk-$version.tgz"
npm install --save-dev --workspace tools/turbo-extractor jsonc-parser typebox typescript @types/node
```

For [early access](../setup/early-access.md), use
`dist/dogfood/githubnext-projections-sdk.tgz` from the same checkout as your
CLI. To commit the install, copy the tarball into the repository (for example,
`vendor/`) and install from that copy in place of the release URL.

The extractor runs with the SDK you installed, the version your lockfile pins.
Only when none is installed does a bare `node` command fall back to the CLI's
own `@githubnext/projections-sdk/extractor`, and the extraction's limitations
say so; an absolute Node path, `/extractor/options` and `/extractor/testing`
always need the installed SDK.

Node runs TypeScript by removing its types, so the code uses only syntax that
can be removed (no `enum`, no parameter properties) and imports its own files
with their `.ts` extension. This `tsconfig.json` checks for both (`skipLibCheck`
leaves out type errors inside the libraries you install, such as an ORM's
declarations for drivers you don't use):

```json
{
  "compilerOptions": {
    "target": "es2022",
    "module": "nodenext",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "erasableSyntaxOnly": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src", "test"]
}
```

The SDK's entries for an extractor are:

| Import                                          | What it has                                                                                                                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@githubnext/projections-sdk/extractor`         | The request (`request`, `Request`), the extraction (`extraction`, `result`, `fail`, `warn`), and the pipeline (`Pipeline`, `Stage`, `Context`, `Graph`, `stageNames`) |
| `@githubnext/projections-sdk/extractor/options` | `parseOptions`, to read the definition's `inputs` into typed options against a schema                                                                                 |
| `@githubnext/projections-sdk/extractor/testing` | `fixtureRequest`, `isolated`, `matchGolden` and `compose`, for tests                                                                                                  |

The [TypeScript extractor SDK API](../reference/typescript-extractor-sdk.md)
lists every export.

## 2. Options

An extractor's options are the definition's `inputs`. Declare them once as a
schema, and parse them once, before any stage runs, into a typed value. Write
the schema with [TypeBox](https://github.com/sinclairzx81/typebox) (`typebox`,
installed above; the SDK depends on it too, so npm keeps one copy). A TypeBox
schema is JSON Schema, so `JSON.stringify(OptionsSchema)` is the schema to
publish beside your extractor.

```ts
// src/turbo.ts
import {parseOptions} from '@githubnext/projections-sdk/extractor/options'
import {Type, type Static} from 'typebox'

export const OptionsSchema = Type.Object({
  /** The Turborepo configuration to read, relative to the project. */
  file: Type.String({default: 'turbo.json', minLength: 1}),
  /** Tasks to leave out, such as `dev`. */
  ignore: Type.Array(Type.String(), {default: []}),
})
export type Options = Static<typeof OptionsSchema>
```

`parseOptions(OptionsSchema, request.inputs)` fills in each `default`, checks
the result and returns an `Options`. Because defaults are filled in first, a
property with a default is required in the type (`options.file` is a `string`)
and can still be left out of the definition. A mismatch throws an `OptionsError`
that names each problem where the definition wrote it:
`inputs.ignore must be array`.

Leave other properties allowed, as here, rather than closing the object with
`{additionalProperties: false}`: the definition's `inputs` also carry the
options of the stages a team adds on top of yours
([step 7](#7-add-your-own-stages-on-top)). An extractor that nobody composes on
can close it, and then an unknown property is an error too
(`inputs.colour isn't an option of this extractor`).

## 3. Read the revision into a model

The read step turns the revision's files into the typed model your stages share.
Keep it to reading: no items yet.

```ts
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {Request} from '@githubnext/projections-sdk/extractor'
import {parse, printParseErrorCode, type ParseError} from 'jsonc-parser'

export interface Task {
  /** The task's name as `turbo.json` writes it: `build`, or `web#deploy` for one package's task. */
  readonly name: string
  readonly dependsOn: readonly string[]
  readonly cache: boolean
  readonly persistent: boolean
  readonly outputs: readonly string[]
}

export interface Turbo {
  /** The configuration's path, relative to the project. */
  readonly file: string
  readonly tasks: readonly Task[]
}

/** Reads the revision's `turbo.json`, or `undefined` when the revision has none. */
export function readTurbo(request: Request, options: Options): Turbo | undefined {
  if (!request.subjectExists(options.file)) return undefined
  // turbo.json may hold comments and trailing commas, which JSON.parse rejects.
  const errors: ParseError[] = []
  const json = parse(readFileSync(join(request.root, options.file), 'utf8'), errors, {allowTrailingComma: true}) as {
    tasks?: Record<string, {dependsOn?: string[]; cache?: boolean; persistent?: boolean; outputs?: string[]}>
  }
  if (errors.length > 0) {
    throw new Error(`${options.file} isn't valid JSON: ${printParseErrorCode(errors[0]!.error)} at offset ${errors[0]!.offset}`)
  }
  const tasks = Object.entries(json.tasks ?? {}).map(([name, task]) => ({
    name,
    dependsOn: task.dependsOn ?? [],
    cache: task.cache ?? true,
    persistent: task.persistent ?? false,
    outputs: task.outputs ?? [],
  }))
  return {file: options.file, tasks}
}
```

What the request gives you:

- `request.root` is the project's directory in the revision being extracted,
  your working tree or another commit's copy. Read files by path under it, never
  relative to the current directory or to your script, which in a comparison
  belong to only one of the two revisions.
- `request.files()` lists the revision's own files, relative to `root`. Use it
  to find files rather than walking `root`, which also holds `node_modules` and
  other files Git ignores. `request.checkout` is where the project's
  dependencies are installed, when your read step needs to load the project's
  own packages.
- `request.subjectExists(path)` (and `request.subjectMatches(glob)`) checks
  whether the file your projection describes is in this revision. When it isn't,
  return no items: the extraction is then `absent`, with the path in
  `missingInputs`, so a comparison with a revision from before the project
  adopted the tool shows everything as added, rather than failing.
- `request.inputs` is the definition's `inputs`, and `request.trusted` says
  whether the run has `--trust`.

[Make it correct in place](first-extractor.md#5-make-it-correct-in-place) and
[the extractor contract](../contracts/extractors.md) say more about reading a
revision.

### Reading the project's own code

Some configuration is code: an ORM's schema module, a router's route table. Your
read step can load it from the examined revision and ask the library about it,
as its own tools do, rather than parse the source:

```ts
import {pathToFileURL} from 'node:url'

const schema: Record<string, unknown> = await import(pathToFileURL(join(request.root, options.schema)).href)
```

The import gives you the module's exports. When a project spreads its schema
over several files, load the module that exports all of it (an `index.ts` that
re-exports each file), or each file in turn.

- Loading the project's module runs the project's code, which is one more reason
  a custom extractor runs only with `--trust`.
- The projection's `execution.scope` names what the module reads: the directory
  of the files it imports (the schema directory, not only its entry file), and
  the `package.json` that says whether `.js` files are ES modules. Your
  extractor's own code goes in `sources`, not the scope.
- The module's own imports resolve from where it is, in the examined revision:
  in your working tree, from the packages you installed. For another commit,
  Projections runs the extractor in a workspace, and, with `--trust`, installs
  that commit's packages there first when its lockfile differs from your working
  tree's
  ([Node packages a commit installs itself](../runner/environments.md#node-packages-a-commit-installs-itself)).
  You don't declare an install yourself unless the project needs a build or
  install scripts first ([environments](../runner/environments.md)).
- Node runs a `.ts` module only if it uses syntax Node can remove and imports
  its own files with their extensions. If the project's TypeScript doesn't
  (relative imports without `.ts`, `enum`s), run your extractor with the
  project's TypeScript runner instead, such as `["npx", "tsx", "tools/..."]`.
- Read the library's own description of what it loaded (an ORM's table metadata,
  say) rather than the module's source text, so what you draw is what the
  library means.

## 4. Stages

A stage is a named function over the shared **context**: the model your read
step returned (`context.analysis`), the `context.graph` stages add items to, and
`context.metadata`. The context carries the data being processed, never
settings: a stage that needs an option gets it from the **factory** that makes
it.

Name your stages with `stageNames`. A stage's name is your extractor's
namespace, a slash and the stage's own name, so two extractors composed into one
pipeline can't collide. Export the names: they are your extractor's public API,
like its functions, and teams refer to them to put their stages around yours.

```ts
import {Context, type Stage, stageNames} from '@githubnext/projections-sdk/extractor'

export type TurboContext = Context<Turbo>
export type TurboStage = Stage<Turbo>

export const TURBO = stageNames('turbo', {
  /** Adds each task, except the ones `inputs.ignore` names. */
  TASKS: 'tasks',
  /** Connects each task to the tasks it depends on. */
  DEPENDENCIES: 'dependencies',
})
// TURBO.TASKS is 'turbo/tasks', typed as that string.

/** The ID prefixes this extractor's own items use; a team's stages can't add items in them. */
export const RESERVED = ['task']

/** A task's entity ID. */
export const taskId = (name: string): string => `task:${name}`

export function tasks({ignore}: Pick<Options, 'ignore'>): TurboStage {
  return {
    name: TURBO.TASKS,
    run(context) {
      for (const task of context.analysis.tasks) {
        if (ignore.includes(task.name)) continue
        context.graph.entity({
          id: taskId(task.name),
          kind: 'task',
          label: task.name,
          data: {cache: task.cache, persistent: task.persistent, outputs: [...task.outputs]},
          evidence: [{kind: 'file', source: context.analysis.file}],
        })
      }
    },
  }
}

export function dependencies(): TurboStage {
  return {
    name: TURBO.DEPENDENCIES,
    run(context) {
      const added = new Set(context.graph.entities().map(entity => entity.id))
      for (const task of context.analysis.tasks) {
        for (const dependency of task.dependsOn) {
          // `^build` is the `build` task of each package this one depends on.
          const upstream = dependency.startsWith('^')
          const to = taskId(upstream ? dependency.slice(1) : dependency)
          const from = taskId(task.name)
          if (!added.has(from) || !added.has(to)) continue
          // `build` and `^build` are two relationships between the same tasks: `^` keeps their IDs apart.
          const id = `depends-on:${from}->${upstream ? '^' : ''}${to}`
          context.graph.connect({id, kind: 'depends-on', from, to, data: {upstream}})
        }
      }
    },
  }
}
```

The graph keeps the extraction's items:

- **IDs** are `<namespace>:<key>`. Pick keys that stay the same when unrelated
  things change (`task:build`, not an array index): a comparison matches items
  by ID. Your extractor's own namespaces are its **reserved** ones, which you
  pass to the context. Your stages add items in them with `graph.entity()`; a
  team's stages add items with `graph.draw()`, which rejects your namespaces, so
  a team's stage can't change what yours found.
- `graph.connect({kind, from, to})` adds a relationship, with the ID
  `kind:from->to` unless you give one.
- `data` is a JSON object of facts about the item itself. Keep counts and other
  values derived from elsewhere out of it, and put where an item came from in
  `evidence` (`{kind: 'file', source, location: {line}}`), which a comparison
  ignores.
- Each ID is kept once, the first time it's added, and the graph returns its
  items sorted by ID, so the extraction doesn't depend on the order stages run
  in.

## 5. The default pipeline and the extraction

`defaults(options)` is your extractor: the stages, made by their factories, in
order. Keep it short enough to read at a glance; teams start from it.

```ts
import {extraction, type Extraction, Pipeline} from '@githubnext/projections-sdk/extractor'

export function defaults(options: Options): Pipeline<Turbo> {
  return new Pipeline([tasks(options), dependencies()])
}

/** Builds the pipeline from your options and the definition's `inputs`, for a team's own stages. */
export type Compose = (options: Options, inputs: Readonly<Record<string, unknown>>) => Pipeline<Turbo>

export async function extract(request: Request, compose: Compose = defaults): Promise<Extraction> {
  const options = parseOptions(OptionsSchema, request.inputs)
  const pipeline = compose(options, request.inputs)
  const turbo = readTurbo(request, options)
    if (turbo === undefined) return extraction() // with a domain schema: extraction({schema: 'database/v0'})
  const context = new Context<Turbo>(turbo, RESERVED)
  await pipeline.run(context)
  return extraction({
    entities: context.graph.entities(),
    relationships: context.graph.relationships(),
    metadata: {...context.metadata},
  })
}
```

The order matters. Options are parsed and the pipeline is composed before
anything is read, so a bad input, or a stage placed before or after a name the
pipeline doesn't have, fails before any stage runs. `Pipeline` checks each
operation as it's composed: putting a stage after `turbo/files`, which this
pipeline doesn't have, throws "the pipeline was to run a stage after
`turbo/files`, which it doesn't have; its stages are turbo/tasks,
turbo/dependencies", and two stages with one name are an error too. When a stage
throws, `run` throws `Stage "turbo/tasks" failed`, with the stage's error as its
`cause`.

`extraction()` fills in the protocol's fields (the schema defaults to the
general `graph/v0`; pass `schema` for a [domain schema](schemas.md)) and the
extraction's `presence` from the subject checks. A domain schema has a renderer
made for it, and that renderer's page says the shape it reads: for a database
schema, `database/v0` drawn by the
[`database` renderer](../builtins/renderers/database.md#the-extraction-it-reads),
with tables, their columns, keys, foreign keys and enums. Last, `main` runs
`extract` as the process Projections starts: the request on stdin, the
extraction on stdout, or a failure report that Projections shows as the reason.

```ts
import {request as stdinRequest, result} from '@githubnext/projections-sdk/extractor'

/** Runs as an extractor process: the request on stdin, the extraction (or a failure report) on stdout. */
export async function main(compose: Compose = defaults, request: Request = stdinRequest): Promise<void> {
  result(await extract(request, compose))
}
```

```ts
// src/main.ts
import {main} from './turbo.ts'

await main()
```

### Say why it failed

An error you don't catch is still reported, but a pull request or CI artifact
shows only the SDK's words (`Stage "turbo/tasks" failed with TypeError`) and
where the whole error is. **To share why, call `fail` with your own words**:
`fail('No turbo.json at the project root: add one or set inputs.config')`. Run
tools with `request.run(program, args, {purpose})`, never a shell: a failed
run's summary names the tool and how it ended, led by your purpose.
`setSummaries('messages')`, called before reading the request, shares your
errors' messages too. Keeping tool output and secrets out of a reason, a purpose
or a message is yours.

## 6. Run it as a custom extractor

A projection runs your extractor as a command. Define one in
`.github/projections/turbo-tasks/projection.json`:

```json
{
  "id": "turbo-tasks",
  "title": "Turborepo tasks",
  "extractor": {
    "command": ["node", "tools/turbo-extractor/src/main.ts"],
    "sources": ["tools/turbo-extractor/src"]
  },
  "renderer": "graph",
  "inputs": {"ignore": ["dev"]},
  "execution": {"scope": ["turbo.json"]}
}
```

- `inputs` are your extractor's options, as the definition gives them.
- `sources` names your extractor's own code, so a change to it reruns the
  extraction instead of reusing a cached one.
- There's no `"access": "files"`: the extractor imports packages it installs
  (the SDK, TypeBox). For another commit, Projections runs it with the packages
  installed in your working tree. If the lockfile nearest the project's
  directory, or nearest a path its `inputs` name, differs at that commit,
  `--trust` with `--remote` installs that commit's own packages instead
  ([Node packages a commit installs itself](../runner/environments.md#node-packages-a-commit-installs-itself)).
  That's why the extractor is a workspace of the repository: the root lockfile
  is that nearest one, so a commit's install includes the extractor's packages
  too. An extractor package with a lockfile of its own wouldn't get them.
- `execution.scope` names the files the extraction depends on, so changes
  elsewhere reuse it.

Projections runs repository code only when you allow it, with `--trust`. Every
command, `show` on the working tree included, needs the repository to have at
least one commit:

```sh
projections show -p turbo-tasks --trust                    # extract the working tree, as text
projections show -p turbo-tasks --trust --json             # the saved document, with the extraction at .extraction
projections show -p turbo-tasks --trust --html tasks.html  # drawn with its renderer, to open in a browser
projections check -p turbo-tasks --trust         # validate the definition, the extraction and the renderer
projections check -p turbo-tasks --trust --no-render  # the same, without the renderer checks in a headless browser
projections compare main..HEAD -p turbo-tasks --trust
projections compare main..HEAD -p turbo-tasks --trust --focus all --png diff.png  # the whole graph as an image
```

`projections check` reruns the extractor to see that it's deterministic, checks
that it reads only what its scope and sources declare, and warns about `data`
fields that would make every comparison noisy. A built-in renderer's own checks
may add warnings (craft notes) about how it drew your extraction; they don't
fail the check, and they're the renderer's to fix, so look at the drawing and
change your extraction only if it is what's wrong. `check` also compares `HEAD`
with your working tree, which shows no changes when you have none: to see a
comparison of your own, change the configuration and commit it, then
`projections compare HEAD~1..HEAD -p turbo-tasks --trust`. `projections compare`
extracts both revisions with one definition and extractor code (the base
revision's, by default; `--definition head` or
`--definition-revision working-tree` picks another) and shows what changed. A
revision without `turbo.json` shows its tasks as all added or all removed,
because the extraction is `absent` there. A comparison's image may open on just
the changes, hiding unchanged items; `--focus all` keeps them. To debug,
[run it by hand](test-an-extractor.md#run-it-by-hand).

## 7. Add your own stages on top

The point of the pipeline is that a team adds its conventions in a few lines,
without changing the extractor. Say the web team owns the tasks that deploy, and
wants the projection to show it. Its stage goes after `turbo/tasks`, the stage
that adds the tasks:

```ts
// .github/projections/turbo-tasks/extract.mts
import {defaults, main, taskId, TURBO, type TurboStage} from '../../../tools/turbo-extractor/src/turbo.ts'

/** Each deploy task's owner, from the definition's `inputs.owners`: `{"web#deploy": "web"}`. */
function owners(owned: Readonly<Record<string, string>>): TurboStage {
  return {
    name: 'shop/owners',
    run(context) {
      const present = new Set(context.graph.entities().map(entity => entity.id))
      for (const [task, team] of Object.entries(owned)) {
        // A task this revision lacks, or the definition ignores, has no owner to draw.
        if (!present.has(taskId(task))) continue
        context.graph.draw({id: `team:${team}`, kind: 'team', label: team})
        context.graph.connect({kind: 'owns', from: `team:${team}`, to: taskId(task)})
      }
    },
  }
}

await main((options, inputs) =>
  defaults(options).after(TURBO.TASKS, owners((inputs.owners ?? {}) as Record<string, string>)),
)
```

Point the definition's `command` at this file instead
(`["node", ".github/projections/turbo-tasks/extract.mts"]`), add it to
`sources`, and put `"owners": {"web#deploy": "web"}` in its `inputs`. The `.mts`
extension makes Node read it as an ES module even where the repository's own
`package.json` doesn't say `"type": "module"`.

- `before`, `after`, `replace` and `without` each return a new pipeline and
  leave the one they're given as it was. `.without(TURBO.DEPENDENCIES)` draws
  the tasks alone; `.replace(TURBO.TASKS, myTasks(options))` swaps your own
  version in under the same name.
- The team's stage has a name in the team's namespace (`shop/owners`), which the
  type requires: `{name: 'owners'}` doesn't compile.
- It adds its items with `graph.draw()` in its own namespaces (`team:`). Adding
  an item in one of the extractor's reserved namespaces fails the stage.
- What you add is in the extraction whatever the renderer draws of it: the
  `graph` renderer draws an `owns` relationship as a line, while a domain
  renderer such as `database` may show an added owner as a tag and only count
  the relationship. Check `show`'s text or `--json` for what's there.
- Its own options come from the rest of the definition's `inputs`, which
  `compose` gets as they are, past the extractor's schema. If they're more than
  a value or two, give them a schema of their own and parse them with
  `parseOptions(OwnersSchema, inputs)` too.

If you change the default pipeline in a later version (a new stage, a renamed
one), say so in your changelog: a team that composed `before`, `after` or
`replace` around a name you removed now fails, and says which name it lacks.

## 8. Test it

`@githubnext/projections-sdk/extractor/testing` runs `extract` on small, made-up
fixture projects with Node's own test runner: `fixtureRequest` builds the
request for a fixture, `isolated` runs one extraction, `matchGolden` compares it
with a committed golden file, and `compose` checks that a team's stages only add
to what the default pipeline finds.
[Test an extractor in TypeScript](test-an-extractor.md) writes those tests for
this extractor.

## 9. Share it

To use the extractor in more than one repository, publish it as a package that
exports `extract`, `main`, `defaults`, each stage factory, the stage names, the
options schema and the model's types. Node doesn't run TypeScript inside
`node_modules`, so build it to JavaScript with declarations (`tsc` with
`rewriteRelativeImportExtensions` and `declaration`) and point `exports` at the
build. Depend on `@githubnext/projections-sdk` as a peer dependency, so a
repository installs the version that matches its CLI, and move what the
extractor imports when it runs (`jsonc-parser`, `typebox`) to `dependencies`. A
repository then writes the two-line `main.ts` of step 5, or step 7's
composition, against your package.

Your stage names, the stage factories' options and the model's types are your
package's public API: renaming or removing one is a breaking change under its
semantic version.

## See also

- [The TypeScript extractor SDK API](../reference/typescript-extractor-sdk.md)
- [The extractor contract](../contracts/extractors.md): the request, the
  extraction, failures and warnings
- [The extractor stage contract](../design/extractor-stages.md): pipelines in
  every SDK
- [Extraction schemas](schemas.md) and the
  [schema reference](../reference/schemas/README.md)
