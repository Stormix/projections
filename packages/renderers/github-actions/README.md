---
description: "Built-in GitHub Actions renderer: a workflow's triggers, its jobs and their needs, and each matrix as a grid of runs"
---

# GitHub Actions renderer

`@githubnext/projections-renderer-github-actions` renders a GitHub Actions
workflow—or a comparison of two revisions—from the `dag/v0` extraction produced
by the [`github-actions-jobs`](../../extractors/github-actions-jobs/README.md)
extractor. It handles the `github-actions` renderer name in definitions and is
built on the [renderer kit](../kit/README.md), arranging the kit's cards and
change regions in its layered graph layout, left to right as github.com draws a
run where that fits the stage across at a readable size, else top to bottom.

## What it shows

- **Layout.** Left to right: the start card on the left, then one column per
  stage of `needs`, with the jobs of a stage stacked in their column and arrows
  flowing right. Where the columns would open past the stage's edge at the text
  floor (a narrow stage, a phone, a long chain), it runs top to bottom wherever
  that fits across instead: a row per stage, arrows flowing down. Where neither
  fits, it takes the narrower way (`src/direction.ts`). Both sides of a
  comparison run the way its diff does: a side measures the diff's cards,
  hidden, before it paints. A stage with many jobs grows downward, and what
  doesn't fit scrolls at the text floor rather than shrinking text. The view
  opens on the first column from the top, or on the top row, centred.
- **Start card.** Shows the workflow's name and lists each trigger event
  (`push`, `pull_request`, `schedule`, `workflow_dispatch`…) alongside readable
  filters (`branches main nightly`, `not paths .github`). Arrows connect it to
  every job that has no prerequisites.
- **Job cards.** Laid out in the order defined by `needs`, so jobs with no
  ordering dependencies are stacked in the column (or row) after the start card.
  Each card shows the job's kind (a job, a matrix job, or a reusable workflow
  call) above its name. Below the name, a muted line gives the matrix's run
  count, any non-default policy (`fail-fast off`, `at most 2 at once`), and the
  timeout. The job's facts follow as plain text in one list with a shared column
  of names: the called reusable workflow, runner, steps (each action used, with
  its version and step count, `actions/setup-dotnet@v5 ×2`, followed by how many
  steps run a command), the values every run shares (a dimension with one value
  among them; with a grid, the values its runs share, titled "Every grid run"
  when a run `include` adds sets one otherwise, which that run names; in a
  comparison, a value every run shared that only some runs still have is shown
  as removed, while one every run now shares that a run already had isn't shown
  as new), the run name pattern when the job's name interpolates matrix values
  (`Build on os`), `if:` condition, `continue-on-error` (`true`, or the
  expression a run evaluates), environment, container, and services (each with
  the image it runs, its ports and the names of the variables it sets, so a new
  image is a change).
- **Matrix grid.** Varying dimensions form the grid axes. The runner's dimension
  runs down the rows, or the dimension with the most values otherwise; the next
  runs across the columns, and any additional dimensions produce one grid per
  combination of their values. If there is only one dimension and it isn't the
  runner, its values run across the top with one row of runs underneath
  (`node 22 24`). Dimension names appear as words and their values in monospace.
  Each cell represents one run, showing only a small mark or the values its row
  and column don't already name, with its evaluated name on hover. Combinations
  removed by `exclude` appear as hatched gaps, and standalone runs added by
  `include` are listed after the grid, wrapping at the width of the job's facts
  so a matrix that lists every run by `include` stays readable.
- **Runtime expressions.** Expressions that can only be evaluated at run time
  stay as written in muted monospace. A matrix built with `fromJSON`, a `needs`
  output, or an `if:` condition is shown verbatim rather than guessed.
- **Summary bar.** Counts what the picture draws in the host's summary bar:
  jobs, needs, and triggered jobs (the arrows from the start card), plus the
  runs those jobs start whenever a matrix results in more than one run per job
  (`2 jobs · 2 triggered jobs · 7 runs`).

## Comparisons

Supports Diff (the default) and Side by side. In Diff mode, added jobs, needs,
events, filters, actions, and runs are highlighted, while removed ones are
struck through or dashed in the removed color. Dashed means removed and nothing
else. An event that arrives or leaves takes its filters with it: they're drawn
in the event's color, struck through when it leaves, with the sign on the event
alone. A value that changes in place reads old → new. Matrix axes combine the
values from both revisions, so adding or removing dimension values reads as
rows, columns, or grids appearing or disappearing, with each run matched by its
position in the grid (`18 runs → 6 runs`). In a comparison, each column of jobs
lists its changed jobs first, at its top (a row at its left), and the diff opens
on them, so a large workflow's changes are in view rather than past its edge. In
Side by side mode, each pane renders its own revision and tints what differs
from the other side when the host's change highlighting is on.

Comparisons open on the Changes scope: only the changed jobs, the jobs at either
end of a changed need, and the trigger of a changed start are laid out, so
adding one job to a large CI file draws that job and what its new needs connect
rather than every job. A shown job whose other needs are left out counts them
under its facts (`+ 9 more needs, jobs not shown`); All draws the whole
workflow, and the CLI's PNG of a comparison uses the scope.

## Development

```sh
npm run tools -- build packages/renderers/github-actions
npm run tools -- test packages/renderers/github-actions                                   # grid, model, cards and summary
npm run tools -- test packages/renderers/github-actions --browser chromium-desktop        # layout and diff in the real frame
```

[`scenarios.json`](scenarios.json) defines the gallery scenarios from the
extractor's fixtures: a build matrix narrowed to one runtime, a release pipeline
that adds a signing job (a long chain, top to bottom on a desktop stage), a
short delivery workflow that updates its Node.js test versions and adds a deploy
job (left to right on a wide stage, top to bottom on a narrow one), that
workflow added and removed (a side without it says so), a single revision of a
build-and-test workflow, a release matrix listed by `include`, ten parallel jobs
stacked in one column, a 22-job workflow that fits a desktop stage across and
scrolls down, and a checkout update beside an experimental run.
