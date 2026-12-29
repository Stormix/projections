// The four checks of one built-in's parts (see ../check-built-ins.mjs): a public library, an entry that uses only
// public API, an extension conformance test and an Extending section in its README.
import {conformanceEvidence} from './conformance.mjs'
import {entryProblems} from './entry.mjs'
import {adapterOfLibrary} from './languages/index.mjs'
import {typescript} from './languages/typescript.mjs'
import {extendingHeading, libraryProblems, registryFile} from './library.mjs'

export * from './entry.mjs'
export * from './library.mjs'

export function conformanceProblems(repo, declaration) {
  const file = declaration.conformance
  const source = repo.read(file)
  if (source === undefined) return [`${file} doesn't exist: add a test that composes a convention of its own on top of the built-in`]
  const problems = []
  const evidence = conformanceEvidence(repo, file, source, declaration)
  if (!evidence.test) problems.push(`${file} is not a test: it declares no test case`)
  else if (!evidence.uses) {
    problems.push(
      `${file} has no test case that uses ${declaration.composition}, the built-in's default composition, through its library to compose on top of it: a mention in a comment, a string or code no test case runs is not one`,
    )
  }
  // A library no adapter claims is read as TypeScript reads an import.
  const usesLibrary = declaration.library.some(library =>
    Boolean((adapterOfLibrary(repo, library) ?? typescript).testsThroughLibrary(repo, file, source, library, declaration.composition)),
  )
  if (!usesLibrary) {
    problems.push(
      `${file} doesn't use the built-in's library as an extension would: import it, from an external test package (package <name>_test) for Go, an integration test in tests/ for Rust, a package other than the library's for Java or a namespace other than the library's for PHP`,
    )
  }
  return problems
}

/** (d): problems with the built-in's README. */
export function readmeProblems(repo, name) {
  const readme = `packages/${name}/README.md`
  const text = repo.read(readme)
  if (text === undefined) return [`${readme} doesn't exist`]
  return extendingHeading.test(text) ? [] : [`${readme} has no "## Extending" section: say how to compose a convention on top`]
}

const fields = ['library', 'entry', 'composition', 'conformance']

/** Every problem with one declared built-in. */
export function partsProblems(repo, name, declaration, context) {
  const missing = fields.filter(field => !declaration?.[field] || (Array.isArray(declaration[field]) && !declaration[field].length))
  if (missing.length) return [`${registryFile}: ${name} declares no ${missing.join(', ')}`]
  const normalized = {
    ...declaration,
    library: [declaration.library].flat(),
    entry: [declaration.entry].flat(),
    runtime: declaration.runtime ? [declaration.runtime].flat() : [],
  }
  return [
    ...normalized.library.flatMap(library => libraryProblems(repo, library, context.sdkExports)),
    ...entryProblems(repo, normalized, context, name),
    ...conformanceProblems(repo, normalized),
    ...readmeProblems(repo, name),
  ].map(problem => `${name}: ${problem}`)
}

/**
 * The ratchet and the declarations together. `registry` is .built-ins (`parts` and `pending`); `basePending`
 * the base revision's `pending`, or undefined before the list existed, when `existedInBase(name)` says whether the
 * built-in did; with neither (no base revision), additions go unchecked.
 */
