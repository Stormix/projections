// The built-ins check's Python adapter: a library is a package of a distribution under the Python extractors' directory
// (`packages/extractors/sdk-python`), read from its source and `pyproject.toml` without an interpreter. Interim, as the
// bridge that runs a Python built-in is (.decisions/0102-built-ins-bundled-until-their-package-publishes.md), but for where its
// libraries live.
import {bare, escape, reachable} from '../bodies.mjs'
import {languages, pythonExtractors} from '../names.mjs'
import {parent} from '../paths.mjs'
import {
  pythonCode,
  pythonDistribution,
  pythonFunctions,
  pythonImports,
  pythonModule,
  pythonPackages,
  pythonPrivate,
  pythonSdkModule,
  pythonShadows,
  pythonSources,
} from '../python.mjs'
import {pythonTestMethods} from '../python-tests.mjs'
import {lineAt, optionsModule} from '../stages-text.mjs'

/** Whether a module is `root` or one of its submodules. */
const within = (module, root) => module === root || module.startsWith(`${root}.`)

/** Whether an entry may import `module`: the SDK or one of its libraries, or a public submodule of either. */
const publicModule = (module, modules) =>
  module === '__future__' || ([pythonSdkModule, ...modules].some(root => within(module, root)) && !pythonPrivate(module))

/**
 * What `from module import names` takes that isn't public API: each name that is neither a public submodule of the
 * SDK or a library, nor a public member (no leading `_`) of one of their public modules.
 */
const privateNames = (file, module, names, modules) =>
  names
    .filter(({name}) => {
      const submodule = `${module}.${name}`
      return !publicModule(submodule, modules) && !(publicModule(module, modules) && !pythonPrivate(name))
    })
    .map(({name}) => `${file} imports ${name} from ${module}, which is neither its library nor public API`)

/** A module docstring first in a file, after any comments. */
const docstring = /^(?:\s*#[^\n]*\n)*\s*[ru]?(?:"""|''')/iu

/** A Python stage name: a module-level `STAGE_<NAME> = …`. */
const stageConstant = /^(STAGE_[A-Z0-9_]+)\s*(?::[^=\n]*)?=(?!=)/gmu
/** Reads of the inputs: a request's `inputs`, or the definition's `["inputs"]` or `.get("inputs")`, read in code. */
const inputReads = /\.\s*inputs\b|\[\s*["']inputs["']\s*\]|\.\s*get\s*\(\s*["']inputs["']/gu

/**
 * The names a test file binds to `member` of one of `modules`: `[{local, qualified}]`, the bare name `from M import
 * member` binds (`qualified` false), or the module a name binds (`import M as m`, `from P import m`), whose `member` it
 * qualifies.
 */
function bindings(source, modules, member) {
  const found = []
  for (const {module, level, names} of pythonImports(source)) {
    if (level) continue
    for (const {name, as} of names) {
      if (modules.includes(module) && name === member) found.push({local: as, qualified: false})
      else if (modules.includes(`${module}.${name}`)) found.push({local: as, qualified: true})
      else if (name === module && modules.includes(module)) {
        found.push({local: as === module.split('.')[0] && as !== module ? module : as, qualified: true})
      }
    }
  }
  return found
}

export const python = {
  kind: 'python',

  /** A package directory: one with an `__init__.py`. */
  libraryKind: (repo, library) => repo.read(`${library}/__init__.py`) !== undefined,

  /** (a): a public package its distribution ships, under the Python extractors' directory, documented, exporting something. */
  libraryProblems(repo, library) {
    const problems = []
    if (!library.startsWith(`${pythonExtractors}/`)) {
      problems.push(`${library} isn't in ${pythonExtractors}, whose distributions publish the Python built-ins' libraries`)
    }
    const distribution = pythonDistribution(repo, library)
    const module = pythonModule(repo, library)
    if (!distribution || !module) return [...problems, `${library} is in no Python distribution (pyproject.toml)`]
    if (pythonPrivate(module)) problems.push(`${library} is the private module ${module}: a built-in's library is public API`)
    if (!pythonPackages(distribution.text).includes(module)) {
      problems.push(`${distribution.path} doesn't ship ${module}: list it in [tool.setuptools] packages`)
    }
    if (repo.read(`${distribution.root}/README.md`) === undefined) {
      problems.push(`${distribution.root} has no README.md: a public library says what it offers`)
    }
    const init = repo.read(`${library}/__init__.py`) ?? ''
    if (!docstring.test(init)) problems.push(`${library}/__init__.py has no module docstring: a public library says what it offers`)
    const code = pythonCode(init)
    const exported = /^__all__\s*=\s*[[(]\s*\S/mu.test(init) || /^(?:def|class)\s+[A-Za-z]/mu.test(code)
    if (!exported) problems.push(`${library} exports nothing: its __init__.py declares no __all__ and no public function or class`)
    return problems
  },

  ownsFile: file => file.endsWith(languages.python),

  /**
   * (b) for one Python entry file: it imports only its libraries and the SDK (their public modules), nothing relative,
   * and nothing else in its directory is private code of its.
   */
  entryProblems(repo, file, source, declaration, context, libraries) {
    const modules = libraries.map(library => pythonModule(repo, library)).filter(Boolean)
    const problems = []
    for (const {module, level, names, from} of pythonImports(source)) {
      if (level) problems.push(`${file} imports ${'.'.repeat(level)}${module} relatively: private code of the entry`)
      else if (from) problems.push(...privateNames(file, module, names, modules))
      else if (!publicModule(module, modules)) problems.push(`${file} imports ${module}, which is neither its library nor public API`)
    }
    const directory = parent(file)
    for (const name of repo.list(directory) ?? []) {
      const sibling = `${directory}/${name}`
      if (name.endsWith(languages.python) && !declaration.entry.includes(sibling)) {
        problems.push(`${sibling} is beside the entry ${file} but isn't its entry: private code of the entry`)
      }
    }
    return problems
  },

  /** (c): a test case (a `TestCase`'s `test…` method), or a function of the file one calls, uses the composition through the library. */
  conformanceEvidence(repo, file, source, libraries, composition) {
    const named = /(?:^|\/)(?:test_\w+|\w+_test)\.py$/u.test(file)
    const code = pythonCode(source)
    const functions = pythonFunctions(code)
    const tests = named ? pythonTestMethods(code, functions) : []
    const member = composition.replace(/\(\)$/u, '').split('.').at(-1)
    const modules = libraries.map(library => pythonModule(repo, library)).filter(Boolean)
    // A module-level declaration of the same name after the import is the file's own, not the library's.
    const redeclared = local =>
      functions.some(({name, indent}) => name === local && indent === 0) ||
      new RegExp(`^${escape(local)}\\s*(?::[^=\\n]*)?=(?!=)`, 'mu').test(code)
    const locals = bindings(source, modules, member).filter(({local}) => !redeclared(local.split('.')[0]))
    const called = (body, {local, qualified}) => {
      if (!qualified) return bare(local).test(body)
      return new RegExp(`(?<![.\\w])${escape(local)}\\s*\\.\\s*${escape(member)}(?!\\w)`, 'u').test(body)
    }
    // A function's own import of the composition from the library binds it there rather than shadowing it.
    const uses = (body, text) =>
      bindings(text, modules, member).some(binding => called(body, binding)) ||
      locals.some(binding => !pythonShadows(text, binding.local.split('.')[0]) && called(body, binding))
    // A method a test calls through `self` or `cls` runs too: reachability reads those calls as bare ones.
    const calls = functions.map(original => ({
      ...original,
      body: original.body.replaceAll(/\b(?:self|cls)\.\b/gu, match => ' '.repeat(match.length)),
      original,
    }))
    const roots = calls.filter(({original}) => tests.includes(original))
    const live = reachable(calls, roots, pythonShadows).map(({original}) => original)
    return {test: tests.length > 0, uses: live.some(({body, text}) => uses(body, text))}
  },

  /** A test outside the library's package that imports it by its absolute name, as an extension does. */
  testsThroughLibrary(repo, file, source, library) {
    const module = pythonModule(repo, library)
    if (!module || file.startsWith(`${library}/`)) return false
    return pythonImports(source).some(
      ({module: imported, level, names}) => !level && (imported === module || names.some(({name}) => `${imported}.${name}` === module)),
    )
  },

  /** (e) and (f): the package's stage names, the factories that build them and its reads of the inputs. */
  stages(repo, library) {
    const names = []
    const built = new Set()
    const reads = []
    for (const path of pythonSources(repo, library)) {
      const file = `${library}/${path}`
      const source = repo.read(file) ?? ''
      const code = pythonCode(source)
      names.push(...[...code.matchAll(stageConstant)].map(([, constant]) => constant))
      const functions = pythonFunctions(code)
      for (const {name, text, body, indent} of functions) {
        if (indent || name.startsWith('_') || !/\)\s*->\s*(?:[\w.]+\.)?Stage\b/u.test(text)) continue
        for (const [used] of body.matchAll(/\bSTAGE_[A-Z0-9_]+/gu)) built.add(used)
      }
      if (optionsModule(path, 'py')) continue
      // The library's entry declaration, which runs a composition as an extractor, may read them: `def run`.
      const entries = functions.filter(({name, indent}) => name === 'run' && indent === 0)
      for (const read of source.matchAll(inputReads)) {
        const inEntry = entries.some(({index, text}) => read.index >= index && read.index < index + text.length)
        if (code[read.index] !== source[read.index] || inEntry) continue
        reads.push({file, line: lineAt(source, read.index), text: read[0].trim()})
      }
    }
    return {names, built, reads}
  },
}
