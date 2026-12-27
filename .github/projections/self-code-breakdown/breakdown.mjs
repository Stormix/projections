// Code breakdown, part of extract.mjs: every counted file's lines by category, language and verification, summed per
// area, as one graph/v0 extraction's entities and metadata. The whole project's totals are no entity of their own:
// they are the areas' sum, which the renderer adds up, so they never change apart from the areas that make them.
import {BINARY_EXTENSIONS, BUILD_DIRECTORIES, CATEGORIES, MAX_FILE_BYTES, OTHER_KINDS, RULES, VERIFICATION_LEVELS} from './constants.mjs'
import {classifyPath, extensionOf, isGenerated, languageOf} from './classify.mjs'
import {codeShape, counts} from './shape.mjs'
import {rustTestLines, verusLines} from './rust.mjs'
import {discoverAreas, groupOf, labelOf} from './areas.mjs'
import {mutationChecked, propertyTested, verusCrates} from './verification.mjs'

/** The verification levels an entity records: unverified is the rest of its product lines. */
const VERIFIED_LEVELS = VERIFICATION_LEVELS.filter(level => level !== 'unverified')

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function emptyTotals() {
  return {
    ...Object.fromEntries(CATEGORIES.map(category => [category, 0])),
    ...Object.fromEntries(VERIFICATION_LEVELS.map(level => [level, 0])),
    languages: {},
    otherKinds: {},
    propertySuites: [],
  }
}

/** One file's counted lines: `{category, kind, language, lines, test, levels}` (`test` its inline test lines). */
export function countFile(file, text, {area, proved, mutation, property}) {
  const language = languageOf(file)
  const path = classifyPath(file, area)
  // A generated header outranks every path rule, as `generated` is the first rule (constants.mjs `RULES`).
  const {category, kind} = isGenerated(text) ? {category: 'other', kind: 'generated'} : path
  const lines = codeShape(text, language)
  const levels = Object.fromEntries(VERIFICATION_LEVELS.map(level => [level, 0]))
  if (category !== 'product') return {category, kind, language, lines: lines.filter(counts).length, test: 0, levels}
  const tests = language === 'Rust' ? rustTestLines(lines) : new Set()
  const verus = language === 'Rust' && proved ? verusLines(lines) : new Set()
  let product = 0
  let test = 0
  lines.forEach((line, index) => {
    if (!counts(line)) return
    if (tests.has(index)) {
      test += 1
      return
    }
    product += 1
    if (verus.has(index)) levels.proved += 1
    else if (mutation) levels.mutationChecked += 1
    else if (property) levels.propertyTested += 1
    else levels.unverified += 1
  })
  return {category, kind, language, lines: product, test, levels}
}

function add(totals, counted) {
  totals[counted.category] += counted.lines
  totals.test += counted.test
  for (const level of VERIFICATION_LEVELS) totals[level] += counted.levels[level]
  if (counted.category === 'product' && counted.lines) {
    totals.languages[counted.language] = (totals.languages[counted.language] ?? 0) + counted.lines
  }
  if (counted.kind) totals.otherKinds[counted.kind] = (totals.otherKinds[counted.kind] ?? 0) + counted.lines
}

/**
 * An area's totals as entity data: its lines by category, its product lines by verification beyond
 * unverified (the rest), the languages of its product code by name, and its other lines by kind.
 */
function data(totals) {
  const otherKinds = OTHER_KINDS.filter(kind => totals.otherKinds[kind]).map(kind => [kind, totals.otherKinds[kind]])
  return {
    ...Object.fromEntries(CATEGORIES.map(category => [category, totals[category]])),
    ...Object.fromEntries(VERIFIED_LEVELS.map(level => [level, totals[level]])),
    languages: Object.keys(totals.languages).toSorted(byText),
    otherKinds: Object.fromEntries(otherKinds),
    ...(totals.propertySuites.length ? {propertySuites: totals.propertySuites} : {}),
  }
}

/**
 * The extraction for a project's `files` (project-relative, as the runner lists them), `read` reading one file's text
 * (`undefined` when it can't) and `size` its size in bytes.
 */
export function breakdown({files, read, size}) {
  const {areaOf} = discoverAreas(files, file => read(file))
  const verus = verusCrates(files)
  const mutation = mutationChecked(file => read(file))
  const testsByPath = file => classifyPath(file, areaOf(file)).category === 'test'
  const rust = files.filter(file => extensionOf(file) === 'rs')
  const property = propertyTested(rust, file => read(file) ?? '', testsByPath)

  const areas = new Map()
  const skipped = {binary: 0, build: 0, large: 0, unreadable: 0}
  for (const file of files) {
    if (
      file
        .split('/')
        .slice(0, -1)
        .some(directory => BUILD_DIRECTORIES.has(directory))
    ) {
      skipped.build += 1
      continue
    }
    if (BINARY_EXTENSIONS.has(extensionOf(file))) {
      skipped.binary += 1
      continue
    }
    if (size(file) > MAX_FILE_BYTES) {
      skipped.large += 1
      continue
    }
    const text = read(file)
    if (text === undefined) {
      skipped.unreadable += 1
      continue
    }
    const area = areaOf(file)
    if (!areas.has(area)) areas.set(area, emptyTotals())
    add(
      areas.get(area),
      countFile(file, text, {area, proved: verus.has(file), mutation: mutation.has(file), property: property.files.has(file)}),
    )
  }
  for (const suite of property.suites) areas.get(areaOf(suite))?.propertySuites.push(suite)

  const entities = [...areas]
    .filter(([, totals]) => CATEGORIES.some(category => totals[category] > 0))
    .toSorted(([a], [b]) => byText(a, b))
    .map(([area, totals]) => ({
      id: `area:${area}`,
      kind: 'area',
      label: labelOf(area),
      data: {path: area, group: groupOf(area), ...data(totals)},
    }))

  return {
    entities,
    metadata: {
      rules: RULES,
      verusCrates: verus.crates,
      mutationConfigurations: mutation.configurations,
      skipped,
    },
  }
}
