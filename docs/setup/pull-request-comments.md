# Pull request comments

To show reviewers what a pull request changes on the pull request itself, add a
second workflow that runs when the one with the Projections step completes. It
calls the pull request workflow,
`githubnext/projections/.github/workflows/pull-request.yml`, pinned at the same
version as the step:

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
      pull-requests: write # comment
```

The comment says what each projection the pull request changes and links the
comparison artifact, which holds the images. A comparison's notices, such as
"The extractor's configuration changed (`rewrite.yml`)", lead its projection's
changes, in the CLI's words. Nothing in this workflow writes to the repository.
To show the images in the comment itself, add the
[images step](#images-in-the-comment). For an interactive view on the pull
request that needs no storage in Git, use
[pull request artifacts](pull-request-artifacts.md).

**Already calling it?** Earlier versions of this page showed the job with
`if: github.event.workflow_run.event == 'pull_request'` and a concurrency group
keyed by branch alone. Remove that condition, so base branch runs reach it too,
and use the concurrency group above, so one base commit's run doesn't cancel
another's.

When a pull request's run completes, it compares the pull request's newest run
that uploaded an artifact: usually that run, but runs finish in any order. When
a push run of a base branch completes, it compares each open pull request into
that branch with a run at its head that may have merged into that commit (one
made while the branch was at it), or whose merge commit, as GitHub has it now,
merges into it. So a pull request synced just after a merge, while the base
branch's run was still going, is compared as soon as that run finishes, even if
the branch has moved on again since. A run is never compared with a different
ancestor than the one it merged into. A first `plan` job (`actions: read`,
`contents: read`, `pull-requests: read`) picks the runs from the event and
GitHub's API alone, at most 20 for one base branch run: first those that may be
waiting on that commit's projections, then those it would only tell are out of
date, each the most recently updated first. Past 20 waiting on one commit, the
rest are compared on their next run, and until then their comment may show an
older comparison. Each comparison then runs two jobs, each with only the
permissions it needs:

1. **compare** (`actions: read`, `pull-requests: read`, plus `contents: read`
   for the workflow's merge-parent checks, stacked trees and legacy comparators)
   finds the pull request run's artifact (its merge commit) and the base
   branch's push run's artifact for the commit that merge commit merges into (in
   a stack, the run of the pull request below, as described below), checks each
   manifest against the run, repository and commits GitHub reports, and skips a
   run the pull request has moved on from. It compares each projection's saved
   extractions with
   `projections compare --before-extraction … --after-extraction …`, using the
   newer of the two CLI releases that produced them, and draws each changed
   projection light and dark, in the browser's sandbox. It draws with the
   repository's custom renderer as the base branch's push run packaged it in its
   artifact, when that run had `trust: true`, and with the built-in renderer for
   the schema otherwise; the comment names the renderer that drew ("Drawn by
   this repository's renderer, Service map, as merged at `abc1234`"), and says
   when the pull request changes or adds a renderer, which draws once it's
   merged. Nothing from the pull request's run draws, a fork's included, and
   `custom-renderers: false` always draws with the built-in renderers. A CLI
   release from before custom renderers in pull requests, which compare uses
   when no newer release projected either side, draws with the built-in renderer
   too, and the comment says so. When neither side's CLI is a release (a
   development build, say), compare installs the latest release, never one older
   than the workflow's own version; `allow-previous-release: true` accepts the
   version just before it while the workflow's own release isn't published yet,
   as between a version bump and its release. Only its first step gets the
   token.
2. **comment** (`pull-requests: write`, `actions: read` to read the compared
   run, and `contents: read` to load the workflow's own actions) creates or
   updates the one sticky comment, linking the comparison artifact, or deletes
   it when every projection was compared and none changed. A projection neither
   side produced isn't compared and doesn't keep the comment. If an extraction
   is unavailable at the base or was not produced at the head, the comment stays
   visible and identifies the missing side.

So the workflow that runs the Action must run on `push` to the base branch as
well as on `pull_request`, as [the step](ci.md#the-step) does. When the base
branch's run hasn't projected its commit yet, the comment says so and never
extracts it; it updates when that run finishes. If the base branch moves on
again before then, the comment says the comparison is out of date: push to the
pull request or re-run its workflow to compare it with the current base.

**Which comparison the comment shows.** Several runs compare one pull request
(its own runs and their re-runs, and the base branch's runs), and they finish in
any order. The comment always shows the best of their comparisons, in one order:

1. a comparison of the pull request's current head;
2. then one with the newer base;
3. then the more complete one: every projection compared, then some (in a stack,
   as described below), then none, while it waits for the base. A projection
   missing at the base or the head doesn't make a comparison less complete: a
   newer run can miss one an older run had, and its comparison still decides;
4. then the newer pull request run, and its newer attempt;
5. then the one that compared the newer base artifact: of two base branch runs
   for the same commit, the one that uploaded last, whichever run it is;
6. then the one that saw more of the base branch's runs.

A comparison writes the comment only when the comment, which records its own
comparison's rank in a hidden line, doesn't show a better one. When the best
comparison compared every projection and none changed, it deletes the comment (a
projection neither side produced isn't compared and doesn't keep it). A
comparison also leaves the comment alone when GitHub already has something newer
than what it compared, whose own comparison decides: a newer run or attempt of
the pull request that uploaded an artifact, or a base artifact newer than any it
looked at (that base run's completion compares the pull request again, even once
the branch has moved on). That way, a late comparison never brings back a
comment a better one deleted. A comparison that can only say the base branch has
moved on corrects a comment waiting for that base, but never adds one. When an
older run of the pull request finishes after a newer one, its comparison
compares the newer run instead. A new head none of whose runs uploaded an
artifact can't be compared, so the comment stays as the previous head's
comparison left it.

**Stacked pull requests.** In a stack, each pull request above the bottom one
targets the head branch of the pull request below it. That branch gets
`pull_request` runs, never `push` runs. When the base branch has no push run for
the base commit and is the head of exactly one open pull request from this
repository, compare uses that pull request's run of the same workflow instead,
but only when the merge commit it projected has exactly the base commit's files:
the same Git tree, which means the pull request below is up to date with its own
base. The workflow file and the projection definitions are in that tree, so both
runs follow the same definitions. Only the event differs: its ref, commit and
payload, and for some runs its secrets and caches. A job's earlier steps can
depend on those, for example through an `if:` on `github.event_name`, but an
extractor sees none of them unless its definition grants the variable. So
compare uses the run's extraction of a projection only when the extraction
records that it couldn't have differed from a push run's: a built-in extractor
that reads only the revision's files and runs no tool (determinism `pure`), with
the base commit's tree, and no build outputs, prepare steps or granted
variables. Any other projection is listed as not compared, because only a push
run of the base branch can compare it. Of the artifacts that pull request's runs
uploaded, compare takes the newest that compares every projection, else the
newest that compares some. A re-run replaces its run's earlier artifact, so if a
re-run of the pull request below leaves projections uncompared that its first
attempt compared, comparisons from then on are partial, and the comment lists
those projections as not compared, even when an earlier complete comparison had
found no change and removed it. The comment names the pull request whose run
supplied the base. So projections that read only the repository's files no
longer need the workflow to run on `push` to every branch. The rest are listed
as not compared until the stack below merges, unless you keep a
`push: branches: ['**']` trigger for them, which runs the Projections job a
second time on every push to a pull request branch.

If the trees differ, the comment keeps waiting and names the pull request below:
rebase the stack (or update that pull request with its base), then push to this
pull request or re-run its workflow. That pull request's run, when it completes,
also compares the pull requests stacked on it that are waiting on its artifact.
A fork's run is never taken as another pull request's base. Neither is any run
when more than one open pull request has the base branch as its head. A push run
of the base branch, when there is one, always comes first.

**Interactive viewers.** With `html: true` (an input of the workflow and of the
compare command), compare also exports each projection the pull request changes
as a self-contained HTML viewer, `<id>.html`, drawn with the same renderer as
the images and needing no server or network. It uploads them together as the
`<comparison-artifact-name>-html` artifact (the workflow's is
`projections-comparison-<run ID>-html`; an unarchived artifact holds a single
file, so they're in one archive), and lists them in its `html` output. The
workflow's comment links that artifact (**Open the viewers**); arranging the
jobs yourself, pass compare's `html-artifact-url` output to the comment
command's input of the same name. The workflow passes `html` and
`html-artifact-url` on as outputs (when a base branch run's completion compares
several pull requests, one comparison's), and compare's `cli-path` output names
the CLI it installed, for later steps of its job.

**Animated comparisons.** With `apng: true` (an input of the workflow and of the
compare command), compare also records each projection the pull request changes
as the viewer plays it, from before to after and back, as a looping animated
PNG, light and dark (`<id>.<theme>.animated.png`), with the same renderer,
sandbox and `max-width` as the still images. They go where the stills go: into
the comparison directory and artifact, listed in `comparison.json` (each
projection's `animations`, `[{theme, path, sha256}]`, like its `images`) and in
`snapshots.json` (marked `animated: true`), so the
[images step](#images-in-the-comment) commits them beside the stills and its
`images` output maps their names to their URLs. The comment shows the animation
in place of the still image, with a **Still image** link under it: one image a
projection keeps the comment short, and a reader that doesn't play animated
PNGs, such as an email client, shows the first frame, the before side. A reader
who asks for reduced motion sees the light still image in place of the
animation, whatever their theme. A projection drawn at the head alone (new, or
redefined) doesn't play, so it stays still. It's off by default because it costs
time: the CLI opens the comparison once, steps it through the playback at 12
frames a second, then records it again in the other theme on the same page, so
each frame costs a repaint and a capture. compare records once every
projection's stills are drawn, and the changed projections share 15 minutes of
recording: each gets an equal share of what is left, and time one doesn't use
goes to those after it, so the job finishes with its stills well within its
30-minute timeout. A projection that runs out of its share, or one that starts
once the 15 minutes are spent, stays still, with a note. The files are small,
since each frame after the first holds only what changed: that example's are 79
KB and 76 KB, and a 22-job CI graph's 136 frames are 266 KB, though a very wide
diagram's can be several MB. An animation over the 10 MB publish commits of one
image, or past the 100 MB it commits at once, stays in the artifact, and the
comment shows that projection still, saying why. It needs Projections 0.7.0 or
later: with an older CLI, the comment notes it wasn't animated.

**In the Artifacts tab.** With `pr-artifacts: true`, the workflow also publishes
each projection the pull request changes as a
[pull request artifact](pull-request-artifacts.md), an interactive viewer in the
pull request's **Artifacts** tab, and the comment links each one. The comment
stays as it is.

**Image width.** Each image hugs what it draws, up to the CLI's limit of 4000
CSS pixels. `max-width` (an input of the workflow and of the compare command)
caps it, in CSS pixels, scaling wider content down to fit; the workflow's
default, 0, and compare's, empty, hug the content. GitHub shows a comment's
images at the comment column's width anyway, so lowering it mainly changes the
full-size image you get when you click one.

To arrange the jobs yourself, use the commands directly, for example
`githubnext/projections/compare@v0` in a job with `actions: read`,
`pull-requests: read` for the current merge, and `contents: read`, which a
private repository needs to read the merge commit it compares, the current one
included, and every repository needs for v0/v1 custom comparators. Then use
`githubnext/projections/comment@v0` in a job with `pull-requests: write` and
`actions: read`, which it needs outside `workflow_run` to read the compared run,
and always to tell whether a newer comparison has decided: without it, the
comment step warns, and a comparison that comments late may bring back a comment
a better one deleted. Each binds the pull request an artifact names to the one
GitHub associates with the run, and refuses anything ambiguous.

The commands' inputs and outputs are in the
[GitHub Action reference](../reference/github-action.md#compare).

To post a Mermaid diagram instead of images, or beside them, draw the compare
command's comparisons with a script of your own:
[Draw a comparison as Mermaid](../guides/mermaid.md#on-pull-requests) has one,
and a workflow that posts it.

## Images in the comment

The comment links the comparison artifact, so a reader downloads it to see the
images. To show them in the comment, add the images step, the
`pull-request-images.yml` workflow, as a second job of the same workflow. It is
the only part that needs `contents: write`. It commits the images to a dedicated
branch in your repository, and that has a lasting cost, so read this first.

**What the branch costs.** The images go to a branch of their own, by default
`projections-snapshots`, under `pull/<number>/compare/`. The branch only grows:
nothing prunes it, and every image of every pull request stays in its history.
Every ordinary full clone of the repository downloads that history, so every
clone downloads every image from every pull request, forever, and more with each
one. A clone of one branch, such as CI's default checkout (`actions/checkout`
fetches one commit) or `git clone --single-branch`, doesn't download it, and
neither does a fork created with the default of copying only the default branch.
You can't take the cost back later without breaking the comments: each comment
links its images at the commit that holds them, so deleting or rewriting the
branch breaks the images in every past comment. If that cost is too high, use
[pull request artifacts](pull-request-artifacts.md): an interactive view in each
pull request's **Artifacts** tab, which stores nothing in Git.

To accept it, add the `images` job:

```yaml
jobs:
  pull-request:
    uses: githubnext/projections/.github/workflows/pull-request.yml@v0
    permissions:
      actions: read
      contents: read
      pull-requests: write
  images:
    needs: pull-request
    if: ${{ !cancelled() }}
    uses: githubnext/projections/.github/workflows/pull-request-images.yml@v0
    permissions:
      actions: read # the compared runs
      contents: write # the images, on projections-snapshots
      pull-requests: write # the comment
```

Its `branch` input names another branch. The comment goes out first, linking the
artifact, and gains its images when the images step finishes, shortly after. For
each comparison in the run whose comment shows images, the step commits them
with the publish command, then shows that comment again with the images. It
waits in the same queue as the comment jobs for that pull request, and it only
changes a comment its own comparison wrote: if a newer run has commented since,
or the comment was deleted, it leaves it as it is. Like the pull request
workflow, it runs from the default branch with the base repository's token, a
fork's pull requests included, and commits only the images its own run's compare
job drew.

**Upgrading from 0.9 or earlier.** The pull request workflow used to commit the
images itself, to the branch its `snapshots-branch` input named. It no longer
does: `snapshots-branch` is ignored (a run that sets it warns), and the comment
links the comparison artifact. To keep images in the comment, add the `images`
job above, with `branch` set to the branch you used, and remove
`snapshots-branch`. The pull request workflow then needs only `contents: read`.
