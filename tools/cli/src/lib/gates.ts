// The repository's gates, as `npm run check` and CI run them, and a runner that summarises each one.
import type {Affected} from './affected.ts'
import {TOOLS} from './invocation.ts'
import {cliBinary, unmet} from './needs.ts'
import {linkProblems} from './links.ts'
import {decisionProblems} from './decisions.ts'
import {dotnetPlan} from './dotnet.ts'
import {javaPlan} from './java.ts'
import {affectedCrates, serdeJsonGate} from './rust-gates.ts'
import {inDependencyOrder, npmName, readmeProblems, type Unit, unitsAt} from './packages.ts'
import {parseConsidered, parseFormatCheck, parseProblems, parseStalePages, tail, type Problem} from './problems.ts'
import {display, onPath, posix, run, type Command} from './repo.ts'
import {fastTypecheck, lintPlan, npm} from './typed-gates.ts'
import {versionProblems} from './release-check.ts'
import {changelogProblems, fragmentDirectory, fragmentFiles} from './changelog.ts'
import {releaseSince} from './release-fragments.ts'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {filesShownPerCommand, gateProblemLimit, goToolOutputBytes} from '../constants.ts'
import {join} from 'node:path'

export {TOOLS}

export interface GateContext {
  root: string
  units: readonly Unit[]
  affected?: Affected | undefined
  files?: readonly string[] | undefined
  /** `check --fast`: only what changed, without building it or its dependants. */
  fast?: boolean | undefined
  /** The commit the change is compared with (`--since`, else the merge base), when there is one. */
  base?: string | undefined
}

/** What a check done in process found: problems fail it; warnings are reported and don't. */
export type Findings = Problem[] | {problems: Problem[]; warnings: Problem[]}

/** Commands to run (`note` says what they leave out), a reason to skip, or a check done in process. */
export type Plan = ({commands: Command[]; note?: string} | {skip: string} | {internal: () => Findings}) & {waitingFor?: string[]}

export interface Gate {
  name: string
  description: string
  /** Gates that must pass first. */
  after?: string[]
  /** Run only when asked for (`--only`, or a flag). */
  optional?: boolean
  /** Cheap: part of `check --fast`, which builds and tests nothing. */
  fast?: boolean
  plan: (context: GateContext) => Plan
  parse?: (output: string, root: string) => Problem[]
  /** The command that fixes this gate's failures, when one does. */
  fix?: string
}

/** Workspaces the change touches (changed and dependants) with `script`, in dependency order. */
function affectedWorkspaces(context: GateContext, script: string): Unit[] {
  const affected = context.affected
  if (!affected) return []
  const paths = inDependencyOrder(context.units, [...affected.changed, ...affected.dependants])
  return unitsAt(context.units, paths).filter(unit => unit.kinds.includes('npm') && unit.scripts.includes(script))
}

function workspaceCommands(context: GateContext, script: string): Plan {
  const units = affectedWorkspaces(context, script)
  return units.length
    ? {commands: units.map(unit => npm('run', script, '--workspace', npmName(unit)))}
    : {skip: `no affected workspace has a ${script} script`}
}

/** The Go modules to check: every one, or those the change touches. */
const goModules = (context: GateContext) =>
  context.units.filter(unit => unit.kinds.includes('go') && (!context.affected || context.affected.changed.includes(unit.path)))

/** A release (the release version differs from the base's) leaves no fragment in changelog.d/; any other change passes. */
function releaseFragmentsPlan(context: GateContext): Plan {
  if (!context.base) return {skip: 'no base commit to compare the release version with'}
  const release = releaseSince(context.root, context.base)
  if (!release) return {skip: 'not a release: the release version is unchanged'}
  return {
    internal: () =>
      fragmentFiles(context.root).map(file => ({
        file,
        line: undefined,
        message: `This change releases ${release.to} (from ${release.from}), but this fragment is still in ${fragmentDirectory}/: it merged after the release's bump, so its change would ship in ${release.to} without its note. Run ${TOOLS} version ${release.to} again on the release branch to fold it into CHANGELOG.md`,
      })),
  }
}

/** gofmt and go vet over each Go module, as problems; without Go, a problem in CI and a skip elsewhere. */
function goPlan(context: GateContext): Plan {
  const modules = goModules(context)
  if (!modules.length) return {skip: context.affected ? 'no Go module changed' : 'no Go module'}
  if (!onPath('go')) {
    if (!process.env.CI) return {skip: 'needs Go (https://go.dev/dl/)'}
    return {internal: () => [{file: undefined, line: undefined, message: 'Go is not installed, so the Go modules went unchecked'}]}
  }
  return {
    internal: () =>
      modules.flatMap(unit => {
        const options = {cwd: join(context.root, unit.path), encoding: 'utf8', maxBuffer: goToolOutputBytes} as const
        const unformatted = spawnSync('gofmt', ['-l', '.'], options)
        const vet = spawnSync('go', ['vet', './...'], options)
        const failed = (tool: string, ran: typeof vet): Problem[] => {
          if (ran.status === 0) return []
          const output = ran.error ? ran.error.message : ran.stderr
          const problems = parseProblems(output, context.root, unit.path)
          return problems.length ? problems : [{file: unit.path, line: undefined, message: `${tool} failed: ${output.trim()}`}]
        }
        return [
          ...unformatted.stdout
            .split('\n')
            .filter(Boolean)
            .map(file => ({
              file: `${unit.path}/${posix(file)}`,
              line: 1,
              message: `not formatted as gofmt formats it (${TOOLS} fix --only gofmt)`,
            })),
          ...failed('gofmt', unformatted),
          ...failed('go vet', vet),
        ]
      }),
  }
}

export const gates: Gate[] = [
  {
    name: 'boundaries',
    fast: true,
    description: 'Dependency and import boundaries (npm run check:boundaries)',
    plan: () => ({commands: [npm('run', '--silent', 'check:boundaries')]}),
  },
  {
    name: 'casing',
    fast: true,
    description: 'No style recases text: data verbatim, human text in sentence case (npm run check:casing)',
    plan: () => ({commands: [npm('run', '--silent', 'check:casing')]}),
  },
  {
    name: 'portability',
    fast: true,
    description: 'Shipped code makes no operating-system assumptions beyond .portability.yaml (npm run check:portability)',
    plan: () => ({commands: [npm('run', '--silent', 'check:portability')]}),
  },
  {
    name: 'silent-failures',
    fast: true,
    description: 'No caught failure reads as absence beyond the probes in .silent-failures.yaml (npm run check:silent-failures)',
    plan: () => ({commands: [npm('run', '--silent', 'check:silent-failures')]}),
  },
  {
    name: 'network',
    fast: true,
    description: 'The CLI starts gh and Git fetches only through its network gate (npm run check:network)',
    plan: () => ({commands: [npm('run', '--silent', 'check:network')]}),
  },
  {
    name: 'styles',
    fast: true,
    description:
      'Host stylesheets restyle the shared stage through its paneEdge and custom properties, never with !important (npm run check:styles)',
    plan: () => ({commands: [npm('run', '--silent', 'check:styles')]}),
  },
  {
    name: 'change-hues',
    fast: true,
    description:
      'Renderers built on the kit color changes only through its change marks, beyond .change-hues.yaml (npm run check:change-hues)',
    plan: () => ({commands: [npm('run', '--silent', 'check:change-hues')]}),
  },
  {
    name: 'icons',
    fast: true,
    description: 'The product icons and their generated outputs are current (npm run check:icons)',
    plan: () => ({commands: [npm('run', '--silent', 'check:icons')]}),
    fix: 'npm run icons',
  },
  {
    name: 'social-preview',
    fast: true,
    description: 'The repository social preview images are current (npm run check:social-preview)',
    plan: () => ({commands: [npm('run', '--silent', 'check:social-preview')]}),
    fix: 'npm run social-preview',
  },
  {
    name: 'considered',
    fast: true,
    description:
      'File size, line length, code lines and complexity against .considered.yaml, each variance at its file’s actual value (npm run check:considered)',
    plan: () => ({commands: [{argv: ['node', 'tools/scripts/considered.mjs', 'check', '--json']}]}),
    parse: (output, root) => {
      const violations = parseConsidered(output)
      return violations.length ? violations : parseProblems(output, root)
    },
    fix: 'node tools/scripts/considered.mjs lower',
  },
  {
    name: 'machines',
    fast: true,
    description:
      'No file gains an implicit lifecycle over its baseline, and every state machine has an explore test (npm run check:machines)',
    plan: () => ({commands: [npm('run', '--silent', 'check:machines')]}),
    fix: 'node tools/scripts/check-machines.mjs --update',
  },
  {
    name: 'built-ins',
    fast: true,
    description:
      'Each built-in is a thin composition of public, typed utilities, or still pending in .built-ins.yaml, which only shrinks; extractor libraries follow the stage rules or are pending in .built-ins/stages-pending.json (npm run check:built-ins)',
    // The base revision is what pending may only shrink from.
    plan: context => ({
      commands: [
        // Every check-built-ins*.test.mjs: node --test expands the pattern itself.
        {argv: ['node', '--test', 'tools/scripts/check-built-ins*.test.mjs']},
        {argv: ['node', 'tools/scripts/check-built-ins.mjs', ...(context.base ? ['--base', context.base] : [])]},
      ],
    }),
  },
  {
    name: 'tsdoc',
    description: 'Every public TypeScript symbol has a documentation comment (npm run check:tsdoc)',
    plan: context =>
      context.affected && !context.affected.kinds.some(kind => kind === 'ts' || kind === 'manifests')
        ? {skip: 'no TypeScript or manifest changed'}
        : {commands: [npm('run', '--silent', 'check:tsdoc')]},
  },
  {
    name: 'lockfile',
    fast: true,
    description: 'Lockfile registry URLs (npm run check:lockfile)',
    plan: context =>
      context.affected && !context.affected.kinds.includes('manifests')
        ? {skip: 'no manifest changed'}
        : {commands: [npm('run', '--silent', 'check:lockfile')]},
    fix: 'node tools/scripts/lockfile-registry.mjs --fix',
  },
  {
    name: 'readmes',
    fast: true,
    description: 'Every workspace and crate README has a front matter description (npm run check:readmes)',
    plan: context => ({internal: () => readmeProblems(context.units)}),
  },
  {
    name: 'decisions',
    fast: true,
    description:
      'Decision records (.decisions/) have valid front matter, unique IDs and supersession named on both sides, and .decisions/README.md lists their invariants (npm run check:decisions); a paths glob that matches nothing is a warning',
    plan: context => ({internal: () => decisionProblems(context.root)}),
    fix: 'node tools/scripts/decisions.mjs',
  },
  {
    name: 'links',
    fast: true,
    description: 'Relative Markdown links and anchors resolve, and docs/ pages named in source exist (npm run check:links)',
    plan: context => ({internal: () => linkProblems(context.root)}),
  },
  {
    name: 'versions',
    fast: true,
    description:
      'Every shipped manifest, their dependencies on each other and both lockfiles carry the release version (npm run check:versions)',
    plan: context => ({internal: () => versionProblems(context.root).map(({file, line, message}) => ({file, line, message}))}),
    fix: `${TOOLS} version <version>`,
  },
  {
    name: 'changelog',
    fast: true,
    description:
      'Every changelog fragment in changelog.d/ names a section and holds one-line list items, and CHANGELOG.md has no Unreleased section (npm run check:changelog)',
    plan: context => ({internal: () => changelogProblems(context.root)}),
    fix: `${TOOLS} changelog`,
  },
  {
    name: 'release-fragments',
    fast: true,
    description:
      'A change to the release version (a release) leaves no fragment in changelog.d/, so none merged after its bump misses its notes (npm run check:release-fragments)',
    plan: releaseFragmentsPlan,
    fix: `${TOOLS} version <version>`,
  },
  {
    name: 'format',
    fast: true,
    description: 'Formatting (npm run format:check)',
    // The whole repository, as CI checks it, even with --fast or --affected: it takes under a second, and a list of
    // changed files can only drift from what CI checks (Markdown went unchecked when the list filtered by extension).
    plan: () => ({commands: [npm('run', '--silent', 'format:check')]}),
    parse: parseFormatCheck,
    fix: `${TOOLS} fix --only format`,
  },
  {
    name: 'cargo-fmt',
    fast: true,
    description: 'Rust formatting (cargo fmt --check)',
    plan: context =>
      context.affected && !context.affected.kinds.includes('rust')
        ? {skip: 'no Rust changed'}
        : {commands: [{argv: ['cargo', 'fmt', '--all', '--', '--check']}]},
    fix: `${TOOLS} fix --only cargo-fmt`,
  },
  {
    name: 'go',
    fast: true,
    description: 'Go modules are formatted as gofmt formats them and pass go vet (npm run check:go)',
    plan: goPlan,
    fix: `${TOOLS} fix --only gofmt`,
  },
  {
    name: 'dotnet',
    fast: true,
    description:
      '.NET solutions build with warnings as errors and their lock files, and are formatted as dotnet format formats them (npm run check:dotnet)',
    plan: dotnetPlan,
    fix: `${TOOLS} fix --only dotnet-format`,
  },
  {
    name: 'java',
    fast: true,
    description: 'Java projects compile for Java 17, every lint an error; the Maven repository packs and proves (npm run check:java)',
    plan: javaPlan,
  },
  {
    name: 'build',
    description: 'Build every workspace in dependency order (npm run build)',
    plan: context => (context.affected ? workspaceCommands(context, 'build') : {commands: [npm('run', 'build')]}),
  },
  {
    name: 'notices',
    description:
      "notices/notices.json covers exactly the locked versions of the crates that ship no license files, and notices/README.md's table is current (npm run check:notices)",
    // The build fetches the crate sources it reads license files from.
    after: ['build'],
    plan: context =>
      context.affected &&
      !context.affected.kinds.includes('rust') &&
      !(context.files ?? []).some(path => /^notices\/|^tools\/scripts\/(?:crate-)?notices\.mjs$|^dist-workspace\.toml$/u.test(path))
        ? {skip: 'no crate, notices or release target changed'}
        : {commands: [npm('run', '--silent', 'check:notices')]},
  },
  serdeJsonGate,
  {
    name: 'comparators',
    description: 'Comparator files and docs examples against the schema and the rules interpreter (npm run check:comparators)',
    after: ['build'],
    plan: context =>
      context.affected && !context.affected.kinds.some(kind => kind === 'comparators' || kind === 'docs')
        ? {skip: 'no comparator, schema or docs change'}
        : {commands: [npm('run', '--silent', 'check:comparators')]},
  },
  {
    name: 'structural-rules',
    description:
      "The repository's own structural rules (.github/projections/*/rules.yaml) enforced on the working tree with the built CLI (projections enforce)",
    after: ['build'],
    plan: context => {
      if (context.affected?.kinds.every(kind => kind === 'docs')) return {skip: 'documentation alone'}
      if (!existsSync(join(context.root, cliBinary))) return {skip: 'needs the built CLI: npm run build'}
      return {commands: [{argv: [cliBinary, 'enforce', '--trust']}]}
    },
  },
  {
    name: 'typecheck',
    fast: true,
    description: 'Unfiltered TypeScript in every workspace (npm run typecheck); with --fast, only the changed workspaces',
    after: ['build'],
    plan: context => {
      if (context.fast) return fastTypecheck(context)
      return context.affected ? workspaceCommands(context, 'typecheck') : {commands: [npm('run', 'typecheck')]}
    },
  },
  {
    name: 'lint',
    fast: true,
    description: 'ESLint with type information, a process per workspace (npm run lint); with --fast, only the changed files',
    // Type-aware rules read the dependencies' built declarations, as the typecheck does.
    after: ['build'],
    plan: lintPlan,
  },
  {
    name: 'docs',
    description: 'Generated reference pages are current (npm run docs:check)',
    after: ['build'],
    plan: context => {
      if (
        context.affected &&
        !context.affected.regenerate.some(generator => generator.name === 'reference-docs' || generator.name === 'builtin-docs') &&
        !(context.files ?? []).some(path => /^docs\/(?:reference|agents|builtins)\//u.test(path))
      ) {
        return {skip: 'no reference docs source changed'}
      }
      const missing = unmet(context.root, ['nightly'])
      if (missing.length) return {skip: `needs the pinned nightly: ${missing[0]?.fix}`}
      if (!existsSync(join(context.root, cliBinary))) return {skip: 'needs the built CLI: npm run build'}
      return {commands: [npm('run', '--silent', 'docs:check')]}
    },
    parse: (output, root) => [...parseStalePages(output), ...parseProblems(output, root)],
    fix: `${TOOLS} fix --only reference-docs`,
  },
  {
    name: 'cargo-check',
    fast: true,
    description:
      'Rust compiles, tests included (cargo check --all-targets): the changed crates with --fast, the affected ones with --affected',
    optional: true,
    plan: context => {
      if (context.affected && !context.affected.kinds.includes('rust')) return {skip: 'no Rust changed'}
      // The workspace manifest, lockfile and toolchain belong to no crate and affect every one.
      const everything = (context.files ?? []).some(path => /^(?:Cargo\.(?:toml|lock)|rust-toolchain\.toml)$/u.test(path))
      const crates = context.affected && !everything ? affectedCrates(context, context.fast) : []
      if (context.affected && !everything && !crates.length) return {skip: 'no crate changed'}
      return {
        commands: [
          {
            argv: [
              'cargo',
              'check',
              ...(crates.length ? crates.flatMap(crate => ['-p', crate]) : ['--workspace']),
              '--all-targets',
              '--locked',
              '--message-format',
              'short',
            ],
          },
        ],
      }
    },
  },
  {
    name: 'clippy',
    description: 'Clippy with warnings denied (part of npm run test:rust)',
    optional: true,
    plan: context => {
      if (context.affected && !context.affected.kinds.includes('rust')) return {skip: 'no Rust changed'}
      const crates = context.affected ? affectedCrates(context) : []
      return {
        commands: [
          {
            argv: [
              'cargo',
              'clippy',
              ...(crates.length ? crates.flatMap(crate => ['-p', crate]) : ['--workspace']),
              '--all-targets',
              '--locked',
              '--message-format',
              'short',
              '--',
              '-D',
              'warnings',
            ],
          },
        ],
      }
    },
  },
]

export interface GateResult {
  gate: string
  status: 'pass' | 'fail' | 'skip'
  durationMs?: number
  waitingFor?: string[]
  commands?: string[]
  reason?: string
  problems?: Problem[]
  moreProblems?: number
  tail?: string[]
  fix?: string
}

/** Bounds a problem list for output. */
export function bound(problems: readonly Problem[], limit: number): {problems: Problem[]; moreProblems?: number} {
  return problems.length > limit ? {problems: problems.slice(0, limit), moreProblems: problems.length - limit} : {problems: [...problems]}
}

/** A command for display, with long file lists shortened. */
export function abbreviate(command: Command, keep = filesShownPerCommand): string {
  const files = command.argv.filter(word => /\.\w+$/u.test(word) && !word.startsWith('-'))
  if (files.length <= keep) return display(command)
  const shown = new Set(files.slice(0, keep))
  const argv = command.argv.filter(word => !files.includes(word) || shown.has(word))
  return `${display({...command, argv})} … (+${files.length - keep} files)`
}

export async function runGate(
  gate: Gate,
  context: GateContext,
  options: {limit?: number; progress?: (line: string) => void} = {},
): Promise<GateResult> {
  const plan = gate.plan(context)
  const {waitingFor} = plan
  const waiting = waitingFor && waitingFor.length > 0 ? {waitingFor} : {}
  if ('skip' in plan) return {gate: gate.name, status: 'skip', reason: plan.skip, ...waiting}
  const started = Date.now()
  if ('internal' in plan) {
    const found = plan.internal()
    const {problems, warnings} = Array.isArray(found) ? {problems: found, warnings: []} : found
    const shown = warnings.slice(0, options.limit ?? gateProblemLimit)
    return {
      gate: gate.name,
      status: problems.length ? 'fail' : 'pass',
      durationMs: Date.now() - started,
      ...(problems.length ? bound(problems, options.limit ?? gateProblemLimit) : {}),
      ...(shown.length ? {reason: `warnings: ${shown.map(warning => `${warning.file ?? ''}: ${warning.message}`).join('; ')}`} : {}),
      ...(problems.length && gate.fix ? {fix: gate.fix} : {}),
    }
  }
  const commands: string[] = []
  for (const command of plan.commands) {
    options.progress?.(`  $ ${command.argv.join(' ')}`)
    const ran = await run(context.root, command)
    commands.push(abbreviate(command))
    if (ran.exitCode !== 0) {
      const problems = ran.missing
        ? [{file: undefined, line: undefined, message: `${ran.missing} is not installed or not on PATH`}]
        : (gate.parse ?? parseProblems)(ran.output, context.root)
      return {
        gate: gate.name,
        status: 'fail',
        durationMs: Date.now() - started,
        commands,
        ...bound(problems, options.limit ?? gateProblemLimit),
        ...(problems.length ? {} : {tail: tail(ran.output)}),
        ...(gate.fix ? {fix: gate.fix} : {}),
        ...(plan.note ? {reason: plan.note} : {}),
        ...waiting,
      }
    }
  }
  return {
    gate: gate.name,
    status: 'pass',
    durationMs: Date.now() - started,
    commands,
    ...(plan.note ? {reason: plan.note} : {}),
    ...waiting,
  }
}
