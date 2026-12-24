# GitHub Actions

This renderer lays out a GitHub Actions workflow the way it runs: what triggers
it, which jobs wait on which, what each job runs on and uses, and every run its
matrix starts. Across a pull request, it shows how the workflow's shape
changes—a job that now waits on another, a trigger that gains a branch, or a
matrix that loses an entire column of runs.

<!-- generated: facts -->

- Name: `github-actions`
- Draws: [`dag/v0`](../../reference/schemas/dag.md)
- Comparison modes: Diff, Side by side; a comparison opens in Diff
- Package: `@githubnext/projections-renderer-github-actions`

<!-- end generated: facts -->

## When to use it

Use this renderer to review changes to a GitHub Actions workflow extracted with
[`github-actions-jobs`](../extractors/github-actions-jobs.md). It handles both
single-job workflows with a large matrix and long pipelines of jobs linked by
`needs`. For any other `dag/v0` extraction, or if you want to see a workflow as
a plain job graph, use [`dag`](graph/presentations.md#dag).

Built-in extractors that use it by default:

<!-- generated: extractors -->

| Built-in extractor                                            | Its default `renderer` |
| ------------------------------------------------------------- | ---------------------- |
| [`github-actions-jobs`](../extractors/github-actions-jobs.md) | `github-actions`       |

<!-- end generated: extractors -->

## What it draws

- **Layout.** The workflow reads left to right, as github.com draws a run: the
  start card on the left, then a column per stage of `needs`, with jobs in the
  same stage stacked in their column and arrows flowing to the right. Where the
  columns don't fit across the stage at a readable size (a narrow stage, a
  phone, or a long chain of jobs), the workflow reads top to bottom instead
  wherever that does fit: the start card at the top, then a row per stage, with
  arrows flowing down. Where neither way fits, it takes the narrower one. A
  stage with many jobs grows downward, and whatever doesn't fit scrolls at a
  readable size rather than shrinking the text. Both sides of a comparison read
  the same way, chosen by its diff.
- **Start card.** Placed first (on the left, or at the top), under the kind word
  "Triggers" (with the `event` icon before it), it names the workflow and lists
  each event that triggers it (`push`, `pull_request`, `schedule`,
  `workflow_dispatch`…) with readable filters: `branches main nightly`,
  `not paths .github .vscode`, `types opened`, a schedule's `cron`, or a
  dispatch's `inputs`. Arrows connect it to every job with no prerequisites.
- **Job cards.** Laid out in columns (or rows) according to `needs`, with an
  arrow from each job to every job that waits on it. Jobs with no ordering
  dependencies are stacked in the column (or row) after the start card. Each
  card shows the job's kind (a job, a matrix job, or a reusable workflow call)
  above its name, with the `job` icon before the word. Below the name, a muted
  line gives the matrix's run count, any non-default policy (`fail-fast off`,
  `at most 2 at once`), and the timeout
  (`6 runs · fail-fast off · times out after 40 min`). The job's facts follow as
  plain text in one list, with a shared column of names and identifiers in
  monospace:
  - **Calls** (the reusable workflow) and **Runs on**.
  - **Steps**: the actions the job uses, with their versions and how many steps
    use each (`actions/setup-dotnet@v5 ×2`), followed by how many steps run a
    command. Shell commands themselves aren't listed.
  - **Every run**: the values shared by every run of the matrix, each key beside
    its value.
  - **Run name**: the naming pattern when a job's name interpolates matrix
    values, with each matrix value shown as a muted placeholder (`Build on os`).
  - **If**, **Environment**, **Container**, and **Services**, when declared.
- **Matrix grid.** Varying dimensions form the grid axes. When `runs-on` is
  `${{ matrix.<key> }}`, the runner's dimension runs down the rows; otherwise,
  the dimension with the most values does. The next dimension runs across the
  columns, and any additional dimensions produce one grid per combination of
  their values. Dimension names appear as words (`os × compiler` in the corner)
  and their values in monospace. Each cell represents one run, showing only a
  small mark or the values its row and column don't already name, with its full
  evaluated name on hover.
  - Combinations removed by `exclude` appear as hatched gaps.
  - Standalone runs added by `include` are listed after the grid.
- **Runtime expressions.** Expressions that can only be evaluated during a run
  stay exactly as written, in muted monospace. A matrix built from `fromJSON`, a
  `needs` output, or an `if:` condition is shown verbatim rather than guessed.

## What a comparison shows

Comparisons open in Diff mode and also support Side by side.

In **Diff** mode, added jobs, needs, events, filters, actions, and runs are
highlighted, while removed ones are struck through or dashed in the removed
color. Dashed means removed and nothing else. A value that changes in place,
such as a timeout or an action's version, reads old → new.

Matrix axes combine the values from both revisions, so adding or removing
dimension values reads as rows, columns, or entire grids appearing or
disappearing. For example, narrowing `dotnet-version: [8.x, 9.x, 10.x]` to
`[10.x]` removes the `8.x` and `9.x` columns, and the run count reads
`18 runs → 6 runs`. Each run is matched by its position in the grid and marked
modified when its name, runner, or other values change. Each column lists its
changed jobs first, at its top (each row at its left), and the diff opens on
them, so a large workflow's changes are in view.

In **Side by side** mode, each pane renders its own revision and tints elements
that differ from the other side whenever the host's change highlighting is on.

The summary bar counts what the picture draws: jobs, needs, and triggered jobs
(the arrows from the start card), plus the runs those jobs start whenever a
matrix results in more than one run per job
(`2 jobs · 2 triggered jobs · 7 runs`).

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

- It draws the declared workflow rather than an actual run: `if:` conditions,
  outputs, and statuses aren't evaluated, and jobs inside a reusable workflow
  aren't drawn.
- A matrix that can only be resolved at run time (`${{ fromJSON(...) }}`), or
  one with more than 256 combinations, is described rather than expanded.
- Very large matrices produce wide cards; zoom out or scroll to see them in
  full.

## Related

- [`github-actions-jobs`](../extractors/github-actions-jobs.md) — the extractor
  that targets this renderer.
- [`graph`](graph.md) — its `dag` presentation draws the same extraction as a
  plain job graph.

## How it works

See the [package README](../../../packages/renderers/github-actions/README.md)
for details on the view and how it's tested.

## Build your own

Build a custom renderer when a job graph isn't the view you need—for example, a
timeline of a workflow's actual run durations or a table of every run across
several workflows. Start from the
[minimal template](../../../examples/renderers/minimal/README.md) or follow
[develop a renderer](../../guides/develop-a-renderer.md) with the
[renderer kit](../../guides/renderer-kit.md), and declare that it accepts
`dag/v0`.
