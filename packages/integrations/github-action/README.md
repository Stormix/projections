---
description: "The Projections GitHub Action's Node scripts"
icon: workflow
---

# Projections GitHub Action

The Action's commands are composite actions, in GitHub's pattern for a
repository of several actions: the project command, `action.yml` at the
repository root (`githubnext/projections@v0`), and the
[publish](../../../publish/README.md), [compare](../../../compare/README.md) and
[comment](../../../comment/README.md) commands, each `<command>/action.yml`
(`githubnext/projections/<command>@v0`). The pull request workflow,
`.github/workflows/pull-request.yml`, wires compare and comment together on
`workflow_run`, each in a job with only the permissions it needs, and the opt-in
images step, `.github/workflows/pull-request-images.yml`, wires publish and
comment to show the images in the comment. These are their dependency-free Node
scripts. Usage, inputs, permissions, trust and retention are in the
[setup guide](../../../docs/setup/ci.md); the artifact format is in the
[contracts](../../../docs/contracts/saved-documents.md#ci-artifacts).

```yaml
- uses: actions/checkout@v6
  with:
    persist-credentials: false
- uses: githubnext/projections@v0
```

The Action only produces: every run, push or pull request, projects the commit
the job checked out (`GITHUB_SHA`: on a pull request, GitHub's merge commit), in
place, uploads its extractions and summarizes them. It runs no Git command and
looks up no other run, so its outcome depends only on that commit. Comparing is
for consumers of the artifacts: `projections compare --remote`, the viewer, VS
Code and hosted views. This is one of the repository's
[invariants](../../../AGENTS.md#invariants), which `test/own-commit.test.mjs`
guards.

- `src/install.mjs`: Installs the CLI from githubnext/projections's releases,
  with no token, on every host: it removes `GH_TOKEN`, `GITHUB_TOKEN`,
  `GH_ENTERPRISE_TOKEN` and `GITHUB_ENTERPRISE_TOKEN` from everything it runs,
  and `action.yml` passes it none. It picks one release tag first: the one
  given, the Action's own version from the `package.json` beside it for a major
  tag such as `@v0` (when the Action runs from that tag; otherwise it fails
  rather than list releases), or `latest` (also what an Action pinned to a
  commit or branch installs) from where `releases/latest` redirects, refusing a
  release older than the Action's own (`latestFloor`), unless the workflow sets
  `allow-previous-release` and the Action's own release isn't published yet (its
  `.sha256` download answers 404), when it accepts the version just before it
  (`releaseBefore`) with a notice. It downloads
  `gh-projections-<os>-<arch>[.exe]`, its `.sha256` and its attestation bundle
  (`<asset>.sigstore.json`, which the release workflow attaches) from that
  release with `curl` (`--disable` first, so no `.curlrc` adds a credential; it
  honours the runner's proxy variables), checks the SHA-256, and verifies the
  bundle locally with `gh attestation verify --bundle`, pinned to the approved
  job's exact identity (`--cert-identity-regex`) and
  `--source-ref refs/tags/<tag>`. gh fetches only Sigstore's trust roots, from
  their TUF CDNs; no GitHub API is asked. Then every verified certificate must
  name exactly
  `https://github.com/githubnext/projections/.github/workflows/release-approval.yml@refs/tags/<tag>`,
  which doesn't rely on gh's `--signer-workflow` (a prefix match up to gh
  2.101.0), and its pinned repository ID, 1457238537, which no renamed or
  impostor repository has. Releases up to v0.6.0 have no bundle and can't be
  installed this way. `gh` and `curl` are found on `PATH` as absolute paths
  (`src/tools.mjs`), never a file that resolves, through symbolic links too,
  into the workspace, the `working-directory` or the working directory (Windows
  would otherwise run a `gh.exe` from the current directory first), and run from
  `RUNNER_TEMP` with only the variables they need to run and reach the network;
  `gh` also gets a fresh, empty `GH_CONFIG_DIR`, so no `gh` configuration on the
  runner (such as an `api_host` gateway) can add a credential or redirect it. If
  verification can't be done, the install fails, naming what works instead; it
  never installs an unverified CLI. With `cli-path`, it uses a CLI an earlier
  step installed and verified, without downloading or verifying it, and says so
  in a notice. With `build-from-source: true`, builds the CLI from the action's
  own checkout (the default comparator and the rules interpreter, then
  `cargo build --release -p projections-cli`) instead.
- `src/collect.mjs`: Reads the `pull_request` or `push` event and runs
  `show --all <commit> --json --in-place` on the checked-out commit
  (`GITHUB_SHA`, or a push's commit). `--trust` is passed only when
  `trust: true`. It splits the batch into `projections/<id>.json` (and, for a
  projection with structural rules, `verifications/<id>.json`) plus
  `projections.artifact.json`, at the paths the artifact contract
  (`artifact-contract.generated.mjs`, generated from
  `packages/schemas/src/artifact.ts`) gives each role, and refuses to write two
  documents at one path, or at paths that differ only in case. Before anything
  is uploaded, it checks the artifact against the Action's own limits, which are
  what the CLI imports, and, with `artifact-profile`, against a destination's,
  failing the step with what exceeds which limit. Failed projections become
  error annotations and manifest entries with diagnostics; a projection whose
  build outputs the job didn't produce (`BUILD_OUTPUTS_UNAVAILABLE`) becomes a
  warning and a `not-produced` entry, which `fail-on-error` doesn't count. Each
  structural rule violation becomes an annotation on the code the CLI located it
  at; with `sarif: true` (and not from a fork's pull request), the CLI also
  writes the verification as SARIF (`--sarif`), which the next step uploads to
  code scanning with `github/codeql-action/upload-sarif` (category
  `projections`), and the violations aren't annotated.
- `src/snapshot.mjs`: With `snapshots`, renders each listed projection from the
  collected documents with `projections snapshot --from` (no extractor runs
  again; no token in its environment): the projected commit's extractions, light
  and dark from one layout (`--color-mode light,dark`), into `<id>.<theme>.png`
  plus a `snapshots.json` index, each capped at `max-width` CSS pixels when it
  is set (`--max-width`, `src/max-width.mjs`; empty passes nothing, so the image
  hugs its content). Failures are warnings.
- `src/publish.mjs`: The publish command. Checks each snapshot is the PNG its
  `snapshots.json` lists, then commits them through the Git database API (blobs,
  tree, commit, ref; never forced, no credentials on disk): a push to the
  default branch's into `path` on that branch, unless unchanged or the branch
  moved on, or on the dedicated `branch`; a pull request's under
  `pull/<number>/` on `branch`, never from a fork's `pull_request` run. Outputs
  the commit-pinned image URLs. A read-only token produces a warning.
- `src/pull-request/resolve.mjs` and `render.mjs`: The compare command.
  `resolve.mjs` (the only step with the token, which needs `actions: read` and
  `pull-requests: read`) reads the pull request's run (`run-id`), downloads its
  artifact and the base branch push run's for the commit the merge commit merges
  into (in a stack, the pull request below's run, when its merge commit has the
  base commit's tree: `stacked-base.mjs`) (`src/zip.mjs` unzips each in memory,
  keeping names inside it and sizes bounded; the token never follows the
  redirect to blob storage), checks each manifest against the run, repository
  and commits GitHub reports, skips a run the pull request has moved on from,
  reads each custom comparator file the base's definitions name from the
  verified base push artifact (at most 1 MiB each), and installs the newer of
  the two producing CLI releases (ordered as semantic versioning orders them).
  Allow `contents: read` for v0/v1 base comparators and for checking historical
  merge parents or `expected-base`. Upgrade pinned readers before switching
  writers to v2. `render.mjs` compares each projection's saved extractions
  (`compare --before-extraction --after-extraction`, with `--comparator` and the
  base's file for a custom comparator: `comparators.mjs`) and draws what
  changed, light and dark from one layout, with the built-in renderer for its
  schema, outside any repository, each image capped at `max-width` when it is
  set; it writes `comparison.json` and a `snapshots.json` (`of: comparison`) for
  publish.
- `src/pull-request/post.mjs`: The comment command. Checks `comparison.json`,
  skips a run the pull request has moved on from, and creates, updates or
  deletes the one comment marked `<!-- projections:pull-request-comparison -->`
  (`comment.mjs` writes it, escaping repository text and fitting GitHub's
  limit).
- `src/removed-inputs.mjs`: The project command's first step. Fails when a
  workflow still sets an input removed in 0.8.0 (`comment`, `snapshots-commit`,
  `snapshots-path`, `snapshots-commit-message`, `snapshots-branch`; listed in
  `src/removed.mjs`), naming the command that replaces each with an example job.
  GitHub only warns about an input an action doesn't declare.
- `src/summary.mjs`: Writes the job summary from the collected documents alone
  (no token in its environment): what was projected, a table of results, why
  each failed or wasn't produced, the configuration files each extraction
  recorded (such as an OpenRewrite recipe, whose changes a comparison
  attributes), and how to compare the run's extractions
  (`projections compare --remote`) or open one (**Projections: Open Artifact…**
  in VS Code). Repository text is escaped and can't mention anyone; details that
  don't fit GitHub's limit are left out with a note. A hosted view is linked
  only when `hosted-url` is set.

With `attest: true`, `actions/attest` attests the manifest (on pushes and pull
requests from this repository), so `projections --remote --artifact DIR` can
authenticate a downloaded copy.

`actions/upload-artifact` uploads the directory as the `projections` artifact,
and the snapshots as a separate `<artifact-name>-snapshots` artifact, so the
artifact holds exactly the files its manifest lists, as the
[contract](../../../docs/contracts/saved-documents.md#ci-artifacts) requires.
Workflow expressions reach scripts only through environment variables, and the
CLI runs with an argument vector, never a shell string. The token is passed only
to the step that uploads SARIF, never to the step that installs the CLI or the
one that runs extractors.

```sh
npm test --workspace @githubnext/projections-action
```

The tests cover the pure helpers (the summary's wording, escaping and size limit
included), run `collect.mjs` and `summary.mjs` against real Git repositories
with the built CLI (pull request and push, including a projection whose build
outputs weren't produced), check with a stand-in CLI and a failing `git` and
`gh` that no Git command runs and no other run is looked up, run `snapshot.mjs`
with the built CLI and the local Chrome, Chromium or Edge (skipped with a
message when none is installed, except in CI), run `publish.mjs` against an
in-memory stand-in for GitHub's Git database API, and run `install.mjs` with a
fake `gh` to prove the checksum is enforced before the attestation.
`own-commit.test.mjs` fails when `action.yml` or a script it runs could check
out, fetch, extract or compare a commit other than the one the job checked out,
write anything but its own output, or use an action no one has reviewed; and
when another command could check out, fetch or extract a commit.
`pull-request.test.mjs` covers the compare and comment commands' helpers (the
release order, `rc.10` after `rc.2`, included) and runs resolve, render, publish
and comment end to end with the built CLI against a stand-in for GitHub's API
(`test/fake-pull-request-api.mjs`). `commands.test.mjs` fails when an
`action.yml` declares an input none of its steps reads (each declares only its
own), or a removed input is declared again, isn't rejected by the project
command's first step, or names no command's replacement. To run the Action
itself in CI on a synthetic repository (with `build-from-source: true`, on a
depth-1 checkout of one commit with no remote or refs, as `test/e2e/` does),
`PROJECTIONS_TEST_EVENT_NAME`, `PROJECTIONS_TEST_EVENT_PATH`,
`PROJECTIONS_TEST_REF` and `PROJECTIONS_TEST_SHA` replace the workflow's own
event, and `PROJECTIONS_TEST_API_URL` GitHub's API for publish
(`test/fake-github.mjs`); they are for that test only.
