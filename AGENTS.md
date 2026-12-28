# Projections

This file is for agents working on Projections itself. To set up Projections in
someone's repository, follow [SETUP.md](SETUP.md) instead.

This repository must build and run from a fresh clone, without credentials,
private repositories or files outside it; `npm run check:boundaries` enforces
it.

## Decisions

Settled decisions, invariants and principles are records in
[`.decisions/`](.decisions/README.md). Before feature work or a bug fix, run
`tools decisions --changed` (and `tools decisions <topic>` for the area), and
follow what it returns. When a decision changes, add a record that supersedes it
in the same pull request. A design proposal cites the records it touches and
never reopens one silently ([proposals](docs/design/proposals/README.md)).

A record states what stays true once the work is done (a lasting rule, design or
principle), never a one-time migration, move, plan or schedule: those go in the
pull request, an issue or a design proposal. Before writing one, check whether
an existing record already states the rule, and cite or supersede it rather than
adding a near-duplicate.

## Invariants

Each is a decision record, listed in
[CONTRIBUTING.md](CONTRIBUTING.md#invariants), and `tools context` prints them.
This one ([0003](.decisions/0003-ci-job-projects-own-commit.md)) shapes every CI
design, so it's here too:

**A CI job projects only the commit it checked out.**

- The job that built, linted and tested a commit projects that commit, in place,
  and publishes the extractions as an artifact. Its projections may depend on
  that job's build, lint and test output and on its environment.
- Comparing commits and integrating with pull requests is the job of a separate
  consumer, triggered by events, that only combines published artifacts. It
  never checks out or extracts another commit.
- So a pull request's CI job never processes another commit, such as the merge
  base. The job didn't build or set up that commit, so extracting it could be
  wrong or fail for reasons unrelated to the pull request.

In designs, producers project their own commit, and consumers combine artifacts.
If a feature needs another commit's projection, it reads that commit's artifact.
See [CI and the base side](docs/design/local-execution.md#ci-and-the-base-side).
[`own-commit.test.mjs`](packages/integrations/github-action/test/own-commit.test.mjs)
guards the Action, and its
[end-to-end test](packages/integrations/github-action/test/e2e/fixture.mjs) runs
it on a depth-1 checkout of a single commit.

## Working here

To only view or check a projection here (this repository's own `self-topology`,
say), you don't need to build anything: use the installed `projections` (check
`projections --version`; [install](docs/agents/install.md) it if it's missing)
from the repository root, for example
`projections view show -p self-topology --trust`. If it's too old for this
checkout's projections, install the latest release. Build the CLI from source
(`tools build packages/cli`) only to test changes to it or to what it embeds, or
when even the latest release can't read this checkout.

Ask the repository rather than this file: `tools` is its command line for
agents. Here `tools` means `npm run tools --`, run from the repository root
(`npx tools` works too). If `tools link` has put `projections-tools` on `PATH`,
that runs the same commands from anywhere, using the checkout you are in.

- Agentic contributions are welcome everywhere in this repository _except_ for
  root README prose. That must be human authored. If root README changes are
  needed, ask the human user to provide verbatim content or edit the file.
- Start every session with `tools context`: purpose, areas, toolchains, git
  state, changed packages and the invariants (kept in `.decisions/`).
- Find your way with `tools map`, `tools explain <path>` and
  `tools docs search <words>`.
- Everything that ships, or that something shipped depends on, lives in
  `packages/`; repository infrastructure (the `tools` CLI, `tools/scripts/`,
  `tools/storybook/`, workflows) stays outside it. Shipped code never imports
  `tools/` at run time.
- Verify cheapest first, and broaden only once the narrower step passes: builds
  and test runs are slow and memory-hungry, and on a busy machine they wait for
  a slot, so don't spend one to find a type or compile error.
  1. `tools check --fast`: lint, `cargo check` and typecheck of only what
     changed, the format check CI runs (the whole tree, in under a second), and
     the repository rules. It builds and tests nothing.
  2. `tools build <workspace>` when a test needs built output: that workspace
     and what it depends on, rebuilding only what is out of date. Not
     `npm run build`, which rebuilds every workspace, the release CLI and
     Storybook included.
  3. The narrowest tests: `tools test <workspace or crate>`, with
     `--filter <name>` for the tests you touched (and `--browser <project>` for
     one browser project). It first builds what a workspace's unit tests read
     that is out of date, so they never run against old output (`--no-build`
     tests the output as it is, and says what is out of date).
  4. `tools check --affected` and `tools test --affected`, then the full
     `tools check` before handing off.

  Each reports `{file, line, message}` problems and what to run next.

- For any pull request users would notice, add a changelog fragment at
  `changelog.d/<pull request number>.md` instead of editing `CHANGELOG.md` (see
  [changelog.d/README.md](changelog.d/README.md)) and check it with
  `tools changelog`. For pull requests users won't notice, apply the
  `no changelog` label instead.
- Run `npm ci` only in a fresh checkout or when `tools doctor` says
  `node_modules` doesn't match the lockfile.
- Built-in renderers follow the same rules as custom ones: the
  [renderer guide](packages/renderers/README.md) and the "Visual craft" list in
  [create a projection](docs/agents/create-projection.md#visual-craft). That
  includes the standing rule that a modified item shows what changed in it (each
  changed field's old and new value), never only that it changed.
- Built-ins are made of public parts: every built-in extractor and renderer is a
  thin composition of public, typed utilities (its library), so a team adds its
  house conventions with a small stage of its own, never by forking, patching or
  swapping a helper. A declarative input is only sugar over a stage. Declare a
  new built-in in `.built-ins/`, never under `pending`, which only shrinks;
  `npm run check:built-ins` enforces it (see
  [built-ins from public parts](docs/design/built-ins-from-public-parts.md)).
- Local hosts (the VS Code extension, the Copilot canvas) get every fact about
  the repository, its revisions and GitHub from the CLI and never run `git`,
  `gh` or network requests for them; a new fact a host needs is a CLI endpoint,
  and a difference between surfaces is an input to the CLI, not a second copy.
  Lint enforces it
  ([rules of our own](docs/maintainers/linting.md#rules-of-our-own)).
- Model a lifecycle (anything with more than two states, a timer, a poll or a
  result that comes back later) as an explicit state machine with
  `@githubnext/projections-machine`, not with boolean refs, effect timers or
  setters called from callbacks: see
  [the state machines guide](docs/guides/state-machines.md). Every machine gets
  an `explore` test, and `npm run check:machines` stops implicit lifecycles from
  growing.
- Write a decision as a named, documented rule (a helper, a lookup table or a
  function that returns early), never nested ternaries; after an `if` (guard
  clauses included), finish with `else if` / `else`, not a returned ternary; and
  put sizes, thresholds, limits and timings in the package's `constants.ts` with
  a comment each, never inline: lint enforces all three (`no-nested-ternary`,
  `ternaries/no-returned-after-if`, `constants/no-bare-numbers`; see
  [linting](docs/maintainers/linting.md#rules-of-our-own)).
- Styles use CSS logical properties, in stylesheets and inline:
  `margin-inline-start` / `marginInlineStart`, not `margin-left`;
  `inset-block-start`, not `top`; `padding-block` and `padding-inline`, not a
  two-value `padding`; `text-align: start`. Box sizes may stay `width` and
  `height`. A layout engine's coordinates (a graph card's `left` and `top`, a
  tooltip at the pointer) keep `left` and `top` with a disable comment saying
  so. `npm run check:styles` and lint (`logical/inline-styles`) enforce it
  ([0094](.decisions/0094-css-logical-properties.md)).
- Browser suites run only as `tools test <workspace> --browser <project>`: one
  project at a time, never in parallel.
- Format with `npm run format` (oxfmt), never `npx prettier`, which applies its
  own defaults and rewrites whole files.
- Never edit generated files by hand: `tools explain` says whether a file is
  generated, `tools generated` lists them and `tools fix` regenerates them.
- Renderer changes keep the standing design rules in the projections skill
  (`packages/cli/templates/SKILL.md`), among them that change hues never stack:
  no green, red, amber or violet drawn directly on another's fill.
- Install packages only through the committed `.npmrc` registry; `tools doctor`
  checks it.
- `tools --help` and `tools --llms` describe every command.
- Report friction with `tools feedback "<summary>"`. It drafts an issue; only
  `--submit`, with the person's agreement, files it.

## Cloud sessions

GitHub Copilot cloud agent runs on an Ubuntu GitHub Actions runner prepared by
[`copilot-setup-steps.yml`](.github/workflows/copilot-setup-steps.yml) before
the agent's first step. It installs the Node version from `.node-version` and
the Rust toolchain pinned in `rust-toolchain.toml` (with Clippy, rustfmt, and
the Wasm target), runs `npm ci`, and installs Considered. Next, it builds every
workspace with `npm run build` (native engine, CLI, and Storybook included) and
installs Playwright's Chromium and WebKit with their system packages. Compiled
Rust dependencies come from a cache saved only by runs on `main`. Setup also
exports CI's release profile (`CARGO_PROFILE_RELEASE_LTO=false` and
`CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16`); without them, the next build
recompiles the CLI and every crate under it. Setup finishes with `tools doctor`,
so the session log shows what's ready and what's missing.

Verify in the order above. Because setup already built everything, `tools build`
and `tools test` only rebuild what the session changes, and `--browser` works
with any Chromium or WebKit project.

A few things still require CI or a local machine:

- WebKit on macOS. Linux WebKit runs every browser suite in the cloud, while the
  renderer harness on macOS WebKit (the platform Safari uses) runs only in CI's
  `browser-macos` job.
- The macOS and Windows suites, the Windows VS Code smoke test, and the release
  proofs, all of which run only in CI (see
  [platform coverage](docs/maintainers/runner-coverage.md#platform-coverage)).
- The opt-in native extractor suites (.NET, Django, Spring, SCIP, and
  Terraform). Setup doesn't install the toolchain versions CI pins for them.
- The generated reference docs, which need the pinned nightly that
  `tools doctor` names. Without it, `tools check` skips the docs gate.

Copilot only uses `copilot-setup-steps.yml` from the default branch, so edits to
it take effect for sessions once merged. A pull request that modifies the file
runs it as a regular workflow, showing whether it still works.
