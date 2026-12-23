// ---------------------------------------------------------------------------------------------------------------
// Agent prompt files: markdown for coding agents (docs/agents/*.md), which the CLI bundles and prints with
// `projections help agents NAME`, and which the docs' "paste into your coding agent" prompts point at. Each is a setup
// page's text, or the guide the CLI prints with `projections help authoring` (the skill `projections init` writes),
// behind a brief for the agent.
import {readFile} from 'node:fs/promises'
import {join, posix} from 'node:path'
import {fail, header, projections, root, run} from './shared.mjs'

export const agentsDir = 'docs/agents'
/**
 * The repository's files on GitHub, where links for people (and the install prompt, for agents without the CLI) go.
 * The CLI's `DOCS_BASE` (packages/cli/src/docs.rs) and the VS Code extension's are the same; repoint all three together.
 */
const DOCS_BASE = 'https://github.com/githubnext/projections/blob/main/'
/**
 * The release this checkout is (the Cargo workspace's version, which `tools version` sets). The prompts link the
 * install prompt at its tag, so a prompt read at a release installs with that release's instructions; `tools version`
 * moves the links with the version.
 */
async function releaseTag() {
  const cargo = await readFile(join(root, 'Cargo.toml'), 'utf8')
  const version = /^\[workspace\.package\][^[]*?\nversion\s*=\s*"([^"]+)"/mu.exec(cargo)?.[1]
  if (!version) fail('Cargo.toml has no [workspace.package] version')
  return `v${version}`
}

/**
 * A markdown page's body for an agent: without its title, links absolute (GitHub source), and each prompt block (the
 * docs site's copy button, `\x60\x60\x60prompt Title`) as a plain `text` block, so the sentence leading into it still
 * has what it introduces.
 */
export function agentText(file, text) {
  return text
    .replace(/^# .*\n+/u, '')
    .replaceAll(/^\x60\x60\x60prompt[^\n]*$/gmu, '\x60\x60\x60text')
    .replaceAll(/\]\((?![a-z][a-z0-9+.-]*:|#)([^)#\s]+)(#[^)\s]*)?\)/giu, (_, path, anchor = '') => {
      const target = posix.normalize(posix.join(posix.dirname(file), path))
      if (target.startsWith('..')) fail(`${file}: link ${path} leaves the repository`)
      return `](${DOCS_BASE}${target}${anchor})`
    })
}
const agentBody = async file => agentText(file, await readFile(join(root, file), 'utf8'))

/**
 * The lines of `text` outside code that end a paragraph with a colon but aren't followed by what it introduces (a
 * list, code block, table, quote or HTML), as `line: text`: a block the generator dropped leaves one of these.
 */
export function danglingLeadIns(text) {
  const lines = text.split('\n')
  const found = []
  let fenced = false
  lines.forEach((line, index) => {
    if (/^\s*\x60\x60\x60/u.test(line)) fenced = !fenced
    if (fenced || !/:\s*$/u.test(line) || lines[index + 1]?.trim()) return
    const next = lines.slice(index + 1).find(candidate => candidate.trim())
    if (next === undefined || !/^\s*(?:[-*+] |\d+[.)] |\x60\x60\x60|[|<>]| {4})/u.test(next)) found.push(`${index + 1}: ${line.trim()}`)
  })
  return found
}
/** Demotes every heading outside code by one level, so a guide nests under the brief's title. */
const demoteHeadings = text => {
  let fenced = false
  return text
    .split('\n')
    .map(line => {
      if (/^\x60\x60\x60/u.test(line)) fenced = !fenced
      return !fenced && /^#{1,5} /u.test(line) ? `#${line}` : line
    })
    .join('\n')
}
const brief = (title, sources, summary, steps) =>
  `${header(sources)}# ${title}

${summary}

## Your task

${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}
`

export async function agents() {
  const install = `https://github.com/githubnext/projections/blob/${await releaseTag()}/${agentsDir}/install.md`
  const authoring = run(projections(), ['help', 'authoring'])
  const docs = {
    [`${agentsDir}/install.md`]: `${brief(
      'Install the Projections CLI',
      ['docs/setup/install.md'],
      'This file guides you, a coding agent, to install the Projections CLI on this machine for the person you are helping.',
      [
        'Check whether it is already installed: `projections --version`. If it prints a version, you are done.',
        'Download the release asset for this platform, its `.sha256` and its `.sigstore.json` bundle with `curl` and no token, and verify it as described below: the checksum, then `gh attestation verify --bundle` with the exact signer, the tag and the repository ID. Never skip verification, and never use the GitHub API to download or verify it.',
        'Put it on the PATH as `projections`, in a directory in the person’s home directory unless they ask otherwise.',
        'Verify: `projections --version` prints a version.',
      ],
    )}
${await agentBody('docs/setup/install.md')}`,
    [`${agentsDir}/explore.md`]: `${brief(
      'Explore Projections in this repository',
      ['docs/setup/quick-start.md'],
      'This file guides you, a coding agent, to find the projections that apply to this repository, try them on its recent pull requests, and help the person choose which to keep and add to CI. You work with the Projections tools or the `projections` CLI, and show the person the projections yourself in the Projections viewer, a page on this machine that you drive and they watch. Nothing is written until they choose.',
      [
        'Prefer the Projections tools when you have them: in VS Code’s agent the Projections extension offers them, and an MCP client gets them from `projections mcp` (an MCP server over standard input and output; add it as a stdio server run in this repository). They do each step below and answer in short text; writes preview first and write only once confirmed (over MCP, call again with the preview’s `confirm` token after the person agrees). Otherwise use the CLI commands below.',
        `Check the CLI before you run \`projections\` yourself (a command, the viewer or an MCP server; the VS Code extension's tools use the CLI it bundles): \`projections --version\`, and use that installed \`projections\`; never build Projections from source to set up or view projections (only when you're working on Projections itself does its \`AGENTS.md\` say when a source build is needed). If it is missing, install it by following ${install}.`,
        'Propose: the `explore` tool, or `projections explore --list --json`, lists the projections whose built-in extractors apply here, each with the files that suggested it and what it `needs` first ' +
          "(configuration, an install such as the repository's own TypeScript, a build of a package it imports, or the network it downloads from as it extracts): do that, or leave it out. " +
          "A candidate whose files a projection of the repository's own command already reads, by that projection's `execution.scope`, is listed in `notProposed` instead, naming it: `projections adopt <id>` still adopts it. " +
          'So is a library or project past the eight below the root that `python-public-api`, `php-public-api` or a dependency extractor that reads one project at a time (`python-dependencies`, `bundler-dependencies`, `mix-dependencies`) proposes, those most likely to be published first, with where it ranked: ' +
          'if one the repository publishes is among them, say so and offer to write its definition with the input its reason names (`inputs.root`, `inputs.lockfile` or `inputs.gemspec`).',
        'Sweep: the `sweep` tool, or `projections explore --sweep --json-lines`, runs each one on the last 20 changes into this branch (its first-parent commits, each merge or squash one change; `--last N` for more). ' +
          'In a busy repository those may span only hours, leaving every projection `quiet`: check the changes’ dates and sweep again with `--since 30d`, which spreads the changes across that window. Projections that run repository code are skipped unless you pass `--trust` (their `status` is `trust`, and they sample no change, so the changes swept are those the others sampled); ask the person first. ' +
          'Each projection sweeps its own sample: of the window’s changes (`window`), those that touch the files it reads (`touching`: the paths its `execution.scope` names; ' +
          'else its relevance hints, the globs its definition’s `relevance` names, which explore fills in for each candidate from its built-in extractor’s defaults, such as one workflow, a lockfile or a Rails application’s schema; else, for a projection that may read any file, the whole repository), up to `--last` of them (`sampled`), so a projection of one workflow is tried on the changes to that workflow. ' +
          'Hints are soft, so a projection sampled by them also sweeps one change in ten from those that touch none of them (`outsideHints`, each such cell marked `outsideHints`), which don’t count toward its signal: one it changed on (`changedOutsideHints`) means its hints miss files it reads, so say so and suggest widening its definition’s `relevance`. ' +
          'One that no change touched has `sampled` 0: it is `quiet` when it ran on the changes it sampled outside its hints, or when there were none (it wasn’t extracted), but `blocked` when every extraction the sweep made of it failed (below). ' +
          'Its `signal` weighs how often its sampled changes changed it by how often changes touch it, so one that changes on every change to a rarely touched file is `rare`, not `noisy`. ' +
          'A projection whose extraction times out on 3 consecutive revisions has the rest skipped: `explore --sweep` reports its `status` as `timedOut`, with the number it `skipped`, not as `quiet`. ' +
          'A candidate may cover several projects in one picture (a monorepo’s TypeScript packages are one `typescript-public-api`, its `basis.packages` naming them). Of the candidates proposed once per project, `projections explore --sweep` tries the 5 per extractor whose files the window’s changes touched most and lists the rest in `notSwept` with that count (`touched`): say which were left out, and sweep one the person cares about with `-p <id>`, or every one with `--all`.' +
          "TypeScript projections read the repository's installed packages. " +
          "At a change whose JavaScript lockfile differs from the working tree's, a sweep installs that change's own packages, in a workspace with scripts disabled, only with both `--trust` and `--remote`, since the install may download from the registry; " +
          '`--remote` is off unless you pass it or the person\'s user configuration sets `"remote": true`, so ask first, as for `--trust`. ' +
          'The install is kept and runs again only when the lockfile changes, and a trusted sweep reuses one a workspace already holds without `--remote`. ' +
          "Otherwise the sweep borrows the working tree's packages and each such cell says why (an untrusted sweep, or an install refused without `--remote`), so a package added or removed since can fail it (`TS2307`); " +
          'if an install fails, the sweep says why and borrows them instead. ' +
          'A sweep of a large repository can take many minutes, so read the command’s output as it comes rather than waiting for it to end: ' +
          'each line is a JSON object with a `type`, `start` (the changes it sweeps, the `window` they were sampled from, and the candidates in `notSwept`), ' +
          '`cell` (one projection on one change, as it finishes), ' +
          '`projection` (a candidate once it has finished, with its `signal`, `sampled` and `touching`) and last `summary` (the whole result, as `--json` prints it). ' +
          'If the sweep is stopped, the lines it already wrote still hold what it finished; ignore a last line that doesn’t end in a newline, which a sweep killed mid-write can leave.',
        'Report, per projection, the pull requests it changed on and how (for example `#12: 3 added, 1 removed`: a cell’s `counts` has its `entities` and its `relationships` by status, a relationship that only places an item inside another counted with that item, as its picture draws them), ' +
          'why it failed when it did (the sweep gives the extractor’s own report, its summary and first error at a file and line where it knows one, else the first line of its stderr that names a file, ' +
          'then what the run borrowed, such as the working tree’s packages for a change whose lockfile differs, which `--trust` replaces with that change’s own), ' +
          'which ones timed out (say so, and that raising `execution.timeoutMs` would let them finish; never call them quiet), and its `signal`, which ranks the sweep: `rare` (only on structural work: worth a look), `steady` (on some changes, between rare and noisy: also worth a look), `noisy` (on nearly every change: likely noise, so don’t recommend it), ' +
          '`quiet` (never changed here, or only on version updates marked `versionOnly`, such as a dependency or action bump, or only on bot updates), ' +
          '`unknown` (not judged, because fewer than 4 of its sampled changes could be: most of them added, removed or lacked what it describes, such as a workflow present on only 2 of 20 changes (its `presence` counts them), ' +
          'or it was swept on fewer than 4 changes; the text output’s note says which, and in JSON its `presence` counts the changes that lacked what it describes, and a `sampled` below both 4 and its `touching` means it was swept on too few. ' +
          'A projection swept on every change that touches its files (`sampled` equal to `touching`) is judged however few there were, as long as the window holds at least 4 changes and at least one of them could be judged: one that changed on both of the 2 changes to its files among 20 is `rare`, not `unknown`, but one whose only change to its files added what it describes is `unknown`. ' +
          'Report it as not judged, never as `quiet`, and sweep it again on more changes with `--last N`, or `--since` for an older window, and `-p <id>`), or `partial` or `failed` when it failed on some or all changes (with counts such as `failed 13/20`: report those failures, never as `quiet`). ' +
          'A candidate whose every extraction failed, those outside its relevance hints included, has `status` `blocked` and no `signal`: ' +
          'it can’t run here as defined, whatever explore predicted (a repository’s own code generation, a package it never installed). ' +
          'Report its `error`, the first of them, never as ready or quiet; `adopt` skips it, and `-p <id>` sweeps it again once that’s fixed. ' +
          'A projection that fails the same way on 3 consecutive revisions has its other revisions skipped, by the sweep and by `adopt` alike, and each says so in a note. ' +
          'A candidate whose `needs` explore already reports as unmet (an install, such as the repository’s own TypeScript, or a need marked `blocking`) isn’t swept at all: its row is `blocked` with those `needs`, its `error` saying what meets them. ' +
          'Report what it needs and the command that meets it, and offer to run that and sweep it with `-p <id>`, which sweeps it anyway; and the pull requests where several changed. ' +
          'A change Renovate, Dependabot or a release bot made is marked `bot` and counts a quarter as much in the ranking (the sweep says how many there were). ' +
          'Only projections whose definitions list their version attributes in `presentation.versionAttributes`, which explore fills in for the built-in dependency, GitHub Actions and public API projections, can be `versionOnly`, ' +
          "a lockfile update that only moved transitive packages included, and a public API constant that only holds a release version or image reference; a direct dependency's major upgrade always counts, and in any other projection a version that changed counts. " +
          'Neither changes what a projection extracts, compares or draws. ' +
          "A change that added or removed what a projection describes (a cell's `presence`, such as a new workflow) shows every item as added or removed, so it isn't judged, whoever made it: report it as added or removed, not as its item count. " +
          'Recommend projections that show something characteristic of this codebase (the picture a long-time maintainer would recognize as theirs), not just the ones that change least. Don’t add `repository-map` or `code-statistics`, which explore no longer proposes: they only show what Projections can draw, not this codebase. ' +
          'To look at one yourself, draw it: `projections compare <before>..<after> -p <id> --png FILE` (a new file outside the repository).',
        'Ask the person which projections to keep. Never adopt or change CI on your own; a request to set projections up for them is their go-ahead to adopt the few the sweep shows are worth having, so you can show them. Say which you adopted and why.',
        'Adopt what they chose: `projections adopt <id>... --dry-run`, then `projections adopt <id>...`. ' +
          'Both reuse the latest sweep’s results while its changes, the projections’ definitions and the CLI version still match, so adopting right after sweeping extracts nothing again; a note says what was reused. ' +
          'A candidate that can’t be adopted as proposed (a need explore marks `blocking`, or every extraction failed) is left out with a note saying why, and in `--json` in `notAdopted`; the others are still adopted, and adopt exits with status 1. Tell the person which were left out and what each needs. ' +
          'Built-in projections fit standard systems like Actions workflows, database schemas and package dependencies, but rarely cover what’s distinctive about a codebase. Name the characteristic systems they missed (its own registries, extension points, protocols, pipelines) and offer to build projections for them, usually with custom renderers. ' +
          'To build one, run `projections help agents create-projection` and follow what it prints.',
        'Show them each adopted projection yourself: `projections view show -p <id> --choice bookmark:<bookmark>` (or the `open_projection` tool) shows it in the Projections viewer on a pull request it changed on (`projections bookmark list` lists the ones adopt saved) and prints the viewer’s URL. When the person asks to “open it in the inspector” or to “show” a projection, they mean this viewer.',
        'Open that page for them the first time: in your own browser if you have one (Codex’s, for example), else in the system browser by adding `--open`. Give them the bare link only when you can open neither. Later `projections view show` calls change what the open page shows; to show several projections side by side, give each its own page with `--viewer <name>` (the `viewer` input), and open each. ' +
          'In the GitHub Copilot app, use the Projections canvas instead of a browser tab: run `projections canvas install` once, then open the `projections` canvas, which shows the same viewer in the app’s theme (one canvas per viewer name).',
        'Talk them through what each one shows, and remove the definitions of any they don’t want. People who want an editor-integrated experience closer to the code can also use the VS Code extension (**Projections: Explore Repository**, under “Alternate path: the VS Code extension” below).',
        'When they are happy, offer to add Projections to their CI: run `projections help agents ci` and follow what it prints. Commit only if they ask.',
      ],
    )}
${await agentBody('docs/setup/quick-start.md')}`,
    [`${agentsDir}/create-projection.md`]: `${brief(
      'Create a projection',
      ['projections help authoring (packages/cli/templates/SKILL.md)'],
      'This file guides you, a coding agent, to build a Projections projection for this repository: an extractor that reads the system the person described, presented by a renderer that fits it. The person’s request says what the projection should show.',
      [
        `Check the CLI before you run \`projections\` yourself (a command, the viewer or an MCP server; the VS Code extension's tools use the CLI it bundles): \`projections --version\`, and use that installed \`projections\`; never build Projections from source to set up or view projections (only when you're working on Projections itself does its \`AGENTS.md\` say when a source build is needed). If it is missing, install it by following ${install}.`,
        'Scaffold: `projections init <id>`, with a short ID for what the person wants to see (for example `service-map`). ' +
          'It writes the definition, a starter extractor in this project’s toolchain and the projections skill, which holds the guide below, in the skills directory the repository already uses (else `.agents/skills/`), and prints where. ' +
          'Tell the person where it went; if the repository keeps its skills somewhere else, pass `--skills-dir DIR`, and if they don’t want the skill, `--no-skill`. ' +
          'If you are Claude Code, or the person uses it, add `--claude` so Claude Code finds the skill too. ' +
          'Then run the repository’s own formatter and linter on the files it wrote, and install the renderer through the package registry the repository configures (“Make the files the repository’s own” below).',
        'Build the extractor and its renderer using the guide below, aiming for a picture a long-time maintainer recognizes as their codebase (see “Aim for recognition”). ' +
          'For a system characteristic of this codebase, write a custom renderer on the renderer kit (`projections init <id> --renderer custom`); built-ins suit standard systems such as Actions workflows, database schemas or package dependencies. ' +
          'Keep in `data` only facts about each item itself: a count or list of things elsewhere (“files importing this module”) or a line number makes an item modified on changes that didn’t touch it.',
        'Verify: `projections check -p <id> --trust` (or the `check` tool) passes. Fix everything it reports; don’t weaken the projection to make it pass.',
        'Look at it before the person does: draw a real change (`projections compare <before>..<after> -p <id> --trust --definition-revision working-tree --png FILE`); for a custom renderer, check it against the “Visual craft” list below. Fix what fails, redraw and check again.',
        'Show it to the person yourself, then discuss it: open it in the Projections viewer on a change where it says something (`projections view show -p <id> --before <before> --after <after>`, or the `open_projection` tool), in your own browser if you have one or the system browser (`--open`) otherwise, as “Show the person” below says. ' +
          'Tell them what it shows and ask whether it looks like their codebase. If their reaction is lukewarm, treat it as a miss and rework it. Commit only if they ask.',
      ],
    )}
${demoteHeadings(authoring.trim())}
`,
    [`${agentsDir}/ci.md`]: `${brief(
      'Add Projections to CI',
      ['docs/setup/ci.md'],
      'This file guides you, a coding agent, to add the Projections GitHub Action to this repository’s CI, so it projects every pull request and push and uploads the extractions as an artifact, which `projections compare --remote` and viewers compare. Where the step belongs depends on the repository’s CI, so no command writes it: you read the workflows, reason about where it fits, and propose the change for the person to approve.',
      [
        'Check that the repository defines at least one projection: `projections list`. If it defines none, say so and stop: they are adopted with `projections explore` and `projections adopt`, or built with `projections init`. Note which projections it says run repository code (they need `trust: true`), and run `projections doctor` for the toolchains and prepare steps their extractors use.',
        'Read every workflow in `.github/workflows/`: its triggers, default branch, runners, matrices, permissions, path filters, and each job’s setup, install and build steps. If one already runs `githubnext/projections`, say so and stop.',
        'Decide where the step belongs, as “Where it goes” below explains. The default is a step in the job that already sets up the toolchains and installs the dependencies (in a repository with one build, test and lint workflow, that job), after its install, build and test steps, so nothing is installed twice and the step can read what they produced.',
        'Propose a workflow of its own only when no job sets up what the extractors need, every projection only reads files, or the job can’t take the step.',
        'Adapt the step to that job: change its checkout to `persist-credentials: false`; guard the step with `if:` when the workflow runs on events other than `pull_request` and `push`; run it in one matrix entry only; add `working-directory` for a project in a subdirectory.',
        'Keep the default shallow checkout: the step projects only the commit the job checked out and never compares. Only when the person asks for pull request comments, add the pull request workflow ([Pull request comments](#pull-request-comments)) in a workflow of its own, never on this step.',
        'Add `trust: true` only for projections that need it, in a job with read-only permissions and no secrets. Check what the checkout change affects, such as a later step that pushes with the checkout’s credentials, and pick the narrowest fix.',
        'Show the person the diff and why you chose that place over the alternatives, including what it costs (a step before or after the tests) and what it projects (below). Write it only once they agree; never change CI on your own.',
        'Commit only if they ask. After the change is merged, each push and pull request run uploads its commit’s extractions, which `projections compare --remote` and viewers compare.',
      ],
    )}
${await agentBody('docs/setup/ci.md')}`,
  }
  for (const [file, text] of Object.entries(docs)) {
    const dangling = danglingLeadIns(text)
    if (dangling.length) fail(`${file}: a sentence ends with a colon and nothing follows it (line ${dangling.join(', line ')})`)
  }
  return docs
}
