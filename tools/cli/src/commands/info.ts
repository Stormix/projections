// `context`, `map` and `explain`: what this repository is, what is in it, and what owns a file.
import {existsSync, readdirSync, statSync} from 'node:fs'
import {basename, dirname, extname, join} from 'node:path'
import {affected} from '../lib/affected.ts'
import {TOOLS} from '../lib/gates.ts'
import {generatorFor, markedFiles} from '../lib/generated.ts'
import {changedFiles, gitState, resolveBase} from '../lib/git.ts'
import {decisionsDirectory} from '../lib/decision-format.ts'
import {loadSource} from '../lib/decision-records.ts'
import {clip, describe, firstParagraph} from '../lib/markdown.ts'
import {findUnit, type Kind, loadUnits, ownerOf, type Unit} from '../lib/packages.ts'
import {readText, relativeTo} from '../lib/repo.ts'
import {toolchains} from '../lib/toolchains.ts'
import {areaDescriptionLength, contextCommitLength, contextPackagesListed, purposeLength, relatedTestsListed} from '../constants.ts'

/** The kinds of unit whose tests `tools test <unit>` runs with the language's own runner. */
const testedByTools: ReadonlySet<Kind> = new Set(['go', 'dotnet', 'java', 'swift', 'elixir', 'php', 'ruby'])

/** The repository's invariants: its accepted `kind: invariant` decision records (.decisions/), never this CLI. */
export function invariants(root: string): string[] {
  return loadSource({root, directory: decisionsDirectory})
    .decisions.filter(decision => decision.kind === 'invariant' && decision.status === 'accepted')
    .map(decision => decision.title)
}

export interface Area {
  path: string
  packages: number
  description: string
}

/** Top-level directories holding workspaces or crates, each described by its own README or its packages. */
export function areas(root: string, units: readonly Unit[]): Area[] {
  const groups = new Map<string, Unit[]>()
  for (const unit of units) {
    const top = unit.path.replace(/\/.*/su, '')
    groups.set(top, [...(groups.get(top) ?? []), unit])
  }
  return [...groups].map(([path, members]) => {
    const own = existsSync(join(root, path, 'README.md')) ? describe(readText(root, `${path}/README.md`)).description : undefined
    const fallback = members.length === 1 ? members[0]?.description : undefined
    const list = members.map(member => member.path.slice(path.length + 1) || member.path)
    return {path, packages: members.length, description: clip(own ?? fallback ?? list.join(', '), areaDescriptionLength)}
  })
}

export function contextReport(root: string) {
  const units = loadUnits(root)
  const git = gitState(root)
  const base = resolveBase(root)
  const changes = changedFiles(root, base)
  const change = affected(units, changes)
  const tools = toolchains(root)
  const rules = invariants(root)
  const failing = tools.filter(tool => tool.status !== 'ok')
  const next = [
    `${TOOLS} map  — every workspace and crate`,
    ...(failing.length ? [`${TOOLS} doctor  — ${failing.map(tool => tool.name).join(', ')} not as required`] : []),
    ...(changes.length ? [`${TOOLS} affected  — what this change touches`, `${TOOLS} check --affected`, `${TOOLS} test --affected`] : []),
    `${TOOLS} decisions --changed  — the decisions to follow for this change`,
    `${TOOLS} docs search <words>`,
  ]
  return {
    purpose: clip(firstParagraph(readText(root, 'README.md') ?? '') ?? '(README.md has no first paragraph)', purposeLength),
    areas: areas(root, units),
    toolchains: tools.map(tool => ({
      name: tool.name,
      required: tool.required ?? '',
      installed: tool.installed ?? 'missing',
      status: tool.status,
    })),
    git: {
      branch: git.branch ?? 'unknown',
      head: git.head ?? 'unknown',
      dirty: git.dirty,
      untracked: git.untracked,
      base: base ? `${base.ref} (${base.commit.slice(0, contextCommitLength)}, ${base.reason})` : 'none found',
    },
    changed: {
      files: changes.length,
      packages: change.changed.slice(0, contextPackagesListed),
      dependants: change.dependants.length,
      other: change.unowned.length,
    },
    invariants: rules.length ? rules : [`(no kind: invariant records in ${decisionsDirectory}/)`],
    invariantsSource: `${decisionsDirectory}/ (kind: invariant); ${TOOLS} decisions --changed lists them with the decisions this change touches`,
    next,
  }
}

export function mapReport(root: string, filter?: string) {
  const units = loadUnits(root).filter(
    unit => !filter || unit.path.startsWith(filter.replace(/\/$/u, '')) || unit.names.some(name => name.includes(filter)),
  )
  return {
    count: units.length,
    units: units.map(unit => ({
      path: unit.path,
      kind: unit.kinds.join('+'),
      name: unit.names.join(', '),
      description: unit.description ?? '(none)',
      ...(unit.source === 'front-matter' ? {} : {flag: unit.readme ? 'description from first paragraph; add front matter' : 'no README'}),
      dependsOn: unit.dependsOn,
    })),
  }
}

/** Test files beside a source file, and its package's test directories. */
function testsFor(root: string, path: string, unit: Unit | undefined): string[] {
  const found = new Set<string>()
  const directory = dirname(path)
  const stem = basename(path, extname(path)).replace(/\.(?:test|spec)$/u, '')
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) || /(?:^|\/)tests?\//u.test(path)) found.add(path)
  const look = (dir: string) => {
    if (!existsSync(join(root, dir))) return
    for (const entry of readdirSync(join(root, dir))) {
      if (entry.startsWith(`${stem}.`) && /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(entry)) found.add(`${dir}/${entry}`)
      if (entry === `${stem}.rs` && /(?:^|\/)tests$/u.test(dir)) found.add(`${dir}/${entry}`)
    }
  }
  look(directory)
  if (unit) for (const dir of ['test', 'tests', 'browser']) look(`${unit.path}/${dir}`)
  if (path.endsWith('.rs') && existsSync(join(root, path)) && (readText(root, path) ?? '').includes('#[cfg(test)]')) {
    found.add(`${path} (#[cfg(test)] module)`)
  }
  const suites = unit
    ? ['test', 'tests', 'browser']
        .map(dir => `${unit.path}/${dir}`)
        .filter(dir => existsSync(join(root, dir)) && statSync(join(root, dir)).isDirectory())
        .map(dir => `${dir}/`)
    : []
  return [...found, ...suites].slice(0, relatedTestsListed)
}

/** Who generates a file and how to regenerate it: its registered generator, else an unregistered one its header names. */
function generatedBy(generator: ReturnType<typeof generatorFor>, marked: boolean) {
  if (generator) {
    return {
      by: generator.name,
      regenerate: generator.generate.map(command => command.argv.join(' ')).join(' && '),
      note: "Don't edit by hand.",
    }
  }
  return marked
    ? {by: 'unregistered generator (header says generated)', regenerate: 'see the file header', note: "Don't edit by hand."}
    : (false as const)
}

export function explainReport(root: string, target: string) {
  const path = relativeTo(root, target).replace(/^\.\//u, '').replace(/\/$/u, '')
  const units = loadUnits(root)
  const unit = findUnit(units, path) ?? ownerOf(units, path)
  const exists = existsSync(join(root, path))
  const generator = generatorFor(path)
  const marked = !generator && exists && statSync(join(root, path)).isFile() && markedFiles(root, [path]).length > 0
  const checks: string[] = []
  const tests: string[] = []
  const kind = (pattern: RegExp) => pattern.test(path)
  if (generator) checks.push(`${TOOLS} generated check --only ${generator.name}`)
  if (kind(/\.[cm]?[jt]sx?$/u)) checks.push(`${TOOLS} check --only format,lint,typecheck --affected`)
  if (kind(/\.(?:json|ya?ml|css|html)$/u)) checks.push(`${TOOLS} check --only format --affected`)
  if (kind(/\.rs$|Cargo\.toml$/u)) checks.push(`${TOOLS} check --only cargo-fmt,clippy --affected`)
  if (kind(/\.go$|(?:^|\/)go\.mod$/u)) checks.push(`${TOOLS} check --only go --affected`)
  if (kind(/(?:^|[/.])comparator(?:\.test)?\.ya?ml$/u) || kind(/\.md$/u)) checks.push(`${TOOLS} check --only comparators`)
  if (kind(/(?:^|\/)README\.md$/u)) checks.push(`${TOOLS} check --only readmes`)
  if (kind(/\.md$/u)) checks.push(`${TOOLS} check --only links`)
  if (!checks.length) checks.push(`${TOOLS} check --affected`)
  if (unit) {
    if (unit.kinds.includes('npm') && unit.scripts.includes('test')) tests.push(`${TOOLS} test ${unit.path}`)
    if (unit.kinds.includes('crate')) tests.push(`${TOOLS} test ${unit.path} --rust`)
    if (unit.kinds.some(unitKind => testedByTools.has(unitKind))) tests.push(`${TOOLS} test ${unit.path}`)
    if (unit.scripts.includes('test:browser')) tests.push(`${TOOLS} test ${unit.path} --browser chromium-desktop`)
  }
  return {
    path,
    exists,
    owner: unit
      ? {path: unit.path, kind: unit.kinds.join('+'), name: unit.names.join(', '), description: unit.description ?? '(none)'}
      : {
          path: '.',
          kind: 'repository',
          name: 'workspace root',
          description: 'Not inside a workspace or crate: repository configuration, scripts or docs',
        },
    tests: testsFor(root, path, unit),
    generated: generatedBy(generator, marked),
    checks,
    run: tests,
  }
}
