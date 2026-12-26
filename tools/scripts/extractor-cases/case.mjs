// A built-in extractor's end-to-end case (packages/extractors/README.md#end-to-end-cases): a directory
// under `packages/extractors/<id>/tests/cases/` holding `case.yaml`, the repository it examines and the outcome it
// expects. This module finds the cases and reads each one; ../extractor-cases.mjs runs them.
import {existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync} from 'node:fs'
import {basename, dirname, isAbsolute, join, relative, resolve} from 'node:path'
import {parse} from 'yaml'
import {requirement} from './toolchains.mjs'

/** Where an extractor's cases are, below its directory. */
export const CASES = 'tests/cases'

/** The file that describes a case. */
export const CASE_FILE = 'case.yaml'

/** The sides of a comparison case, in order. */
export const SIDES = ['before', 'after']

/** A case's name: lowercase words joined by hyphens. */
const NAME = /^[a-z0-9][a-z0-9-]*$/u

/** The fields `case.yaml` may have. */
const FIELDS = new Set(['description', 'requires', 'trust', 'inputs', 'execution', 'repository', 'expected'])

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `path` with every symbolic link in it resolved; for a path that doesn't exist yet, its nearest existing directory's. */
function real(path) {
  try {
    return realpathSync(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(real(parent), basename(path))
  }
}

/** Whether `path` is `directory` or inside it, once symbolic links in either are resolved. */
export function inside(directory, path) {
  const between = relative(real(directory), real(path))
  return between === '' || (!between.startsWith('..') && !isAbsolute(between))
}

/**
 * The symbolic links at or below `path`, relative to `root`. A case holds none: copied, a link would point back into the
 * checkout, so the run would write there, and what it names would put a machine's path in what the case expects.
 */
export function symbolicLinks(root, path) {
  const found = lstatSync(path, {throwIfNoEntry: false})
  if (found?.isSymbolicLink()) return [relative(root, path)]
  else if (!found?.isDirectory()) return []
  return readdirSync(path)
    .toSorted()
    .flatMap(name => symbolicLinks(root, join(path, name)))
}

/**
 * The symbolic links in the extractor's `tests` directory, outside its cases, that the runner's copy can't keep inside
 * itself: absolute, or relative to somewhere outside `tests`. Copied, one would lead a run back into the checkout (a
 * repository named through it would get its definition and Git there).
 */
export function escapingLinks(root, tests) {
  const cases = join(tests, 'cases')
  return symbolicLinks(root, tests).filter(link => {
    const path = join(root, link)
    // A case's own links are its problem alone (readCase).
    if (insideText(cases, path)) return false
    const target = readlinkSync(path)
    return isAbsolute(target) || !insideText(tests, resolve(dirname(path), target))
  })
}

/** Whether `path` is `directory` or inside it, as written, without resolving links. */
function insideText(directory, path) {
  const between = relative(directory, path)
  return between === '' || (!between.startsWith('..') && !isAbsolute(between))
}

/** [`escapingLinks`] of each extractor's tests directory, found once. */
const escaping = new Map()

/** Every case directory of `root`'s built-in extractors, by extractor and then name: `{extractor, name, directory}`. */
export function discover(root) {
  const extractors = join(root, 'packages/extractors')
  const found = []
  for (const extractor of readdirSync(extractors).toSorted()) {
    const cases = join(extractors, extractor, CASES)
    if (!existsSync(cases)) continue
    for (const name of readdirSync(cases).toSorted()) {
      if (statSync(join(cases, name)).isDirectory()) found.push({extractor, name, directory: join(cases, name)})
    }
  }
  return found
}

/**
 * The expected files of one side of a case (`side` undefined for a case of one repository): its extraction, its failure
 * and its warnings, `expected[-<side>][-failure|-warnings].json`; the extraction at `extraction` instead when case.yaml
 * names where it is (`shared`, as a renderer's scenario fixture is).
 */
function expectedFiles(directory, side, extraction) {
  const stem = side === undefined ? 'expected' : `expected-${side}`
  return {
    extraction: extraction ?? join(directory, `${stem}.json`),
    shared: extraction !== undefined,
    failure: join(directory, `${stem}-failure.json`),
    warnings: join(directory, `${stem}-warnings.json`),
  }
}

const REPOSITORY_SHAPE = 'repository is a path, or before and after with a path each'

/** The repositories a case examines, by side: `repository` in case.yaml, else `before/` and `after/`, else `repo/`. */
function repositories(directory, repository, problems) {
  if (typeof repository === 'string') return [{side: undefined, path: resolve(directory, repository)}]
  if (isObject(repository)) {
    const extra = Object.keys(repository).filter(key => !SIDES.includes(key))
    if (extra.length || SIDES.some(side => typeof repository[side] !== 'string')) {
      problems.push(REPOSITORY_SHAPE)
      return []
    }
    return SIDES.map(side => ({side, path: resolve(directory, repository[side])}))
  }
  if (repository !== undefined) {
    problems.push(REPOSITORY_SHAPE)
    return []
  }
  if (SIDES.every(side => existsSync(join(directory, side)))) return SIDES.map(side => ({side, path: join(directory, side)}))
  return [{side: undefined, path: join(directory, 'repo')}]
}

/** Where `expected` in case.yaml says each side's extraction is, checked against the sides the case has. */
function sharedExtractions(expected, sides, problems) {
  if (expected === undefined) return {}
  const keys = sides.length === 1 ? ['extraction'] : SIDES
  if (!isObject(expected) || Object.keys(expected).some(key => !keys.includes(key) || typeof expected[key] !== 'string')) {
    problems.push(`expected maps ${keys.join(' and ')} to the file that holds the expected extraction`)
    return {}
  }
  return expected
}

/** case.yaml's mapping, with what keeps it from being read among `problems`. */
function specification(file, problems) {
  if (!existsSync(file)) {
    problems.push(`it has no ${CASE_FILE}`)
    return {}
  }
  let spec
  try {
    spec = parse(readFileSync(file, 'utf8'))
  } catch (error) {
    problems.push(`${CASE_FILE} isn't YAML: ${error.message}`)
    return {}
  }
  if (isObject(spec)) return spec
  problems.push(`${CASE_FILE} isn't a mapping`)
  return {}
}

/** The toolchains `requires` names, with each one it can't read among `problems`. */
function requirements(requires, problems) {
  if (requires === undefined) return []
  if (!Array.isArray(requires)) {
    problems.push('requires is a list')
    return []
  }
  return requires.flatMap(text => {
    try {
      return [requirement(text)]
    } catch (error) {
      problems.push(error.message)
      return []
    }
  })
}

/**
 * The case in `found` (a [`discover`] entry) as the runner runs it, with `problems` naming what's wrong with its
 * case.yaml or layout; a case with problems fails without running.
 */
export function readCase(root, found) {
  const {extractor, name, directory} = found
  const problems = []
  const tests = join(root, 'packages/extractors', extractor, 'tests')
  if (!NAME.test(name)) problems.push(`its name, ${name}, isn't lowercase words joined by hyphens`)
  const spec = specification(join(directory, CASE_FILE), problems)
  for (const key of Object.keys(spec)) if (!FIELDS.has(key)) problems.push(`${CASE_FILE} has an unknown field, ${key}`)
  if (typeof spec.description !== 'string' || !spec.description.trim()) problems.push(`${CASE_FILE} has no description`)
  if (spec.trust !== undefined && typeof spec.trust !== 'boolean') problems.push('trust is true or false')
  for (const field of ['inputs', 'execution']) {
    if (spec[field] !== undefined && !isObject(spec[field])) problems.push(`${field} is a mapping`)
  }
  const requires = requirements(spec.requires, problems)
  const sides = repositories(directory, spec.repository, problems)
  for (const {path} of sides) {
    if (!inside(tests, path)) problems.push(`its repository, ${relative(root, path)}, isn't in ${relative(root, tests)}`)
    else if (!existsSync(path)) problems.push(`its repository, ${relative(root, path)}, doesn't exist`)
  }
  const links = [...new Set([directory, ...sides.map(({path}) => path)].flatMap(path => symbolicLinks(root, path)))]
  for (const link of links) problems.push(`${link} is a symbolic link: a case's files and repositories are plain files and directories`)
  if (!escaping.has(tests)) escaping.set(tests, existsSync(tests) ? escapingLinks(root, tests) : [])
  for (const link of escaping.get(tests)) {
    problems.push(`${link} is a symbolic link out of ${relative(root, tests)}, which a case's copy of it can't keep inside itself`)
  }
  const shared = sharedExtractions(spec.expected, sides, problems)
  const resolved = sides.map(({side, path}) => {
    const named = shared[side ?? 'extraction']
    const extraction = named === undefined ? undefined : resolve(directory, named)
    if (extraction !== undefined && !inside(root, extraction)) problems.push(`expected names ${named}, outside the repository`)
    return {side, repository: path, expected: expectedFiles(directory, side, extraction)}
  })
  return {
    id: `${extractor}/${name}`,
    extractor,
    name,
    directory,
    tests,
    description: typeof spec.description === 'string' ? spec.description.trim() : '',
    requires,
    trust: spec.trust === true,
    inputs: isObject(spec.inputs) ? spec.inputs : {},
    execution: isObject(spec.execution) ? spec.execution : undefined,
    sides: resolved,
    comparison: resolved.length === SIDES.length ? join(directory, 'expected-comparison.json') : undefined,
    problems,
  }
}

/** The cases of `cases` that `extractors` (IDs) and `filter` (a substring of `<extractor>/<case>`) select. */
export function select(cases, {extractors, filter} = {}) {
  return cases.filter(
    testCase => (!extractors?.length || extractors.includes(testCase.extractor)) && (filter === undefined || testCase.id.includes(filter)),
  )
}
