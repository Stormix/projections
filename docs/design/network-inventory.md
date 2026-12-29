# Network call sites

Every place Projections starts a network access today, and which rule of
[no surprise network use](proposals/network.md)
([0040](../../.decisions/0040-no-surprise-network-use.md)) it falls under. It is
the work list for
[#1489](https://github.com/githubnext/projections/issues/1489): each row in the
first table moves behind the CLI's network gate, and each row in the second
declares its need. Paths are relative to the repository root and correct at
`d8a9b4d`. The proposal's [audit](proposals/network.md#what-the-audit-found)
says what each one costs a person today; this page says where the code is and
what changes.

The rules, in short:

- **R1 remote**: part of a command that is remote by name (`pr`, `prepare`, the
  Pull request… choice).
- **R1 switch**: behind `--remote` (today `--ci`) or `projections.remote`.
- **R1 clone**: the fetches a partial clone makes anyway, batched and said.
- **R2**: repository code or an ecosystem tool that runs with `--trust`, whose
  network need is declared rather than gated.
- **Outside**: not started by the CLI, so outside its gate.

Every R1 row goes through one gate, prints a line before it starts, and is
refused under `--offline` (R3 and R4). Every R2 row is shown by `explore`,
`doctor` and hosts, and runs its tool's offline mode, or is refused, under
`--offline`.

## What the CLI starts itself

<!-- prettier-ignore -->
| # | Where | Contacts | Rule | Gate |
|---|---|---|---|---|
| 1 | `packages/cli/src/ci_artifacts/github.rs:165-178` (`gh`), called from `:223-237` (a workflow file on the default branch or at a commit), `:285` (a commit's runs), `:331` (a run's artifacts), `:346-356` (`gh run download`), `:416` (a run); reached from `packages/cli/src/ci_artifacts/mod.rs:160-190` | GitHub's API and artifact storage, through `gh` | R1 switch (`--ci`, the user configuration's `ci`) | `network::gh`, announced as a download from CI |
| 2 | `packages/cli/src/ci_artifacts/github.rs:396-405` (`gh attestation verify`), reached from `packages/cli/src/ci_artifacts/mod.rs:291-310` | Sigstore's trust roots and GitHub's attestations API | R1 switch: only with `--ci` beside `--artifact DIR`, which alone reads a local directory | `network::gh` |
| 3 | `packages/cli/src/pull_request.rs:50-56` (`gh api repos/O/R/pulls/N`) | GitHub's API | R1 remote (`projections pr`, `packages/cli/src/commands/review.rs:126`) | `network::gh` |
| 4 | `packages/cli/src/pull_request.rs:118-147` (`git fetch` of the base and head into a temporary bare repository) | The pull request's repository, with `gh` as credential helper | R1 remote (`projections pr`) | `network::git_fetch` |
| 5 | `packages/cli/src/history/pulls.rs:74` (`gh pr list`), served as `GET /api/pulls` (`packages/cli/src/service/routes/reads.rs:84-86`) | GitHub's API | R1 remote when the Pull request… picker asks (`packages/integrations/vscode/src/pickers.ts:119-125`); R1 switch when the Viewing view asks for the current branch's (`packages/integrations/vscode/src/extension.ts:196-198`, `packages/integrations/vscode/src/viewing/pull-requests.ts:22-34`) | `network::gh`; the view's lookup asks only when remote is on |
| 6 | `packages/cli/src/history/pulls.rs:93-98` (`gh pr list --head`, when the list is full) | GitHub's API | As row 5 | `network::gh` |
| 7 | `packages/cli/src/history/pulls.rs:136-153` (`git fetch origin refs/pull/N/head`), served as `POST /api/pulls/pair` (`packages/cli/src/service/routes/mod.rs:116-123`) | The person's `origin` | R1 remote (choosing a pull request) | `network::git_fetch` |
| 8 | `packages/cli/src/runtime/partial.rs:189-224` (`git fetch --filter=blob:none --stdin`) | A partial clone's promisor remote | R1 clone | `network::git_fetch`, announced with the remote and the count; skipped under `--offline` |
| 9 | Every Git read the runner makes in a partial clone (`packages/cli/src/runtime/process.rs:336-379`, `git_supervised`) | The promisor remote, through Git's own lazy fetches | R1 clone | Not a call site of its own: `GIT_NO_LAZY_FETCH=1` under `--offline` |
| 10 | `packages/cli/src/runtime/install.rs:150-171` (`npm ci`, `pnpm install`, `yarn install`, `bun install`), run from `packages/cli/src/runtime/placement.rs:346-395` | The package registry | R1 switch: needs `--remote` as well as `--trust` | `network::install`; see [deferred](#deferred) |
| 11 | `packages/cli/src/environment/run.rs:329` (declared prepare steps, by `projections prepare` and implicitly by a workspace extraction) | Whatever a step runs | R1 remote for `prepare`; R2 otherwise | Steps run with the offline variables under `--offline` |
| 12 | `packages/cli/src/renderer_builds/run.rs:106-124` (a renderer's `build.command`, or `npm run <script>`) | Whatever the build runs | R2 (the repository's own build) | Offline variables under `--offline` |
| 13 | `packages/cli/src/runtime/container.rs:140-145` (`--pull never`, `--network none`) | Nothing | None | Kept: the model for enforcement |

## What repository code and ecosystem tools contact

None of these run without `--trust`. A request's `capabilities.network`
(`packages/cli/src/runtime/extract.rs:272`) carries the definition's
`execution.network` today, and nothing reads it outside container isolation.

The built-ins that run a program of their own without `--trust` contact nothing:
`aspire-app-model`'s C# program on the machine's `dotnet`
(`packages/extractors/dotnet-support/src/lib.rs`, `reading_program`), like the
Python programs of `python-public-api` and `django-migrations`, only reads the
revision's files the request lists, outside the repository, and restores, builds
and installs nothing.

<!-- prettier-ignore -->
| # | Where | Contacts | Rule | Declares |
|---|---|---|---|---|
| 14 | `packages/extractors/azure-what-if/src/lib.rs:34` (`templateFile`), `packages/extractors/arm/src/native.rs` | Azure Resource Manager | R2, live service: the definition sets `execution.network: true` | Yes for `templateFile`; no for `whatIfJsonPath` |
| 15 | `packages/extractors/terraform-plan/src/native.rs:40-62` (`directory` mode of `terraform-infrastructure`) | The providers' clouds and the state backend | R2, live service, as row 14 | Yes for `directory`; no for `planJsonPath` |
| 16 | `packages/extractors/nuget/src/restore.rs:128-160` (`dotnet restore`) | NuGet feeds | R2, registry | Yes unless `assetsPaths` names restored assets; `--offline` refuses the restore |
| 17 | `packages/extractors/dotnet-support/src/lib.rs:205-260` (`dotnet build`, for `dotnet-public-api`, `dotnet-di`, `efcore-schema`) | NuGet feeds, LibMan CDNs | R2, registry | Yes; `dotnet build --no-restore` under `--offline` |
| 18 | `packages/extractors/cargo-packages/src/resolve.rs:76-95`, `packages/extractors/rust-api/src/cargo.rs:119-140` (`cargo metadata`) | crates.io | R2, registry | Yes; `CARGO_NET_OFFLINE=true` under `--offline` |
| 19 | `packages/extractors/go-support/src/lib.rs:88-97`, `:170-174` (`go list`, `go run -mod=mod`) | The Go module proxy | R2, registry | Yes; `GOPROXY=off` under `--offline` |
| 20 | `packages/extractors/swift-api/src/lib.rs:234-275` (`swift package dump-symbol-graph`) | Package dependencies' remotes | R2, registry | Yes; refused under `--offline` unless its scratch path holds a resolved build |
| 21 | `packages/extractors/swift-packages/src/packages.rs:142-174` (`dump-package`) | Possibly dependency remotes | R2, registry | Yes for `dump-package`; no for the static parser |
| 22 | `packages/extractors/sdk-java/spring/src/main/java/com/githubnext/projections/extractors/spring/Toolchain.java` (`gradle` and `maven`, Maven and Gradle) | Maven and Gradle repositories, and whatever the application's startup reaches | R2, registry and the application's services | Yes; refused under `--offline`, since starting the application has no offline mode |
| 23 | `packages/extractors/dotnet-support/helper/Hosting.cs:53-115` (building the application's host, as `dotnet ef` does, for `dotnet-di` and `efcore-schema`), `packages/extractors/dotnet-support/helper/Composition.Contexts.cs:11-35` (creating `efcore-schema`'s `DbContext`) | Whatever the application's startup reaches | R2, the application's services | Yes; refused under `--offline` |
| 24 | `packages/extractors/tetragon-policies/src/lib.rs:33` (`kustomize build`) | Remote bases a kustomization names | R2, registry | Yes for `kustomize`; no otherwise |
| 25 | `command-output`, `command-results`, `mcp-server` (`packages/extractors/mcp/src/session.rs`), `scip-file-references` and custom extractors | Whatever the command does (`npx -y` and `uvx` download packages) | R2: the definition declares `execution.network` | The definition's `execution.network`; `--offline` refuses `true` and sets the offline variables otherwise |
| 26 | `django-schema` and Python extractors that import the project | Whatever the project does on import | R2 | No; offline variables under `--offline` |

The programs a built-in runs in its ecosystem's language to read files reach
nothing, and the catalog declares so (`reaches_nothing` in
`packages/extractors/catalog/src/tools.rs`): `django-migrations`' and
`python-public-api`'s with the machine's Python, `ecto-schema`'s and
`phoenix-routes`' with the machine's Elixir
(`packages/extractors/elixir-support/src/program.rs`), which compiles the
bundled sources in memory and reads the revision's files through the SDK,
fetching no package, and `jpa-schema`'s with the machine's Java
(`packages/extractors/java-support/src/machine.rs`), which reads the revision's
files and starts only `git`, to read the local repository's objects for a commit
that isn't checked out.

## Outside the gate

- **The GitHub Action** (`action.yml`,
  `packages/integrations/github-action/src/install.mjs`,
  `packages/integrations/github-action/src/github.mjs`, `compare/action.yml`,
  `comment/action.yml`) downloads and verifies the CLI before there is a CLI to
  gate anything, and runs in CI, which is remote by name. The CLI it then runs
  honours `--offline` like any other.
- **Scaffolded renderer packages** (`packages/cli/src/scaffold/package.rs`)
  depend on a GitHub release tarball that the person's own `npm install`
  downloads.
- **Hosts** never start a network access themselves: the VS Code extension and
  the canvas ask the CLI, which lint enforces
  ([rules of our own](../maintainers/linting.md#rules-of-our-own)).

## Deferred

Row 10, the runner's install of a revision's Node packages, moves behind
`--remote` as well as `--trust`. Without `--remote`, the side keeps today's
fallback: it borrows the working tree's packages, is labelled `approximate`, and
its remedy names `--remote`. The proposal goes further and fails the comparison
instead, offering "hold the extractor fixed" as the way out. That is the
local-comparison rule decided in
[the extractor SDKs proposal](proposals/extractor-sdks.md#comparisons-pin-each-side)
(its decided point 21), and the mode isn't built yet, so it is tracked apart in
[#1567](https://github.com/githubnext/projections/issues/1567).
