# Network use

Projections goes online only when you'd expect it to: as the purpose of a
command that is remote by name, or behind a switch you turned on by name. It
says so before each access, and one switch turns every access off
([no surprise network use](../design/proposals/network.md),
[0040](../../.decisions/0040-no-surprise-network-use.md)).

## What goes online, and when

| Access                                                                                          | When                                                                               |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`projections pr`](pull-requests.md): the pull request's metadata, and a fetch of its commits   | The command                                                                        |
| A host's Pull request… choice: `gh pr list`, and a fetch of the chosen head when it isn't here  | Opening the picker, and choosing one                                               |
| CI's extractions of a commit ([CI artifacts](caches.md#ci-artifacts-as-a-source)), through `gh` | `--remote`                                                                         |
| Verifying an `--artifact DIR`'s attestation                                                     | `--remote` beside `--artifact DIR` (a directory alone is read offline)             |
| A commit's own Node packages, installed for a trusted extraction whose lockfiles differ         | `--trust` and `--remote`                                                           |
| The files a partial clone (`git clone --filter`) lacks, fetched from its remote                 | Reading a revision whose files aren't here: the clone fetches them whatever you do |
| A Helm chart's dependencies that its `charts/` directory lacks, for a chart a built-in renders  | `--trust` and `--remote`                                                           |
| [Prepare steps](environments.md), extractors, renderer builds                                   | `--trust`: they are the repository's own code, and go online if they do            |

Each access the CLI starts prints one line on stderr first:

```text
projections: looking up CI's extraction of 3f2a1c0d9e8b in github.com/owner/repo with gh
projections: downloading CI run 4242's projections artifact from github.com/owner/repo with gh
projections: installing b41c0de2f1a0's Node packages with npm ci --ignore-scripts … (they may download from your registry)
projections: fetching 212 files of 9c1e7a40b2d3 from origin: this is a partial clone
```

The CLI never checks for updates and sends no telemetry.

## `--remote`

`--remote` lets Projections go online for what it can't compute on this machine:
CI's extractions of a commit, and, with `--trust`, a commit's own Node packages
when its lockfiles differ from the working tree's. Without it, such a commit's
trusted extraction fails rather than use packages that aren't its own, naming
both remedies: `--remote`, or
[holding the extractor fixed](#holding-the-extractor-fixed). A workspace that
already holds the commit's install reuses it without going online. Without
`--trust`, nothing installs, and the commit borrows the working tree's packages,
labeled `approximate`, as before.

The commands that extract take it, and so do `serve`, `view` and `mcp`, and
`explore --sweep` and `adopt` for their installs. `--remote` alone is
`--remote=on`; `--remote=off` and `--remote=auto` (on when the GitHub CLI is
signed in to the checkout's GitHub host) choose otherwise. `"remote"` in your
[user configuration](environments.md) (`true`, `false` or `"auto"`) chooses for
every run, or for one repository's, when the command line doesn't. Otherwise it
is off, except in the commands that serve a host (`serve`, `view` and `mcp`,
which the VS Code extension, the viewer and the Copilot canvas run): there it is
`auto`, so a person signed in to GitHub sees CI's extractions, each labeled as
it is shown. `--ci`, and the configuration's `"ci"`, are its deprecated names:
they still turn it on, with a warning, for one more minor release.

A host shows a side that came from the network where it shows the result: "CI
run 4242 of owner/repo, downloaded just now", or "…, downloaded 18 Dec". The
extraction records it in `provenance.execution.fetched`: when the CLI downloaded
the artifact, and whether this run did
([extraction document](../reference/schemas/extraction-document.md)). VS Code's
Viewing view asks for the current branch's pull request only with remote use on.

## In hosts

The VS Code extension, the viewer and the Copilot canvas never go online
themselves: they ask the CLI, which goes online as above.

- **VS Code** passes its `projections.remote` setting (`auto`, `on` or `off`;
  empty leaves it to your user configuration, else `auto`) as `--remote`, and
  `projections.network: "off"` as `--offline`. Its Viewing view asks for the
  current branch's pull request only with remote use on; the Pull request…
  choice lists them when you open it. A tab whose side came from CI says so in
  its badge's detail: "The official extraction, published by CI run 4242 of
  owner/repo, downloaded just now."
- **The viewer and the Copilot canvas** take your user configuration's `remote`
  and `network`, as `projections view` does. **About this projection** says
  where each side that came from the network came from: "Base: CI run 4242 of
  owner/repo, downloaded 18 Dec, from the cache".

## `--offline`

`--offline`, `PROJECTIONS_OFFLINE=1` or `"network": "off"` in your user
configuration turns every access in the table's first seven rows off. Each one
that would have happened fails instead, saying which switch refused it: "Not
listing this repository's open pull requests with gh: it needs the network,
which --offline turns off". A commit's own Node packages install from the
package manager's cache instead (`npm ci --offline`, `pnpm install --offline`,
`yarn install --offline`, or Yarn Berry with `YARN_ENABLE_OFFLINE_MODE`); when
that fails, or with bun, which has no offline install, the commit fails, naming
`--offline` and [holding the extractor fixed](#holding-the-extractor-fixed). In
a partial clone, the batched fetch is skipped and the runner's Git runs with
`GIT_NO_LAZY_FETCH=1`, so reading a file the clone lacks fails, saying the clone
doesn't have it.

## Holding the extractor fixed

Holding the extractor fixed means both sides of a comparison run with the
working tree's extractor and everything it runs with: only the files it analyzes
vary. Which definition applies is separate, chosen with `--definition-revision`.

`--hold-extractor`, or `PROJECTIONS_HOLD_EXTRACTOR=1`, holds it. Today that
covers Node packages: a commit whose lockfiles differ from the working tree's
runs over the working tree's installed packages, and so with the extractor they
hold, rather than its own. Other ecosystems' per-commit installs (Python, Go,
the JVM and .NET) join as the built-ins move into their ecosystems' SDKs
([decision 0092](../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md))
and that support lands. Nothing installs, and nothing goes online. The
extraction is `approximate` and says so: "the extractor was held fixed
(--hold-extractor), so the working tree's installed packages, and the extractor
they hold, ran over this commit's files". No extraction made with the commit's
own packages stands in for it: the cache and CI's extraction are passed over,
and a viewer started with it holds it too. A running viewer whose
`--hold-extractor` or `--offline` differs from the command's is replaced by
`view show`, and `view refresh` and `view screenshot` say so rather than run
with the viewer's.

Without it, a trusted comparison whose side needs its own packages installed
fails when the install can't run: remote use is off, or `--offline` and the
package manager's cache doesn't hold them. The failure names the commit, its
lockfiles and both remedies, and `--json` reports it as `INSTALL_NEEDS_NETWORK`.
A failed install for any other reason, or a missing package manager, still
borrows, labeled `approximate`.

## Extractors and other repository code

`--trust` lets an extractor, a prepare step or a renderer build run. It isn't
network permission: what they reach is declared instead, shown, and turned off
with the rest.

- **Built-ins declare it** for their inputs: a registry they may download from
  (`cargo-dependencies`, `rust-public-api` and the Go extractors), a live
  service they ask (`azure-what-if`'s `templateFile`, `terraform-infrastructure`
  planning a `directory`), or the services an application's startup reaches
  (`spring-di`, `dotnet-di`, `efcore-schema`). A mode that reads a saved result
  declares nothing.
- **Some need `--remote` too.** `kubernetes-resources` and `tetragon-policies`
  rendering a Helm chart fetch the dependencies its `charts/` directory lacks
  (`helm dependency build`, as `Chart.lock` pins them) only with remote use on,
  as the runner's installs are (`--remote`, the configuration's `"remote"`, or a
  host's `projections.remote`), or with `"execution": {"network": true}` in the
  definition: it's a step the chart's own CI takes before rendering. By default,
  and offline, the chart renders from what `charts/` holds, and one that lacks a
  dependency fails, naming `--remote`. A fetch is said on stderr before it
  starts, and recorded as a warning with the extraction.
- **A live service must be named** in the definition:
  `"execution": {"network": true}`, so the repository says so in review.
  `projections explore` proposes it that way; a definition without it fails,
  saying what to add.
- **A custom extractor** (or a built-in that runs the definition's own command,
  such as `command-output`) declares its own with `execution.network`.
- **`projections explore` and `projections doctor`** say what each projection
  reaches and what `--offline` does about it: "Its extractor may download from
  the crates registry (cargo metadata); --offline runs its tools offline".

Offline, an extractor whose definition says it uses the network, or whose
built-in's tools have no offline mode (a live service, an application's startup,
`dotnet restore`, SwiftPM resolving dependencies, `kustomize` remote bases), is
refused, naming the saved-result input to use instead. Every other extractor,
prepare step and renderer build runs with the ecosystems' offline variables
(`CARGO_NET_OFFLINE`, `GOPROXY=off` with `GONOPROXY=none`, `npm_config_offline`,
`YARN_ENABLE_OFFLINE_MODE`, `COREPACK_ENABLE_NETWORK=0`, `PIP_NO_INDEX`,
`UV_OFFLINE`, `COMPOSER_DISABLE_NETWORK`, `MAVEN_ARGS=--offline` and
`GIT_NO_LAZY_FETCH`). Outside a container that is best effort: a tool that reads
none of them still reaches the network.
[Container isolation](environments.md#optional-container-isolation) enforces it.

## Checking it in CI

Three checks keep it this way:

- **The gate.** Every network access the CLI starts goes through one module,
  `packages/cli/src/network.rs`, whose permit the process runner requires to
  start `gh` or a Git command that reaches a remote. Its tests run each access
  offline and without remote use, and hand the process runner a `gh` and a
  `git fetch` without a permit.
- **Lint.** `npm run check:network` (a `tools check --fast` gate) rejects the
  literals `"gh"` and `"fetch"` in the CLI outside that module
  ([rules of our own](../maintainers/linting.md#rules-of-our-own)), and a
  catalog test requires every built-in that runs a tool to declare what it
  reaches.
- **An offline job.** CI's `ubuntu-latest, Rust offline` job builds with the
  network, then runs the Rust suites' binaries as built (nextest reuses them,
  without Cargo) in a fresh network namespace with only loopback up. A test that
  reaches the network fails there unless it says so: with
  `#[ignore = "network"]` when it runs only on request, or by returning early
  when `PROJECTIONS_TEST_WITHOUT_NETWORK` (which the offline job sets) is set,
  so the other jobs still run it. `npm run check:network` counts those against
  the number it records, so the count only changes on purpose.
