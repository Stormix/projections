# Add Projections to CI

Once you've [adopted](quick-start.md#step-3-adopt-the-useful-ones) the
projections worth keeping, wire them into CI so every pull request and push
projects the commit it built—without anyone needing to run anything locally. All
it takes is one step in your workflow using the Projections GitHub Action. It
writes a summary of what it projected to the workflow run (and optionally posts
a pull request comment) and uploads the extractions as an artifact. CI only
produces extractions; you [compare and review them](#reviewing-the-results)
locally, in VS Code or in a hosted view.

Because the best place for that step depends on how your CI is set up, nothing
modifies your workflows automatically. Instead, paste this prompt into your
coding agent—it reads your workflows, suggests where the step belongs, and shows
you the diff before writing anything:

```prompt Copy Add to CI prompt
Add Projections to this repository's CI: run `projections help agents ci` and follow what it prints.
```

In VS Code, clicking **Add to CI…** in the Explore view (or running
**Projections: Add to CI…**) sends the same prompt to your agent or opens this
page. If you'd rather wire it up yourself, read on.

## The step

```yaml
- uses: githubnext/projections@v0
```

Make sure the job's checkout doesn't persist credentials:

```yaml
- uses: actions/checkout@v6
  with:
    persist-credentials: false # extractors never see the token
```

Here's why each setting matters:

- **The commit the job checked out** is what the step projects, on pushes and
  pull requests alike: on a pull request that's GitHub's merge commit
  (`refs/pull/<number>/merge`), the same commit your build and tests ran on. It
  reads what's on disk and runs no Git commands of its own, so the default
  shallow checkout is enough. It never compares: the
  [consumers of its extractions](#reviewing-the-results) do.
- **`persist-credentials: false`** keeps the token out of `.git/config` so no
  repository code running in the job can read it. This is required when using
  [`trust: true`](#trust), which runs code from the pull request. Without trust,
  the Action doesn't execute repository code, so it adds no new exposure beyond
  your existing steps.
- **Events:** the Action runs on `pull_request` and `push`. Any other event
  (`merge_group`, `workflow_dispatch`, `schedule`, `release`) fails the step,
  and `pull_request_target` is rejected outright because it would run pull
  request code with the base repository's secrets. Run it on pushes to your
  default branch as well as pull requests, so the commits pull requests merge
  into have their own extractions to be compared with.
- **Permissions:** `contents: read` is all you need, since uploading an artifact
  requires no extra permission. See [Permissions](#permissions) if you turn on
  features that write back to the repository or pull request.

The Action automatically runs every projection defined in your repository, so
adopting more projections later requires no CI changes.

To run the same CLI in a later step of the job, use the step's `cli-path`
output: see
[Running the Action's CLI](action-cli.md#running-it-in-a-later-step).

## The commands

The Action is a set of commands, each its own action in this repository, like
`actions/cache/restore` and `actions/cache/save`. Each runs in a job with only
the permissions it needs:

| `uses:`                             | Command | What it does                                                                                                                                                                           | Permissions                                                                                                           |
| ----------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `githubnext/projections@v0`         | project | Projects the commit the job checked out, and only that commit, and uploads the artifact (plus, optionally, its attestation, SARIF, snapshots and the job summary). Reads no other ref. | `contents: read`                                                                                                      |
| `githubnext/projections/publish@v0` | publish | Commits the snapshots a run rendered: [Publishing snapshots](#publishing-snapshots).                                                                                                   | `contents: write`                                                                                                     |
| `githubnext/projections/compare@v0` | compare | Compares a pull request run's artifact with the base branch's and draws what changed. Never extracts or touches Git.                                                                   | `actions: read`, `pull-requests: read`, `contents: read` (in a private repository, and for legacy custom comparators) |
| `githubnext/projections/comment@v0` | comment | Keeps one pull request comment with the comparison.                                                                                                                                    | `pull-requests: write`                                                                                                |

Most repositories need only the project step, and, for pull request comments,
[the pull request workflow](#pull-request-comments), which wires compare,
publish and comment together in one `uses:` line. Their inputs and outputs are
in the [GitHub Action reference](../reference/github-action.md).

## Where it goes

Build, test, lint, project: projecting is one more thing CI does to the commit
it checked out, and it works best the way a linter does, after the steps that
build and test that commit. It can use whatever they produced, including the
files a definition declares as
[build output](../runner/execution.md#build-outputs), such as exported reports
or indexes that Git ignores.

In most repositories, **adding the step to the job that already builds your
code** is the best fit. If you have a single CI workflow that installs
dependencies, builds, tests, and lints, your toolchains and packages are already
in place there—a separate workflow would repeat that expensive setup. Drop the
step in after install, build and test, update that job's checkout as shown
above, and guard the step if the workflow also triggers on other events:

```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
  merge_group:
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false # added for Projections
      - uses: actions/setup-node@v6
        with:
          node-version-file: .node-version
          cache: npm
      - run: npm ci
      - run: npm run build
      - run: npm test
      - run: npm run lint
      - uses: githubnext/projections@v0 # added: after build and test
        if: ${{ !cancelled() && (github.event_name == 'pull_request' || github.event_name == 'push') }}
```

A few things to keep in mind when adding it to an existing job:

- **When a test fails:** a failing step skips everything after it, so combine
  your event guard with `!cancelled()`, as above, to report projections whether
  or not the tests passed. If the build itself fails, its own step already fails
  the job; projections whose declared build output it didn't write are reported
  as [not produced](#not-produced), and extractors that need its other output
  fail, each reported on its own.
- **Steps that produce what a projection reads:** put them before the
  Projections step. The Action extracts the checked-out commit in place, on
  pushes and pull requests alike, so a projection reads the files its definition
  declares as build output from the job's working tree. When such a step is
  skipped, by an `if:` condition say, its projections are reported as
  [not produced](#not-produced) rather than failed.
- **Steps that modify tracked files:** the Action extracts the checked-out
  commit in place, reusing your installed dependencies and build artifacts as
  long as tracked files haven't been altered (untracked and ignored files like
  `node_modules` and `dist` are fine). Place it ahead of any step that rewrites
  tracked files, such as an auto-formatter or version bumper.
- **Steps that push:** setting `persist-credentials: false` will break any step
  that commits or pushes using the checkout's saved credentials. The cleanest
  fix is to pass a token directly to that step (for example, pushing with
  `git push` to `https://x-access-token:${{ github.token }}@github.com/…`, or
  passing a `token` input to an action). If the job doesn't need
  [trust](#trust), you can leave checkout credentials enabled; otherwise, move
  Projections into its own job.
- **Matrix jobs:** running the step in every matrix cell causes each one to
  upload an artifact with the same name, which fails. Restrict it to a single
  cell (for example, `if: matrix.os == 'ubuntu-latest' && matrix.node == 24`) or
  run it in a non-matrix job.
- **Multiple workflows:** pick the job whose environment matches what your
  extractors need. Run `projections list` to see which projections execute
  repository code (and therefore need [trust](#trust)), and `projections doctor`
  to see the toolchains and declared prepare steps they use. File-only
  extractors need no toolchain setup at all, so they work in any job or in their
  own workflow.
- **Monorepo projects:** for a project living in a subdirectory, set
  `working-directory` to that path inside the job that builds it.

If no existing job sets up what your extractors need, if every projection only
reads files, or if your build job can't accommodate the step (for instance, it
pushes and requires trust), give Projections **a workflow of its own** at
`.github/workflows/projections.yml`:

```yaml
name: Projections
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  projections:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false # extractors never see the token
      - uses: githubnext/projections@v0
```

Adjust the default branch, runner (`runs-on`), and path filters to match your
repo. If any projection needs your toolchain, add the required setup and install
steps ahead of the Projections step, or declare them as
[prepare steps](../runner/environments.md) in
`.github/projections/environment.json`.

A `paths` filter on `pull_request` decides whether a pull request's merge commit
has an extraction at all. GitHub starts no run when none of the pull request's
changed files match (it looks at the whole pull request, not the latest push),
so CI has nothing of that commit to compare, and
[`projections compare --remote`](#when-ci-hasnt-projected-a-side) says no run of
the workflow ran for it. A projection that reads only the commit's files is then
extracted locally instead. A projection that reads [build output](#not-produced)
can't be, so a pull request the filter skips has no comparison for it: leave
`pull_request` unfiltered in the workflow that produces that output if every
pull request should be comparable.

## What it projects

The Action projects one commit: the one the job checked out. On a push that's
the pushed commit; on a pull request it's GitHub's merge commit
(`refs/pull/<number>/merge`), the pull request applied to its base branch, which
is what your build and tests ran on. It runs `projections show --all <commit>`,
with `GITHUB_SHA` naming the commit, and passes `--in-place`, so every
projection is extracted on the checkout with everything the job set up: the
dependencies it installed and the build output it produced (including the files
a definition declares as [build output](../runner/execution.md#build-outputs)),
as long as tracked files are unmodified.

The step is pure: its outcome depends only on its own commit. It reads what's on
disk, extracts nothing but that commit, runs no Git commands of its own, never
looks up other runs or their artifacts and reaches the network only to install
the CLI, so rerunning it gives the same result whether or not any other run has
finished. It uploads one document per projection along with a
`projections.artifact.json` manifest as an Actions artifact named `projections`
(see the [artifact contract](../contracts/saved-documents.md#ci-artifacts)). The
summary lists each projection of that commit with its status and verification,
and gives the commands that [compare it](#comparing-a-pull-request) with
`projections compare --remote`.

Before running anything, the Action downloads the matching CLI binary for the
runner's OS and architecture from GitHub Releases and verifies its `.sha256`
digest and its attestation, with no token
([where the CLI comes from](action-cli.md#where-it-comes-from)). By default, it
installs the Action's version: `@v0.7.0` installs v0.7.0, and `@v0` the release
`v0` points to. A commit SHA, branch, or `@latest` installs the latest release.

<!-- prettier-ignore -->
| Input | Default | Meaning |
|---|---|---|
| `trust` | `false` | Pass `--trust`, so extractors that run repository code run. See below. |
| `summary` | `true` | Write what was projected, each projection's status and its verification results to the job summary. |
| `retention-days` | repository default | How long GitHub keeps the artifact. |
| `artifact-profile` | none | A JSON file of the limits a destination of the artifact accepts (an [artifact profile](../contracts/saved-documents.md#limits-and-profiles)). The artifact is checked against it before it's uploaded, and the step fails, naming what exceeds which limit, rather than publish one that destination would reject. |
| `attest` | `false` | Attest the artifact's manifest with [GitHub artifact attestations](#attesting-the-artifact). Needs `id-token: write` and `attestations: write`. |
| `fail-on-error` | `false` | Fail the job when a projection fails (`error`). By default failures are reported per projection, in the summary and as annotations, and the job succeeds. A projection that's [not produced](#not-produced) never fails the job. |
| `enforce` | `true` | Fail the job when a projection's [structural rules](../guides/structural-verification.md#enforce-it-in-ci) fail. Each verification is in the artifact with its extraction, and its violations are annotations either way (or code scanning alerts, with `sarif`). |
| `sarif` | `false` | Upload the structural verification to [code scanning](../guides/structural-verification.md#sarif-and-code-scanning) instead of annotating its violations. Needs `security-events: write`, and in a private repository `actions: read` and GitHub Code Security. Skipped from forks' pull requests. |
| `snapshots` | none | Projection IDs to render as PNG [snapshots](#snapshots), light and dark. |
| `max-width` | none | The most each snapshot's width is, in CSS pixels; wider content is scaled down to fit. By default each image hugs its content, up to the CLI's 4000. GitHub shows images in a comment or summary at its column's width anyway, so lowering it mainly changes the full-size image you get on click. |
| `version` | the Action's version | A CLI release such as `v0.7.0`, a major version such as `v0` (on an Action at that tag), or `latest`, which trusts github.com's redirect to pick the version (never older than the Action's own): pin an exact tag for rollback resistance. |
| `build-from-source` | `false` | Build the CLI from the Action's source instead (needs Rust), for testing unreleased versions. |
| `cli-path` | none | A CLI an earlier step installed and verified, which the Action neither downloads nor verifies: for GitHub Enterprise Server syncing actions with actions-sync (no release assets), or a runner that can't reach github.com's release assets or Sigstore ([more](action-cli.md#a-cli-the-action-doesnt-install)). |
| `working-directory`, `artifact-name`, `hosted-url`, `token` | | Less common settings, documented in `action.yml`. |

### Not produced

A definition can declare files that an earlier step builds, such as exported
reports, as [build output](../runner/execution.md#build-outputs)
(`execution.buildOutputs`). When they aren't in the checkout because nothing in
this job produced them (an OpenRewrite recipe step that was skipped, for
example), the projection is reported as _Not produced_ with the reason
(`BUILD_OUTPUTS_UNAVAILABLE`, naming the globs), gets a warning annotation, and
is recorded in the manifest as `not-produced` with that diagnostic.

Whether build output exists is decided by the job's earlier steps: a skipped or
conditional step is a legitimate state, and a build that broke has already
failed its own step. So a projection that isn't produced never fails the step
and doesn't count toward `fail-on-error`, which counts only projections whose
extractors failed (`error`). The Action's `not-produced` output gives the count,
and consumers of the artifact see the status in its manifest, so
[`projections compare --remote`](#when-ci-hasnt-projected-a-side) says that side
wasn't produced.

## Permissions

On its own, the step only needs `contents: read`—uploading an artifact needs no
extra permission. Commenting on pull requests is
[the pull request workflow's](#pull-request-comments) job, and committing
snapshots the [publish command's](#publishing-snapshots), each in a job of its
own with only the permission it needs (see [The commands](#the-commands)). When
editing an existing workflow, scope `permissions:` to that specific job rather
than the entire workflow. If you enable `trust: true`, keep the job restricted
to read-only permissions and no secrets (see [Trust](#trust)).

### Attesting the artifact

Turning on `attest: true` uses `actions/attest` to attest
`projections.artifact.json`, which records the SHA-256 of every document in the
artifact. Anyone downloading that artifact can then authenticate it: running
`projections show <commit> --remote --artifact DIR` verifies the manifest with
`gh attestation verify` and treats it as the commit's official extraction only
if the attestation points to a run of this repository's Projections workflow on
a push or an in-repo pull request. Without an attestation, an imported directory
is still reusable, just labelled imported.

Attestation requires `id-token: write` and `attestations: write` on the job, and
the repository must have artifact attestations available (all public
repositories, or private repositories on GitHub Enterprise Cloud). Fork pull
requests skip attestation because they don't receive an `id-token` and aren't
the repository's own CI output.

## Snapshots

Passing `snapshots` tells the Action to render the listed projections into light
and dark PNG images using the real renderer via
[`projections show --png`](../runner/images.md) and the runner's installed
Chrome (GitHub-hosted runners include Chrome; set `browser` if yours doesn't).
It renders straight from the documents it just collected without re-running
extractors, and the render step receives no token.

Snapshots show the commit the step projected, and only that commit:
`<id>.light.png` and `<id>.dark.png`, for the pushed commit or a pull request's
merge commit. The images and a `snapshots.json` index are uploaded in a separate
`projections-snapshots` artifact so the `projections` artifact matches its
manifest exactly. Snapshot failures are logged as warnings and never fail the
job. Because a custom renderer is repository code, snapshots only use it when
`trust: true` is set; otherwise they fall back to the built-in renderer for that
schema and log a note.

A job that runs as root, such as one in a `container:`, can't start Chrome with
its sandbox on. Set `browser-no-sandbox: true` there to turn the sandbox off;
the log then carries a warning saying so. This is a security trade-off: a custom
renderer the snapshots draw with (with `trust: true`) then runs without the
browser's process isolation, so a renderer that exploits a browser bug reaches
the job's container as root. Turn it on only where the container is itself the
isolation. GitHub-hosted runners without a container don't need it.

```yaml
- uses: githubnext/projections@v0
  with:
    snapshots: architecture, files
```

## Publishing snapshots

The step itself never writes to your repository: committing the snapshots is the
job of the **publish** command, `githubnext/projections/publish@v0`, in a job of
its own after the one that projects. It downloads the `projections-snapshots`
artifact of the same run and commits the images through the GitHub API, so it's
the only job that needs `contents: write`:

```yaml
jobs:
  projections:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: githubnext/projections@v0
        with:
          snapshots: architecture, files
  publish:
    needs: projections
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: githubnext/projections/publish@v0
```

**Embedding in a README.** On pushes to the default branch, publish commits any
changed images to `path` (by default `.github/projections/snapshots`), similar
to the original repo-visualizer Action's `should_push`. Unchanged images don't
create empty commits, nothing is pushed if the branch moved in the meantime, and
commits made with `GITHUB_TOKEN` won't trigger recursive workflows. Set `branch`
to commit them to a dedicated branch instead of the default branch. Embed them
with a picture element so they adapt to the reader's theme:

```html
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset=".github/projections/snapshots/files.dark.png"
  />
  <img
    alt="Repository files"
    src=".github/projections/snapshots/files.light.png"
  />
</picture>
```

**A pull request's snapshots.** With `branch` set, publish commits an in-repo
pull request's images under `pull/<number>/` on that dedicated branch (created
automatically if missing, and never your default, base or head branch), and
outputs their commit-pinned URLs as `images`. Readers need read access to the
repository, just as they do for the code. A pull request run from a fork gets a
read-only token, so publish commits nothing for it. Run from a `workflow_run`
event, publish commits only the snapshots of the one pull request GitHub
associates with the triggering run, which needs `pull-requests: read` too. The
branch only grows, every full clone downloads it, and deleting it breaks the
images ([what it costs](pull-request-comments.md#images-in-the-comment)).

Its inputs and outputs are in the
[GitHub Action reference](../reference/github-action.md#publish).

**Migrating from `snapshots-commit` and `snapshots-branch`.** 0.8.0 removed
these inputs, with `snapshots-path`, `snapshots-commit-message` and the
`snapshots-commit` output, and a step that still sets one fails, showing the
publish job that replaces it. Move them to a publish job as above:
`snapshots-path` becomes `path`, `snapshots-commit-message` becomes `message`,
`snapshots-branch` becomes `branch`, and the output becomes publish's `commit`.
Then drop `contents: write` from the job that projects.

## Reviewing the results

CI produces each commit's extractions; whatever reviews them compares saved
extractions, joining the runs that produced each side. Because each run depends
only on its own commit, a consumer can tell whether all the data it needs has
been produced yet, and rerunning a pull request's checks never changes what they
report.

- **In the job summary:** every run reports what it projected (the pushed commit
  or a pull request's merge commit) and lists each projection's status
  (extracted, [not produced](#not-produced) or failed) with its verification
  results. Failed projections show diagnostics and appear as workflow
  annotations. The summary ends with the `projections compare --remote` commands
  that compare the commit.
- **On your machine:** `projections compare --remote` compares CI's extractions
  of two commits, as [Comparing a pull request](#comparing-a-pull-request)
  shows, and says when CI hasn't produced one of them yet.
- **In VS Code:** if you use the VS Code extension, download and unzip the
  `projections` artifact, then open `projections/<id>.json` with **Projections:
  Open Artifact…** (or from the Explorer context menu). It displays the saved
  extraction without executing anything; any provenance (including whether it
  claims to be official) comes from the document itself.
- **In a hosted view:** because the artifact adheres to a
  [documented contract](../contracts/saved-documents.md#ci-artifacts), external
  services can render it too, showing each projection's status from the
  manifest. Set `hosted-url` to that service's origin (for example,
  `https://projections.example`), and both the job summary and pull request
  comment will link straight to its view of the pull request or commit.
  Projections doesn't provide such a service;
  [viewing saved documents outside the CLI](../guides/embedding.md#viewing-saved-documents-outside-the-cli)
  covers what is supported today.
- **On the pull request:** [the pull request workflow](#pull-request-comments)
  compares a pull request run's artifact with its base branch's and keeps one
  comment with images of what changed.
- **As Mermaid:** the comparison is a JSON document, so a short script can draw
  it as a Mermaid diagram for a pull request comment or a README:
  [Draw a comparison as Mermaid](../guides/mermaid.md).
- **Without CI:** [`projections pr <number>`](../runner/pull-requests.md)
  compares a pull request's merge base with its head on your machine, from Git
  objects, without trusting the pull request's code. It's a local tool and
  doesn't read CI's artifacts.

## Comparing a pull request

`projections compare --remote` reuses CI's extractions for both sides: it
downloads each commit's `projections` artifact with `gh` from this repository's
own completed Projections workflow runs and verifies it. A run that failed after
uploading it, because a
[structural rule](../guides/structural-verification.md#enforce-it-in-ci) failed
say, counts too: rules judge the extraction, they don't withhold it (see
[CI artifacts as a source](../runner/caches.md#ci-artifacts-as-a-source)). For a
push, compare the pushed commit with its parent:

```sh
projections compare --remote --all <sha>^..<sha>
```

A pull request run projected GitHub's merge commit, so review the pull request
as CI built it by fetching that commit and comparing it with its first parent,
the base branch's tip that GitHub merged into (which that branch's own push run
projected):

```sh
git fetch origin <merge-commit-sha>
projections compare --remote --all <merge-commit-sha>^1..<merge-commit-sha>
```

To find a pull request run's extraction of a merge commit, the CLI also looks at
the `pull_request` runs for the merge commit's second parent, the pull request's
head, and uses the one whose artifact's manifest names that merge commit. The
job summary prints these commands with the commits filled in. CI's extractions
are available for as long as GitHub keeps their artifacts (`retention-days`).

When what produced the two sides differs besides the code (a changed
[configuration file](../contracts/definitions.md#configuration) such as an
OpenRewrite recipe, or another release of the extractor), the comparison leads
with it: "The extractor's configuration changed (`rewrite.yml`): these 52
changes may come from it rather than from the code." It reads that from the two
extractions alone, so nothing is extracted again. The job summary names the
configuration files each extraction recorded.

Comparing two extractions that separate runs produced, even on different
machines, is sound because noisy values are declared: an extraction marks values
that vary between runs or machines, such as timings or counts,
[`volatile`](../contracts/extractions.md#volatile-data) with tolerances, and a
difference within its tolerance isn't a change.

### When CI hasn't projected a side

With `--remote` (or `--artifact DIR`), the CLI says when CI hasn't projected a
side instead of silently extracting it locally. Each affected comparison gets a
notice such as "CI hasn't projected `files` at `abc1234def567`: run 123 is
in_progress, so it may not be produced yet. It was extracted here instead.",
with one of these reasons:

- A run for that commit is still queued or in progress.
- The run finished without publishing the artifact, by failing before the
  Projections step, for example.
- The run's artifact recorded the projection as not produced or failed, with its
  diagnostic.
- The run projected it with another definition.
- No run of the Projections workflow ran for that commit: its triggers, such as
  a `paths` filter, skipped it.
- A run of a workflow file that uses the Action at that commit ran for it, but
  `--remote` didn't count it as the Projections workflow: the file isn't on the
  default branch yet, doesn't use the Action there, or `ciWorkflows` doesn't
  name it. The notice names the run and suggests merging the file or naming it
  with `--ci-workflow`.
- No run of the Projections workflow has published an artifact for that commit.

If the side can't be extracted locally either (its build output exists only in
CI, say), the error leads with that reason. Rerun the comparison once CI has
produced it.

## Pull request comments

To show reviewers what a pull request changes on the pull request itself, add a
second workflow, on `workflow_run`, that calls the pull request workflow,
`githubnext/projections/.github/workflows/pull-request.yml@v0`. It compares the
pull request run's artifact with the base branch's, draws what changed and keeps
one comment linking the images, each in a job with only the permission it needs,
and never checks out or extracts the pull request. It needs only
`contents: read`; an opt-in images step shows the images in the comment by
committing them to a branch. [Pull request comments](pull-request-comments.md)
shows the workflow and what each job does, and
[Draw a comparison as Mermaid](../guides/mermaid.md) posts a Mermaid diagram
instead. [Pull request artifacts](pull-request-artifacts.md) adds an interactive
viewer of each changed projection to the pull request's **Artifacts** tab.

**Migrating from `comment: true`.** 0.8.0 removed the step's `comment` input,
which posted the run's own summary, and a step that still sets it fails, showing
the workflow that replaces it. Add that workflow, remove `comment` from the
step, and drop `pull-requests: write` from the job that projects.

## Trust

The Action enforces the same [trust rule](../guides/how-it-works.md#trust) as
the CLI. Built-in extractors that only read files always run. Custom extractors
and built-in extractors that invoke your toolchain require `trust: true`;
without it, they appear as failed projections explaining why they were skipped.
Custom renderers are repository code as well, so [snapshots](#snapshots) only
use them when `trust: true` is enabled.

On a pull request, `trust: true` runs code from the pull request's head in CI.
Only enable it on the standard `pull_request` event (never
`pull_request_target`), with no secrets, read-only permissions, and
`persist-credentials: false`—matching how GitHub already isolates workflows for
fork pull requests. If a build job already runs tests on pull requests, it
already executes pull request code, so adding Projections there with
`trust: true` stays within the same trust boundary. Reading the resulting
artifact never executes repository code: the job summary, **Projections: Open
Artifact…**, and hosted views only display saved documents.

## Migrating from `compare: true`

Earlier versions of the Action could compare a pull request's merge base with
its head: [migrating from `compare: true`](ci-migrating.md) says what to change.
