# Pull request artifacts

A pull request artifact is a Markdown or HTML document attached to a pull
request. GitHub lists a pull request's artifacts in its **Artifacts** tab, so
reports, diagrams and other evidence for reviewers stay together instead of
spreading across comments. Artifacts are new: GitHub's
[pull request artifacts reference](https://docs.github.com/en/pull-requests/reference/pull-request-artifacts)
explains them and the ways to publish one.

Pull request artifacts are in public preview. A reader sees the **Artifacts**
tab only after turning on the preview for their own account: in the upper-right
corner of any page, click your profile picture, then **Feature preview**, then
**Pull Request Artifacts** and **Enable**.

Projections can publish each projection a pull request changes as an artifact:
an interactive viewer of what changed, in the **Artifacts** tab, as well as the
[pull request comment](pull-request-comments.md). It's off by default. Turned
on, the comment stays as it is, so a reviewer who hasn't turned on the preview
sees what they saw before.

Pull request artifacts need no storage in Git: GitHub keeps them with the pull
request. They are the way to show what changed on the pull request without the
[images step](pull-request-comments.md#images-in-the-comment), which commits
every image to a branch that every full clone of the repository downloads.

## What a reader sees

Each projection the pull request changes gets one artifact, named after the
projection's title: `API routes projection`, say. The comment links each one
under its projection: **Open in the Artifacts tab** to explore it interactively.

GitHub's artifact names allow only letters, numbers, spaces, `.`, `-` and `_`,
so any other character in a title becomes a space, and so does a `-`, which in a
name only ever comes before an ID. A title that already ends with "projection"
isn't given a second one. A projection without a title is named after its ID
(`api-routes projection`). When two projections' titles give the same name, each
adds its ID: `Code breakdown projection - self-code-breakdown`. So does a
projection whose name another one had before the pull request renamed it, so it
never replaces that one's artifact. A name over GitHub's 231-character limit has
its title shortened.

The artifact is the Projections viewer, in GitHub's look, light or dark with the
reader's system, with the selected item's details docked beside the view. It's
drawn with the same renderer as the comment's images: the repository's custom
renderer as the base branch's push run packaged it, when that run had
`trust: true`, and the built-in renderer for the schema otherwise. Its Renderer
menu names the renderer that drew and switches to the built-in one, and **About
this projection** says a custom one is this repository's renderer as merged on
the base branch, and at which commit. It shows "Loading projection…" over the
whole view, toolbar included, from its first paint, before any of its scripts
run, until the view has drawn, then fades once into the drawn view, which
nothing moves. If the page can't start, the indicator says why. Where the page's
scripts can't run, the list of changes shows instead.

The page presents the comparison as the workflow saved it, made with the
projection's own comparator: the default one, a built-in one or its comparator
file. It carries no comparator and compares nothing again in the browser, so it
shows exactly what the comment reports. It checks the comparison against both
sides' extractions, and refuses one that names another comparator than the
projection's definition does. **About this projection** names that comparator
and says the comparison was made when the page was, never in the reader's
browser (see the [design decision](../design/pull-request-artifact-pages.md)).
When the pull request changes a projection's definition, the page shows the head
alone, as the comment does.

Each artifact is tied to the head commit it compares, so readers can tell which
version of the pull request it describes. As the pull request changes, each run
updates the artifacts. Once a projection stops changing, its artifact is
removed.

A reader who sees an artifact in **Code** rather than **Preview** sees the
page's source, which opens on a comment: the Projections mark, drawn in `#` and
spaces, then what the file is and the projection and commits it compares, the
comparison in brief (its counts, then a few of the removed, added and modified
items by name, version and kind, with how many more), a line saying to switch to
**Preview** for the viewer, and that it makes no network requests. To leave the
mark out and keep only the words, give the pull request workflow (or the compare
command) `pr-artifact-art: false`; on the command line, `--no-pr-artifact-art`
does the same for `--pr-artifact`.

## Turn it on

Start from the workflow in [Pull request comments](pull-request-comments.md) and
give the pull request workflow `pr-artifacts: true`:

```yaml
# .github/workflows/projections-pull-request.yml
name: Projections pull request
on:
  workflow_run:
    workflows: [Projections] # the name of the workflow that runs the Action
    types: [completed]
concurrency:
  # A pull request's newer run supersedes its older one; each base branch commit's run is compared on its own.
  group: projections-pull-request-${{ github.event.workflow_run.event == 'push' && github.event.workflow_run.head_sha || format('{0}-{1}', github.event.workflow_run.head_repository.full_name, github.event.workflow_run.head_branch) }}
  cancel-in-progress: ${{ github.event.workflow_run.event == 'pull_request' }}
permissions: {}
jobs:
  pull-request:
    uses: githubnext/projections/.github/workflows/pull-request.yml@v0
    permissions:
      actions: read # compare: the runs and their artifacts
      contents: read # compare: merge commits; comment: the workflow's own actions
      pull-requests: write # comment and artifacts
    with:
      pr-artifacts: true
```

It needs no permission the comment doesn't already have. The compare job writes
a page for each projection it draws into the comparison, and the comment job
publishes them with the artifact command, which needs only
`pull-requests: write`, before it comments, so the comment links them.

The pages need the CLI's `--pr-artifact`, from Projections 0.8.0. Compare uses
the newer of the two releases that projected the pull request and its base, so
the Action at `@v0` is enough. With an older CLI, compare warns that it couldn't
write the pages, and the comment comes without them.

## Arrange the jobs yourself

Without the pull request workflow, wire the three commands in your own
`workflow_run` workflow:

1. Give the compare command `pr-artifacts: true`.
2. Run the artifact command, `githubnext/projections/artifact@v0`, in a job with
   `pull-requests: write`. It downloads the comparison artifact from the run,
   publishes its pages, and lists what it published in its `artifacts` output.
3. Give that output to the comment command's `pr-artifacts` input, so the
   comment links each artifact.

For example:

```yaml
jobs:
  compare:
    runs-on: ubuntu-latest
    permissions:
      actions: read # the runs and their artifacts
      contents: read # the merge commit, historical merges and v0/v1 custom comparators
      pull-requests: read # the pull request and its current merge
    outputs:
      skip: ${{ steps.compare.outputs.skip }}
      artifact-url: ${{ steps.compare.outputs.artifact-url }}
    steps:
      - id: compare
        uses: githubnext/projections/compare@v0
        with:
          pr-artifacts: true
  comment:
    needs: compare
    if: needs.compare.outputs.skip == 'false'
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    steps:
      - id: artifact
        uses: githubnext/projections/artifact@v0
      - uses: githubnext/projections/comment@v0
        with:
          artifact-url: ${{ needs.compare.outputs.artifact-url }}
          pr-artifacts: ${{ steps.artifact.outputs.artifacts }}
```

Keep compare in a job of its own, without write permissions, as here: only the
job that publishes needs `pull-requests: write`. Compare reads commits
(`contents: read`) to find the commit the merge commit it compares merges into,
the current one included, and to read a v0/v1 custom comparator; without it, a
private repository's pull requests aren't compared. The artifact command also
needs `actions: read` when the run it compared isn't the one that triggered the
workflow (a base branch run's completion, say), to read that run, as the comment
command does.

The artifact command only updates and removes artifacts that its `creator`
published (by default `github-actions[bot]`, the workflow's own token) and whose
names it gives the projections in the comparison: from each one's title on the
pull request or on its base branch, so renaming a projection replaces its
artifact rather than leaving the old one behind. When more than one Projections
workflow publishes to the same pull requests, give each but one a `suffix` of
its own (`suffix: for docs` names an artifact
`Code breakdown projection for docs`), so their projections' names can't meet. A
suffix can't contain `-` or the word "projection", which would let one
workflow's names match another's. Each input is in the
[GitHub Action reference](../reference/github-action.md#artifact).

Artifacts used to be named `projections.<id>`. On a pull request that has them,
each run removes the command's own old artifact for a projection once it
publishes that projection under its new name, or once the projection stops
changing. The deprecated `prefix` input names those old artifacts, for a
workflow that gave it a prefix of its own.

## What's left out

- **Renderers the base didn't vouch for.** A custom renderer is repository code,
  so the page draws with one only when the base branch's push run packaged it
  with `trust: true`, as the comment's images do; never the pull request's own.
  A page that would be over GitHub's limit with the custom renderer is written
  with the built-in renderer instead, and says so, naming the renderer and its
  size against the limit. The `custom-renderers: false` input always draws with
  the built-in renderers.
- **Large pages.** GitHub takes an artifact of up to 16 MiB, and shows a page
  only once it has all of it. A typical page is 2 to 3 MB, most of it the
  renderer, the viewer and the engine (see
  [Size](../design/pull-request-artifact-pages.md#size)). A page larger than 16
  MiB isn't published, and the compare and artifact commands warn which one; the
  comment still shows that projection's images.
- **Projections the comment doesn't draw.** Pages are written for the
  projections compare draws, at most 20 a comparison, the same ones the comment
  shows.
- **Pull requests that change nothing.** A pull request that changes no
  projection gets no artifacts.

The artifact command decides each projection on its own. It removes a
projection's artifact only when the comparison of the pull request's current
head compared that projection and found it unchanged. A projection that couldn't
be compared (its comparison failed, or either side wasn't extracted), or that
still changes but got no page this time, keeps its artifact, even when the same
run updates or removes others. An artifact named after a title the pull request
had only for a while, neither its base's nor its current one, isn't recognized,
and stays until it's removed by hand. A run the pull request has moved on from,
or one still waiting for its base branch's run, publishes and removes nothing.

## Security

Make the comparison where the pull request's code can't reach it. A pull request
controls its own `pull_request` workflow, a fork's included, so whatever that
run uploads, the pull request chose: a comparison made there could be any HTML
at all, and the artifact command would publish it under the workflow's account.
So run compare in the `workflow_run` workflow, from the default branch, as the
pull request workflow does, and never in the pull request's own run. The pages
are then the CLI's own, made from the pull request's extractions. The pull
request's code (its custom extractors) runs only in its `pull_request` run,
which has no write token.

The artifact command still checks what it reads from the comparison. The
comparison must be of the run that triggered it, at the head the pull request is
still at. Each name is made from its projection's title, which the pull request
can change, with only the characters GitHub allows; whatever the title, the
command updates and removes only artifacts its `creator` published, never a
person's or another account's. Each page must match the SHA-256 the comparison's
index lists and fit GitHub's size limit. GitHub previews each page in a
sandboxed frame with no network access.
