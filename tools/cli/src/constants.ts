// The tools command line's sizes, limits, timings and weights, named once.

/** Lines of a failed step's output shown with its error (`tools visual-diff`). */
export const failureTailLines = 20
/**
 * Characters of a commit's hash shown where the tools name a commit: progress lines, `tools affected`'s and
 * `tools ci`'s base, and replay errors.
 */
export const shortCommitLength = 12
/** The most output, in bytes, gofmt or go vet may write before the `go` check stops reading it. */
export const goToolOutputBytes = 64 * 1024 * 1024
/** Files listed per workspace by `tools test --coverage`: those with the most uncovered lines. */
export const leastCoveredFiles = 5
/** Runner-minutes `ci replay` prices the renderer-coverage job at: an estimate (its build and the tests under coverage). */
export const rendererCoverageMinutes = 15
/** The percentage `tools test --coverage` reports when there is nothing to cover: none of it is uncovered. */
export const fullCoverage = 100

// Units and rounding

/** Milliseconds in a second, for durations reported in whole seconds. */
export const millisecondsPerSecond = 1000
/** Milliseconds in a tenth of a second: a duration divided by it and rounded is in tenths. */
export const millisecondsPerTenthOfSecond = 100
/** Multiply by this, round and divide by it again to round to one decimal place (seconds, minutes, scores). */
export const oneDecimalPlace = 10
/** Multiply by this, round and divide by it again to round to two decimal places (similarities). */
export const twoDecimalPlaces = 100
/** A fraction times this is a percentage. */
export const percentScale = 100
/** Bytes in a kibibyte: Linux's `/proc/meminfo` counts in kB, which are kibibytes. */
export const bytesPerKibibyte = 1024
/** Bytes in a gibibyte, the unit memory is reported in (`GB`). */
export const bytesPerGigabyte = 1024 ** 3
/** The radix of a version's or a fragment's digits. */
export const decimalRadix = 10

// Processes (lib/repo.ts, lib/builds.ts, lib/links.ts, lib/ci-replay.ts, launch.ts, outcome.ts)

/**
 * The most output, in bytes, a git command may write before `spawnSync` stops it: a list of every file in the
 * repository, or a full log, fits with room to spare.
 */
export const gitOutputBytes = 64 * 1024 * 1024
/** The most output, in bytes, `git archive` of the CI planner and its rules may write for `ci replay` (256 MiB). */
export const plannerArchiveBytes = 1 << 28
/**
 * How much of a command's output `run` keeps, in characters: its last 4 Mi, which holds every problem a failed build
 * or test run prints while keeping a runaway log from filling memory.
 */
export const capturedOutputLimit = 4 * 1024 * 1024
/** The exit code `run` reports for a command that couldn't start, as a shell does for one it can't find. */
export const commandNotFoundExitCode = 127
/** How long a short probe (`tool --version` and the like) may run before it counts as failed, in milliseconds. */
export const probeTimeoutMs = 20_000
/** How long a `gh` call by `tools feedback` may run, in milliseconds: it searches issues or files one over the network. */
export const ghTimeoutMs = 60_000
/** The exit code for a missing prerequisite (`exitCodes.prerequisite`), which the launcher uses when Node won't start. */
export const prerequisiteExitCode = 3
/** The linked `projections-tools` launcher's file mode: everyone may read and run it, its owner may write it. */
export const launcherMode = 0o755

// Machine (lib/machine.ts, tools doctor, tools test)

/** The page size `vm_stat` is read with when it doesn't print one: Apple silicon's 16 KiB pages. */
export const defaultMacPageBytes = 16_384
/** Available memory below which browser suites may thrash, so `doctor` warns and `test` runs them one at a time. */
export const lowMemoryBytes = 4 * bytesPerGigabyte
/**
 * How much newer, in milliseconds, package-lock.json may be than `node_modules/.package-lock.json` and still count as
 * installed: `npm ci` writes its record a moment after it reads the lockfile, and file times can be coarse.
 */
export const lockfileSlackMs = 1000

// Reports: how many of a list each shows

/** Problems listed per gate by `tools check` (`--limit`). */
export const gateProblemLimit = 5
/** Problems listed for a failed build by `tools build` (`--limit`). */
export const buildProblemLimit = 8
/** Failures listed per run by `tools test` (`--limit`). */
export const testFailureLimit = 8
/** Lines of output shown for a failed install step, build or test run that no problem could be parsed from. */
export const failedStepTailLines = 15
/** Workspaces whose tests a passing check, build or `affected` suggests running next. */
export const suggestedTestCommands = 3
/** Commands a failed `tools check` lists under `next`. */
export const checkNextCommands = 6
/** Commands a failed `tools test` lists under `next`: an `explain` per failure, then the rerun. */
export const testNextCommands = 4
/** Unbuilt workspaces `tools doctor` names before `…`. */
export const unbuiltListed = 4
/** Files outside every workspace `tools affected` lists; it counts the rest. */
export const otherFilesListed = 20
/** Changed workspaces `tools context` lists. */
export const contextPackagesListed = 20
/** Characters of the base commit's hash `tools context` shows. */
export const contextCommitLength = 8
/** Characters of an area's description `tools context` shows. */
export const areaDescriptionLength = 140
/** Characters of the README's first paragraph `tools context` shows as the repository's purpose. */
export const purposeLength = 400
/** Tests and suites `tools explain` lists for a file. */
export const relatedTestsListed = 12
/** Characters of a commit's hash `tools update` shows for the registry and the components that moved: git's default. */
export const registryCommitLength = 7
/** Lines of a failed fix step's output `tools fix` shows. */
export const fixFailureTailLines = 6
/** Changed files `tools fix` lists per step. */
export const fixChangedListed = 30
/** Lines of a generator's output `tools generated` shows when it fails or finds stale files. */
export const generatorTailLines = 4
/** Stale files `tools generated check` lists per generator. */
export const staleFilesListed = 10
/** Files kept in a command shown in a report; the rest of a long file list is counted. */
export const filesShownPerCommand = 4

// Guards (lib/guards.ts)

/** Characters of unexpected JSON an error quotes: enough to recognise it, not a whole file. */
export const jsonPreviewLength = 120

// Problems (lib/problems.ts)

/** Characters of a parsed problem's message kept: enough for a compiler's or an assertion's message. */
export const problemMessageLength = 300
/** Lines `tail` keeps by default, for a failure nothing could be parsed from. */
export const tailLines = 12
/** Characters of a tail line kept, its last replaced with `…`: a long minified or JSON line says little more. */
export const tailLineWidth = 240
/** Where the search for a rustc diagnostic's `-->` location ends, in lines past its first: the three lines after it. */
export const rustcLocationReach = 4
/** Where a cargo test panic's message ends at the latest, in lines past its `panicked at` line: up to three lines. */
export const panicMessageReach = 4
/** Where the search for a node:test failure's YAML block (location and error) ends, in lines past its `not ok` line. */
export const nodeTestBlockReach = 40
/** Where the search for a spec reporter failure's error and stack ends, in lines past its `test at` line. */
export const specReporterBlockReach = 60
/** Where the search for a `dotnet test` failure's message and stack ends, in lines past its `failed` line. */
export const dotnetTestBlockReach = 60
/** Lines of a `dotnet test` failure's message kept: an assertion's summary and its expected and actual values. */
export const dotnetTestMessageLines = 3

// Docs (lib/docs.ts, tools docs)

/** Results `tools docs search` returns (`--limit`). */
export const docsSearchResults = 8
/** Lines `tools docs read` prints before summarising the rest by its headings (`--max-lines`). */
export const docsReadMaxLines = 200
/** The deepest heading level `tools docs read` lists for the part of a document it didn't print. */
export const summaryHeadingLevel = 3
/** Section names a "no such section" error lists. */
export const sectionsListed = 20
/** Documents listed when a target matches more than one. */
export const docCandidates = 8
/** Score for a query term in a document's title: a title match says most about what the document is. */
export const titleMatchScore = 12
/** Score for a query term in a document's path. */
export const pathMatchScore = 6
/** Score for a query term in a document's description. */
export const descriptionMatchScore = 5
/** Headings that contain a term counted toward its score, so a page can't win on many small sections. */
export const headingMatchesCounted = 3
/** Score per heading that contains a term. */
export const headingMatchScore = 3
/** Occurrences of a term in the body counted toward its score, so a long page can't win on repetition. */
export const bodyMatchesCounted = 20
/** Score per occurrence of a term in the body. */
export const bodyMatchScore = 0.5
/** Score for the whole query appearing as a phrase, when it has more than one word. */
export const phraseMatchScore = 10
/** What a generated reference page's score is multiplied by, so the authored page wins when scores are close. */
export const generatedPageWeight = 0.8
/** Characters of a search hit's line shown as its snippet. */
export const snippetWidth = 160
/** Characters of context a snippet keeps before the first matched term. */
export const snippetLead = 40

// Feedback (lib/feedback.ts, tools feedback)

/** Characters of a feedback field kept in the issue draft; the rest is counted. */
export const feedbackFieldLength = 1800
/** Characters of the summary kept in the issue title, the last replaced with `…` when it is longer. */
export const feedbackTitleLength = 90
/** How similar an open issue's title must be to the draft's (0 to 1) to be offered as a possible duplicate. */
export const duplicateSimilarity = 0.4
/** Possible duplicates `tools feedback` lists. */
export const similarIssuesShown = 3

// CI (tools ci, lib/ci-explain.ts, lib/ci-replay.ts)

/** Merged pull requests `tools ci replay` replays (`--commits`). */
export const replayedCommits = 40
/** The `--commits` in `tools ci replay`'s example of replaying more history. */
export const replayExampleCommits = 100
/** Items a list in `tools ci explain` names before counting the rest. */
export const fewItems = 4
/** Paths a rule's `changes` condition names in `tools ci explain`. */
export const changedPathsShown = 6
/** Example paths `ci replay` keeps per kind of difference. */
export const kindExamples = 3
/** Kinds of difference `ci replay` lists, the most common first. */
export const kindsListed = 20

// Browser job diagnostics (lib/ci-browser-deaths.ts, tools/scripts/browser-diagnostics.mjs)

/** How often a browser job samples the runner's memory, ms: a test's 90 s stage bound sees many samples. */
export const memorySampleIntervalMs = 5_000
/** The processes each memory sample names, the largest first. */
export const memorySampleProcesses = 4
/** Kernel and WebKit lines a failed browser job prints of each kind; the artifact keeps them all. */
export const browserDeathLinesShown = 20

/** Lines of context around a changed line that the CI rules' `contains` reads, as Git's default hunks show them (ci-guards.ts). */
export const hunkContext = 3
/** Tokens ci-rust-extent.ts reads past a visibility to tell what an OS guard applies to: a name, its `:`, and a `::`. */
export const attributeLookahead = 4
/** Lines at a Go file's start where a build constraint (`//go:build`) may be, after its copyright header (ci-guards.ts). */
export const goBuildLines = 5

/**
 * Runner-minutes per check: medians of the last 8 full runs on main and of pull request runs (narrowed harness jobs,
 * docs), and `browser (rest)` as its setup and build plus each suite it runs. Measured 2026-11-21; public-product and
 * the Windows jobs 2026-11-22, from #183's warm run. Refresh them from a recent run's job times when they drift. A
 * check not listed costs nothing, and is named in the report.
 */
export const ciPrices = {
  checks: {
    docs: 0.6,
    'public-product (ubuntu-latest, checks)': 16.4,
    'public-product (ubuntu-latest, Node)': 11.1,
    'public-product (ubuntu-latest, Rust)': 15,
    'public-product (macos-latest, Rust)': 17.9,
    // The two nextest slices that replaced it (2026-12-17), estimated from its measured phases: the build, half the
    // tests, and with slice 1 the doctests, rules coverage, rustfmt and Clippy. The unsliced price stays for replays of
    // earlier bases.
    'public-product (macos-latest, Rust 1/2)': 12.4,
    'public-product (macos-latest, Rust 2/2)': 10.3,
    'public-product (macos-latest, Node)': 22.4,
    verus: 2,
    windows: 21.1,
    'windows-node': 19.9,
    'windows-integration (browser)': 18.6,
    'windows-integration (VS Code)': 15,
    package: 12.7,
    'release-config': 0.4,
    coverage: 1.3,
    'renderer-coverage': rendererCoverageMinutes,
    'actions-lock': 0.2,
    // A draft's cheap checks (2026-12-21, estimated): the install, then `tools check --fast`, whose cargo check of a
    // changed crate builds its dependencies' metadata from cold.
    quick: 8,
    // Checks a replayed base may still have: public-product on Linux and windows-integration before #183 split them.
    'public-product (ubuntu-latest)': 36.8,
    'windows-integration': 32.8,
  } as Record<string, number>,
  /**
   * A shard of a job the workflow shards (the rules' `shards`), by job. A windows shard (2026-12-17) is the build and
   * half the Rust suites, the doctests with shard 0, estimated from the unsharded job, whose price (checks.windows)
   * stays for replays of earlier bases.
   */
  shards: {'mutants-diff': 2.1, windows: 15.5} as Record<string, number>,
  /** A browser job by suite, or by Playwright project for the renderer harness. */
  browser: {
    'packages/host/core': 21.9,
    'tools/storybook': 16.7,
    'packages/host/inspector': 18,
    // The timed checks alone: the job's build, and about three minutes of tests.
    performance: 13,
  } as Record<string, number>,
  /**
   * A browser job by suite in Chromium alone (a plan without the platforms), at the suite's chromiumShards: its 14
   * minutes of build, then its Chromium projects' share of the tests, estimated from the jobs above and main's run of
   * 2026-12-21 (host/core's four projects, two of them Chromium; the Storybook's four, three; the Inspector's four, two).
   */
  chromium: {
    'packages/host/core': 20,
    'tools/storybook': 17,
    'packages/host/inspector': 18,
  } as Record<string, number>,
  /**
   * A shard of the renderer harness's whole suite, by project: its build, then its share of the project's tests, which
   * divide between however many shards the rules give it, so a replay prices each layout of shards by its own count.
   * Measured on main's runs of 2026-12-18: a build of about 14 minutes, and the project's tests the sum of its shards'
   * medians.
   */
  harness: {setup: 14, tests: {'chromium-desktop': 138, 'webkit-desktop': 125, 'chromium-mobile': 74, 'webkit-mobile': 86}} as {
    setup: number
    tests: Record<string, number>
  },
  /** A harness job narrowed to some renderers, by project. */
  narrowed: {
    'chromium-desktop': 15.7,
    'webkit-desktop': 16.4,
    'chromium-mobile': 15.1,
    'webkit-mobile': 19,
    performance: 13,
  } as Record<string, number>,
  // Since 2026-12-19 the shards build nothing: one job (`build`) builds for them all, once a run, and a shard is its
  // setup (install, the build's download, the browsers) and its tests. A run from before (`perShard`, a workflow with
  // no browser-macos-build) built in each shard: a full job is one of seven shards, the median of 80 three-shard jobs on
  // 2026-12-13, as their build plus three sevenths of their tests.
  macos: {build: 18, full: 16.5, narrowed: 4.6, perShard: {full: 30.5, narrowed: 18.6}},
  /**
   * Linux browser jobs that test one build a run (browser-build): every price above is of a job that builds, which
   * reached its first test 14.7 minutes in (main's run 50920139375, 2026-12-21); a macOS shard that unpacks the shared
   * build reached it in 1.7. So a job saves 12 minutes, down to `floor` for the shortest; the build is one job of its own.
   */
  linux: {build: 15, saved: 12, floor: 3},
  rest: {
    setup: 12.4,
    suites: {
      'packages/host/vscode-ui': 8.2,
      'packages/cli': 3.2,
      'packages/engine/js': 0.7,
      'examples/renderers/minimal': 0.25,
      'packages/comparators/runtime/js': 0.05,
    } as Record<string, number>,
    // In Chromium alone: the suites' Chromium projects (the CLI's WebKit project is one spec; half of vscode-ui's).
    chromium: {
      'packages/host/vscode-ui': 4.1,
      'packages/cli': 3,
      'packages/engine/js': 0.35,
      'examples/renderers/minimal': 0.25,
      'packages/comparators/runtime/js': 0.03,
    } as Record<string, number>,
  },
}

// Releases (lib/release-notes.ts, lib/install.ts)

/** The most characters GitHub accepts in a release body, which tools/scripts/release-notes.mjs fits notes to. */
export const releaseBodyLimit = 125_000
/** Room left for what dist adds around the notes: its heading and install, download and attestation sections (3,081 characters for v0.3.5). */
export const distAllowance = 5_000
/** About how long the link that replaces a Fixes section is (tools/scripts/release-notes.mjs writes it). */
export const fixesLinkLength = 300
/** How many pull requests one GitHub GraphQL request looks up for changelog credit (lib/changelog-credit.ts). */
export const creditBatchSize = 40
/** How many co-authors of a merge commit the credit lookup reads; a squash merge lists each one once. */
export const creditCoAuthors = 100
/** How long one `gh` credit lookup may run, in milliseconds: one GraphQL request for a batch of pull requests. */
export const creditLookupTimeoutMs = 120_000
/** The heading level of a version's `### Fixes` section. */
export const fixesHeadingLevel = 3
/** Digits of a dirty dev version's timestamp: an ISO time's year to second (`YYYYMMDDhhmmss`). */
export const devStampLength = 14

// Generated files (lib/generated.ts)

/** Characters read from a file's start to find its first line, where a generated file's marker is. */
export const markerProbeLength = 300

// Decisions (lib/decisions.ts, tools decisions)

/** Digits in a decision's ID and the prefix of its file name: `0001-short-slug.md`. */
export const decisionIdDigits = 4
/** Characters of a decision's one-line summary `tools decisions` shows; the record holds the rest. */
export const decisionSummaryLength = 200
/** Characters of a rejected alternative a problem with it quotes. */
export const decisionAlternativeShown = 60
/** Decisions `tools decisions <words…>` lists by default, best first. */
export const decisionResults = 12
/** Score for a query word found in a decision's title or ID. */
export const decisionTitleScore = 4
/** Score for a query word found in a decision's keywords, which list its synonyms and related terms on purpose. */
export const decisionKeywordScore = 3
/** Score for a query word found only in a decision's body. */
export const decisionBodyScore = 1
/** Score added when the whole query, as typed, appears in a decision's title or keywords. */
export const decisionPhraseScore = 5
/** Shortest query word matched inside longer words (`test` finds `testing`); shorter ones must match a whole word. */
export const decisionPrefixLength = 3
