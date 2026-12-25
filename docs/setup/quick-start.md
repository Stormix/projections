# Quick start

Projections maps the systems inside your codebase—dependencies, schemas,
infrastructure, workflows, service wiring—without making you wade through lines
of code, and shows how a change reshapes them. Because the right projections
depend on your repository, setup starts by **exploring your repository in five
minutes** against its own recent pull requests. From there, you keep the ones
that actually tell you something useful and wire those into CI.

**Estimated time: 5 minutes.**

The quickest route is to let your coding agent run the `projections` CLI and
open the results in the **Projections viewer**, a local page it drives in your
agent's in-app browser or a standalone browser while you watch. Paste this into
your coding agent, or follow the CLI steps below yourself:

```prompt Copy setup prompt
Explore Projections in this repository: run `projections help agents explore` and follow what it prints (if `projections` isn't installed, install it first by following https://github.com/githubnext/projections/blob/main/docs/agents/install.md). Use the projections CLI to find the projections that apply here and try them on our recent pull requests, tell me which are worth keeping, then adopt the ones I pick and show them to me in the Projections viewer. Don't change CI until I say so.
```

If you'd rather work right beside your code inside an editor, jump to
[Alternate path: the VS Code extension](#alternate-path-the-vs-code-extension)
below.

## Prerequisites

- **A Git repository** with some history—merged pull requests, or at least a few
  commits.
- **[GitHub CLI](https://cli.github.com)** (`gh`), to verify the CLI binary's
  attestation, and `curl` to download it.

## Step 1: Install the CLI

Your coding agent, your terminal, and CI all run the same self-contained
`projections` CLI. Download the release asset for your platform with its
`.sha256` and its attestation bundle, verify it, and place it on your `PATH`, as
[Install the CLI](install.md#download-and-verify) shows:

```sh
asset=gh-projections-darwin-arm64
repo=https://github.com/githubnext/projections
tag=$(curl -fsS -o /dev/null -w '%{redirect_url}' "$repo/releases/latest")
tag=${tag##*/}
for file in "$asset" "$asset.sha256" "$asset.sigstore.json"; do
  curl -fsSL -o "$file" "$repo/releases/download/$tag/$file"
done
shasum -a 256 --check "$asset.sha256" &&
  gh attestation verify "$asset" --hostname github.com --repo githubnext/projections \
    --bundle "$asset.sigstore.json" --source-ref "refs/tags/$tag" \
    --cert-identity "$repo/.github/workflows/release-approval.yml@refs/tags/$tag" \
    --format json > verified.json &&
  jq -e 'length > 0 and all(.[]; .verificationResult.signature.certificate.sourceRepositoryIdentifier == "1457238537")' verified.json &&
  install -m 755 "$asset" ~/.local/bin/projections &&
  projections --version
```

See [Install the CLI](install.md) for every platform's asset, installer scripts,
Windows steps, and how to run it as `gh projections`.

## Step 2: Explore your repository

From the root of your repository, ask Projections which built-ins apply:

```sh
projections explore
```

This inspects your files without writing anything and proposes matching
projections along with why each one fits—workspace dependencies if it finds
package manifests, a database schema if it spots a Prisma schema or a Rails
`db/schema.rb`, Rails routes, your GitHub Actions job graph, and so on.

Next, test those candidates against real history by sweeping the last 20 changes
into your branch (its first-parent history, so each merge or squash merge is one
change):

```sh
projections explore --sweep
```

The sweep reports how often each projection changed across those pull requests
and distinguishes noisy ones (changing on nearly every pull request) from
structural ones (showing up only when a change reshapes something). Dependency
bumps count for less: a pull request from Renovate, Dependabot or a release bot
is tried only when fewer changes by people touch a projection than the sweep
samples, and counts a quarter as much. In the built-in dependency and GitHub
Actions projections, whose definitions name their version attributes, a change
that only moves versions, transitive lockfile entries included, doesn't count.
Neither changes what a projection extracts or draws, only how the sweep ranks
it. Pass `--json` if you want structured output for scripts or tools.

A monorepo can hold dozens of projects. Where a projection can show them all in
one picture, explore proposes it once: your TypeScript packages' public APIs are
one candidate. Where it reads one project at a time (a .NET project, a Rust
crate, a Spring Boot application), the sweep tries the five projects your recent
changes touched most, counted from Git without extracting anything, and lists
the rest as not swept along with those counts. Pass `--all` to sweep every
candidate, or `-p <id>` to sweep the ones you name.

A few extractors that read one library at a time (`python-public-api`,
`php-public-api`) are proposed for at most eight libraries below the root. They
propose the libraries most likely to be published first: those outside test,
fixture, example, docs and vendored directories, then those whose manifest names
them, then shallower ones, then those with more source files, then by path.
Explore lists the rest as not proposed, each with where it ranked and why.
Extractors that read one project's dependencies at a time
(`python-dependencies`, `bundler-dependencies`, `mix-dependencies`) are proposed
for at most eight projects below the root the same way, ranking those that track
a lockfile before those that don't instead of by source files.

Each projection is tried only on changes that touch the files it reads: one that
declares `execution.scope` the changes to the paths it names, and any other the
changes to its relevance hints, the files its definition's `relevance` names.
Explore fills them in for each candidate from its built-in extractor's defaults:
a projection of one workflow sweeps the changes to that workflow, and a Rails
application's schema the changes to its schema and configuration, not to the
rest of the application. A projection without hints, such as one of a custom
extractor that may read any file, sweeps every change. The sweep says how many
changes it sampled of those touching each one (`sampled 5 of 49 touching`), and
judges it by both: a projection that changes whenever its rarely touched files
do is still rare, and its note says why
(`changes on every change to its files, and only 18 of 296 changes touch them`).
A projection that no change touched is quiet, unless every extraction the sweep
made of it failed: then it is `blocked` (below).

Relevance hints are only hints: they never limit what an extractor reads. So a
projection sampled by them is also tried on a few changes that touch none of
them, one for every ten it samples (`1 outside its relevance hints`), which
don't count toward its signal. If one of those changes it, the sweep says so:
its hints miss files it reads, so add them to its definition's `relevance`.

Each projection gets one of these signals, listed best first:

- `rare`: changed on a quarter of the changes or fewer, likely the structural
  ones. Worth a look.
- `steady`: changed more often than a rare projection but less often than a
  noisy one. Also worth a look.
- `unknown`: not judged, because fewer than 4 of its changes could be: what it
  describes was added, removed or absent on most of them, or it was swept on
  fewer than 4. A projection swept on every change that touches its files is
  judged however few there were, as long as the window holds at least 4 changes
  and at least one of them could be judged: one that changed on both of the 2
  changes to its files among 20 is `rare`, but one whose only change to its
  files added what it describes is `unknown`, never `quiet`.
- `partial`: failed on some changes, so not judged.
- `noisy`: changed on four in five changes or more, likely noise.
- `quiet`: never changed apart from versions, changed only on bot changes (once
  4 changes people made were judged), or no change touched its files.
- `failed`: failed on every change it was swept on, or before the first.

A projection whose every extraction failed, counting the changes outside its
relevance hints, gets no signal: its status is `blocked`, with its first error.
It can't run here as defined, whether or not explore predicted what it needs, so
it is never `ready` and `quiet`, and `adopt` skips it, as it skips a candidate
with a need explore marks blocking: it adopts the others, names each it skipped
and why, and exits with status 1. A projection that fails the same way on 3
consecutive revisions, or whose comparisons fail the same way on 3 consecutive
changes (its comparator running out of memory, say), has the rest of its
revisions skipped, by the sweep and by `adopt` alike, and each says so in a
note.

Explore also proposes a projection as `blocked`, without sweeping it, when it
can tell the projection can't read what it should as proposed, and its blocking
need says why and what to set. For example, `sql-schema` with several
`schema.sql` files needs `inputs.schema` to choose one, and one whose
`schema.sql` is an old baseline (the repository has since changed its schema
through JavaScript or TypeScript migrations, which `sql-schema` doesn't read)
needs `inputs.schema` set to a current dump, or leaving out.

In a busy repository, the last 20 changes might cover only a few hours, so every
projection looks quiet. Pass `--since` to widen the window:
`projections explore --sweep --since 30d` gives each projection up to 20 of the
changes from the last 30 days that touch its files, people's before bots',
spaced evenly across them (or pass a date, like `--since 2026-11-01`). The sweep
resolves the window once, when it starts, and says where it starts.
`projections adopt` then looks for each projection's bookmarks across the very
changes it sampled.

Any projection whose extractor executes repository code (including some
built-ins that invoke your toolchain) is listed in the output but skipped until
you pass `--trust`. Review what those extractors run before trusting them.

TypeScript projections use your repository's installed packages. With `--trust`,
a merge whose JavaScript lockfile differs from your working tree's gets its own
packages, installed in a workspace with scripts disabled; a merge whose lockfile
matches borrows yours. Without `--trust`, every merge borrows yours, so one that
imports a package you no longer install can fail to compile (see
[Node packages a commit installs itself](../runner/environments.md#node-packages-a-commit-installs-itself)).

## Step 3: Adopt the useful ones

Once you've decided which projections are worth keeping, adopt them by ID:

```sh
projections adopt prisma-schema workspace-dependencies
```

Adopting writes each projection's definition into
`.github/projections/<id>/projection.json` and bookmarks the pull requests where
it showed the most change, so your team can revisit them later with
`projections bookmark run`. It skips any change too large to read, one whose
picture draws more than 200 changes, bookmarks the next one instead, and says
which it skipped and why. It judges what the picture draws, after the renderer
folds and scopes it, so a lockfile update that moves hundreds of packages is
still bookmarked when the dependency graph folds them into a few cards; for a
renderer bundle built before renderers had to say what they draw, it judges the
items the change changed. It never overwrites existing files, and you can commit
the definitions whenever you're ready. If your `.gitignore` ignores
`.projections-bookmarks.json` (a rule such as `.*`), adopt and
`projections doctor` say which rule does: add `!.projections-bookmarks.json` to
it, or commit the file with `git add -f`, so the bookmarks are found.

To find those pull requests, `adopt` reuses what the latest
`projections explore --sweep` found, as long as it swept the same changes with
the same definitions and the same version of the CLI, so adopting right after
sweeping doesn't sweep again. Projections whose extractors depend on your
toolchain or environment, not just the repository's files, are always swept, but
their extractions come from the extraction cache while that environment is
unchanged, so only what changed is extracted again. It sweeps only what doesn't
match (a projection whose definition changed, or changes the sweep didn't cover)
and says what it reused.

To inspect an adopted projection interactively in the Projections viewer, run:

```sh
projections view show -p workspace-dependencies --choice branch --open
```

Passing `--open` launches the viewer in your system browser. When a coding agent
drives the viewer, omit `--open` so it can open the printed URL in its in-app
browser (or in the Copilot canvas if you've installed it). You can also view a
saved bookmark with `--choice bookmark:<bookmark>`—run
`projections bookmark list` to see the bookmarks `adopt` created.

Built-in projections cover systems that most repositories share—workflows,
schemas, and dependencies. For the systems specific to your codebase, like its
registries, extension points, protocols, and pipelines, you'll want dedicated
projections, usually with custom renderers built on the renderer kit. Head to
[Build your first projection](first-projection.md), where a coding agent writes
an extractor and renderer tailored to your codebase and shows you the result in
the viewer.

## Step 4: Add to CI

Adding the Projections GitHub Action runs your adopted projections on every pull
request and push. Because the best place for that step depends on how your
workflows are structured—usually inside the job that already installs
dependencies and builds, so nothing gets installed twice—you can let your coding
agent read your workflows, suggest where it belongs, and show you the diff
before editing anything:

```prompt Copy Add to CI prompt
Add Projections to this repository's CI: run `projections help agents ci` and follow what it prints.
```

Commit the workflow change and open a pull request. Once the run finishes, the
job summary lists what it projected and uploads the extractions as an artifact;
`projections compare --remote` and viewers compare them to show how the pull
request reshapes your systems. For placement tips, reviewing results,
permissions, trust, and snapshots, see [Add Projections to CI](ci.md).

## Alternate path: the VS Code extension

If you'd rather work directly beside your code in an editor, the Projections VS
Code extension provides an alternate workflow inside VS Code. It isn't on the
Visual Studio Marketplace yet; instead, each
[GitHub release](https://github.com/githubnext/projections/releases) attaches a
per-platform `.vsix`, `projections-vscode-<version>-<platform>.vsix`, which
bundles the `projections` CLI (see
[which file to download](install.md#the-vs-code-extension)). Install it via
**Extensions: Install from VSIX…** in the Command Palette (⇧⌘P / Ctrl+Shift+P),
or run `code --install-extension <file>.vsix`. To build it from source, follow
the [extension's README](../maintainers/vscode-extension.md#develop-and-test).

Once it's installed, open your repository in VS Code:

- Run **Projections: Explore Repository** from the Command Palette to browse the
  sweep as a visual grid, inspect any pull request cell, and check **Adopt** (or
  run **Projections: Adopt…**). Projections that run repository code wait for VS
  Code's Workspace Trust.
- Click any projection in the **Projections** side bar to open it in a tab that
  updates alongside your uncommitted edits.
- Use **Add to CI…** in the Explore view (or **Projections: Add to CI…**) to
  pass the CI prompt to your agent, and **Projections: Open Artifact…** to
  inspect a downloaded CI artifact.
