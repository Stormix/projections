# GitHub Actions jobs

This extractor reads a single GitHub Actions workflow: what triggers it, its
jobs and their `needs`, what each job runs on, its timeout and actions, and
every run its matrix expands into. Compared across a pull request, it shows
which jobs were added, removed, or renamed, how execution order changed, and
which matrix runs were added or removed.

<!-- generated: facts -->

- ID: `github-actions-jobs`
- Extraction schema: [`dag/v0`](../../reference/schemas/dag.md)
- Drawn by default with: [`github-actions`](../renderers/github-actions.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `.github/workflows/*.yml`,
  `.github/workflows/*.yaml`

<!-- end generated: facts -->

## When to use it

Use this extractor whenever reviewers need to see the shape of a workflow: a CI
build with a matrix across operating systems and toolchains, a pipeline with
build, test, and deploy stages, or a release workflow with approval gates.
Instead of tracing changes through a YAML diff, you can immediately spot a new
job and its prerequisites, a dropped `needs` entry that lets deploy run before
tests pass, a trigger that now fires on another branch, or a matrix that quietly
stops testing a runtime. Because it only reads the workflow file, it runs safely
on any pull request without `--trust`, and edits to other files reuse the cached
extraction.

Each definition tracks a single workflow, so add one definition per workflow you
want to monitor. It models what the YAML declares rather than what happened
during a run; if you need run timings, outcomes, or support for another CI
platform, write a custom extractor (see below).

## What it reads

You must specify `workflowPath` to point to the workflow file.

- **Triggers.** The workflow's `on:` block becomes a single `trigger` entity
  (`trigger:on`), labeled with its events (`pull_request, push`). Its data lists
  each event along with its filters: branches, tags, paths and their `-ignore`
  forms, `types`, a schedule's `cron`, and a dispatch's or call's `inputs`. A
  `triggers` relationship connects it to every job with no prerequisites.
- **Jobs.** Each key under `jobs:` becomes a `job` entity, labeled with its
  `name`—or with its key when it has no name or its name contains expressions
  (matching how GitHub labels it). Every `needs` entry, whether a single job or
  a list, becomes a `precedes` relationship from the prerequisite job to the job
  waiting on it. Because entity IDs come from job keys (`job:build`), changing a
  job's `name` appears as a modification, whereas renaming its key appears as a
  removal and an addition.
- **Job details.** Each job's data records its `name`, `runs-on` labels and
  runner group, `timeout-minutes`, `if:` condition, environment, container
  image, service names, the reusable workflow it calls (`uses:`), and a summary
  of its steps: each action it uses with its ref and how many steps use it, plus
  how many steps run a command.
- **Matrices.** A job's `strategy` records its dimensions, `include` and
  `exclude`, `fail-fast`, `max-parallel`, and the runs it expands into,
  following GitHub's expansion rules: every combination of dimensions, minus any
  combination matched by `exclude`, followed by each `include` entry merged into
  every combination whose original values it doesn't overwrite—or added as a
  standalone run. Each run stores its values, its name, and its `runs-on` with
  every `${{ matrix.<key> }}` filled in; all other expressions remain as
  written.

A matrix defined as an expression, such as
`${{ fromJSON(needs.plan.outputs.x) }}`, is recorded as its expression rather
than expanded. One that would start more than 256 runs (GitHub's limit) lists no
runs. If an `include` or `exclude` entry sets a matrix dimension with an
expression (like `os: ${{ inputs.os }}`), it can't be matched until the workflow
runs, so the matrix records that entry under `unresolved` and includes no runs.
Environment values, secrets, and shell commands are not copied into the
extraction.

Rather than guessing, extraction fails on malformed YAML, duplicate keys, a
workflow with no jobs, a `needs` reference to an undeclared job or an
expression, or a dependency cycle (which the error prints out, such as
`build → test → build`).

## Options

<!-- generated: inputs -->

| Input          | Meaning                       |
| -------------- | ----------------------------- |
| `workflowPath` | GitHub Actions workflow path. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public
[`github-actions`](../../../packages/extractors/github-actions/README.md)
library. When your workflows follow conventions the declaration alone doesn't
say (a shared deploy workflow that takes its environment as an input, runner
labels that name a pool, a job naming scheme), add the convention as a pass that
reads each job's declaration and changes its label or data. You write this in a
small typed program, run as a custom extractor, without forking the built-in;
every job keeps its ID, and the graph is the built-in's. See
[Extending](../../../packages/extractors/github-actions-jobs/README.md#extending).

## What a comparison shows

- **Added, removed, or renamed jobs** highlight jobs that were introduced,
  deleted, or given a new `name`.
- **Ordering changes** show each added or removed `needs` entry as a `precedes`
  edge being added or removed, making it obvious when a job stops waiting for
  tests.
- **Job configuration changes**, such as a new runner, a higher timeout, an
  updated action version, or a matrix that gains or loses values, mark the job
  as modified. A job's steps list each action once per ref, with how many steps
  use it; when `projections explore --sweep` ranks projections, a bump that only
  moves refs, even one that brings an action used at two refs to one, counts as
  [version-only](../../contracts/definitions.md).
- **Trigger changes**, such as a new event or branch filter, mark the trigger as
  modified.

The [`github-actions`](../renderers/github-actions.md) renderer displays the
trigger as a start card above the jobs, each job as a card with its runner,
timeout, and actions, and each matrix as a grid of runs—so matrix changes show
up as rows or columns of runs appearing or disappearing. Its summary bar counts
jobs, needs, triggered jobs, and the runs they start
(`2 jobs · 2 triggered jobs · 7 runs`). Definitions configured with the
[`dag`](../renderers/graph/presentations.md#dag) renderer draw the same
extraction as a plain job graph.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "github-actions-jobs",
  "id": "github-actions-jobs",
  "inputs": {
    "workflowPath": ".github/workflows/ci.yml"
  },
  "presentation": {
    "versionAttributes": [
      "ref",
      "uses",
      "container",
      "image",
      "action"
    ]
  },
  "renderer": "github-actions",
  "title": "GitHub Actions jobs"
}
```

<!-- end generated: definition -->

## Limitations

- Extraction captures the declared workflow rather than an evaluated run: `if:`
  conditions, outputs, statuses, and runtime scheduling are not evaluated, and a
  reusable workflow call (`uses:`) appears as a single job without reading the
  jobs inside it, or the environment it deploys to, unless you add your shared
  workflows as a convention (see
  [Extending](#extending-it-with-your-conventions)).
- Only matrix values are substituted into job names and runners; all other
  expressions remain as written.
- Renaming a job key appears as a removal and an addition. To track a known
  rename as a single change, declare it under `correspondence` in your
  definition (for example, `{"job:test-unit": ["job:test"]}`).

## Related

- [`github-actions`](../renderers/github-actions.md) renders this extractor by
  default; [`graph`](../renderers/graph.md)'s `dag` presentation draws it as a
  plain job graph.
- [`command-output`](command-output.md) compares CLI output rather than how a
  pipeline is declared.
- [The default comparator](../comparators/default.md) can order review steps by
  how many downstream jobs depend on each change (`order.by: dependents`).

## How it works

See the
[package README](../../../packages/extractors/github-actions-jobs/README.md) for
what the extractor parses and what validation errors it raises.

## Build your own

Consider writing a custom extractor when the declared job graph is not enough
for your reviews:

- **Another CI or build system**, such as GitLab CI stages, Azure Pipelines,
  Buildkite, Jenkins, or a task graph from Nx, Turborepo, or Bazel.
- **An evaluated pipeline**, inlining reusable workflows or pulling actual
  durations and outcomes from the Actions API.
- **Extra metadata not stated plainly in YAML**, like which jobs deploy, which
  touch secrets, or which environments they target, exposed for a renderer or
  comparator.

Try the simplest path first: add one definition per workflow with its own
`workflowPath`. To change how the workflow is drawn, keep this extractor and
write a custom renderer; to flag risky ordering changes (like a deploy job that
no longer waits on tests), add a comparator file.

**In VS Code**, open the Projections view, choose **+ New Projection…**, and
select **Write a custom extractor, renderer or comparator** › **Custom
extractor** (or **Custom extractor and renderer**). Pick a language to scaffold
the definition and a starter extractor (`extract.mjs`, `extract.py`, or
`extract.go`) under `.github/projections/<id>/`, paired with the built-in graph
renderer. You can also choose **Ask an agent to write it** and describe what you
want to see.

**With the CLI**, scaffold a new extractor while keeping the pipeline renderer:

```sh
projections init <id> --language node --renderer dag
```

Emit `dag/v0` with `job` entities and `precedes` relationships, and the `dag`
renderer will draw it the same way. An extractor is any program that prints an
extraction. Run `projections show -p <id> --trust` while you iterate—an open
projection tab picks up your uncommitted edits ("Your edits") and flags stale
results, and the Testing view runs your projection's checks. Walk through
[Write your first extractor](../../guides/first-extractor.md) to get started,
and check [Extraction schema](../../guides/schemas.md#extraction-schema) for the
output format.
