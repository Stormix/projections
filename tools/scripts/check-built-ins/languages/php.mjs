// The built-ins check's PHP adapter: a library is a Composer package beside the PHP SDK (a directory of
// `packages/extractors/sdk-php` with its own `composer.json`), its classes under the directory its `autoload` maps, read
// from source without PHP. An entry is a built-in's program, `cmd/<id>/main.php`, which loads the SDK and its library
// and runs their composition. A conformance test is a test class of the library's own runner (a public `test…` method),
// in another namespace than its library's. Interim, as the bridge that runs a PHP built-in is
// (.decisions/0102-built-ins-bundled-until-their-package-publishes.md), but for where its libraries live.
import {posix} from 'node:path'
import {reachable} from '../bodies.mjs'
import {languages, phpSdk, phpSdkNamespace} from '../names.mjs'
import {phpCode, phpFunctions, phpNamespace, phpRequires, phpRunsAtTopLevel, phpShadows, phpTypes, phpUses} from '../php-code.mjs'
import {lineAt} from '../stages-text.mjs'

/** The `.php` files under `directory`, at any depth. */
function sourcesUnder(repo, directory) {
  const files = (repo.list(directory) ?? []).filter(name => name.endsWith(languages.php)).map(name => `${directory}/${name}`)
  for (const child of repo.directories?.(directory) ?? []) files.push(...sourcesUnder(repo, `${directory}/${child}`))
  return files.toSorted()
}

/** The Composer package a library is in: the nearest directory at or above it, inside the SDK's, with a composer.json. */
function packageOf(repo, library) {
  for (let directory = library; directory.startsWith(`${phpSdk}/`); directory = directory.slice(0, directory.lastIndexOf('/'))) {
    if (repo.read(`${directory}/composer.json`) !== undefined) return directory
  }
  return undefined
}

/** The namespaces a library's package maps (its `autoload`'s `psr-4` prefixes), without their trailing `\`. */
function namespacesOf(repo, library) {
  const directory = packageOf(repo, library)
  try {
    const manifest = JSON.parse(repo.read(`${directory}/composer.json`) ?? '{}')
    return Object.keys(manifest?.autoload?.['psr-4'] ?? {}).map(prefix => prefix.replace(/\\+$/u, ''))
  } catch {
    return []
  }
}

/** Whether `name` is `space` or inside it. */
const within = (name, space) => name === space || name.startsWith(`${space}\\`)

/** The test cases among a file's functions: its public `test…` methods. */
const testCases = functions => functions.filter(found => found.name.startsWith('test') && found.modifiers.includes('public'))

/**
 * Whether code a test case of `code` runs uses the composition (`Type::member`) through one of `library`'s namespaces:
 * by the name a `use` gives its type, or fully qualified.
 */
function usesComposition(repo, code, library, composition) {
  // A method calls another of its class as `self::other()`, `static::other()` or `$this->other()`: bare, as reachable reads them.
  const functions = phpFunctions(code).map(found => ({
    ...found,
    body: found.body.replaceAll(/(?:\b(?:self|static)\s*::|\$this\s*->)\s*\b/gu, ' '),
  }))
  const live = reachable(functions, testCases(functions), phpShadows)
  const [type, member] = composition.replace(/\(\)$/u, '').split('::').slice(-2)
  if (!member) return false
  const imports = phpUses(code)
  return namespacesOf(repo, library).some(space => {
    const imported = imports.filter(found => found.kind === 'class' && found.name === `${space}\\${type}`).map(found => found.local)
    const names = [...imported, `\\${space}\\${type}`]
    const call = name => new RegExp(`(?<![\\w\\\\$>])${name.replaceAll('\\', '\\\\')}\\s*::\\s*${member}\\b`, 'u')
    return live.some(({body}) => names.some(name => call(name).test(body)))
  })
}

/** A PHP stage name: a public class constant `STAGE_<NAME>` (public unless it says otherwise). */
const phpConstant = /(?<!(?:private|protected)\s+)const\s+(?:\w+\s+)?(STAGE_[A-Z0-9_]+)\s*=/gu
/** Reads of the inputs: the request's `inputs()`, or a definition's `inputs` property or key. */
const phpReads = /->\s*inputs\b|\[\s*['"]inputs['"]\s*\]/gu

export const php = {
  kind: 'php',

  /** A directory beside the PHP SDK holding PHP sources, in a Composer package of its own. */
  libraryKind: (repo, library) =>
    library.startsWith(`${phpSdk}/`) && packageOf(repo, library) !== phpSdk && sourcesUnder(repo, library).length > 0,

  /** (a): a documented Composer package beside the PHP SDK, declaring a class and running nothing when loaded. */
  libraryProblems(repo, library) {
    const problems = []
    const directory = packageOf(repo, library)
    if (!directory || directory === phpSdk) {
      problems.push(
        `${library} isn't in a Composer package of its own beside the PHP SDK (${phpSdk}), which publishes the built-ins' libraries`,
      )
    } else if (repo.read(`${directory}/README.md`) === undefined) {
      problems.push(`${directory} has no README.md: a public library says what it offers`)
    }
    const sources = sourcesUnder(repo, library).map(file => ({file, code: phpCode(repo.read(file) ?? '')}))
    if (!sources.some(({code}) => phpTypes(code).length > 0)) problems.push(`${library} exports nothing: it declares no class`)
    for (const {file} of sources.filter(({code}) => phpRunsAtTopLevel(code))) {
      problems.push(`${file} runs code when it is loaded: a program, rather than a library`)
    }
    return problems
  },

  ownsFile: file => file.endsWith(languages.php),

  /**
   * (b) for one PHP entry file: it imports only public API (the SDK's namespace, its libraries'), requires only the SDK's
   * and its libraries' `autoload.php`, and declares no class or function of its own, so it has no private code.
   */
  entryProblems(repo, file, source, declaration, context, libraries) {
    const code = phpCode(source)
    const spaces = [phpSdkNamespace, ...libraries.flatMap(library => namespacesOf(repo, library))]
    const problems = phpUses(code)
      .filter(found => !spaces.some(space => within(found.name, space)))
      .map(found => `${file} imports ${found.name}, which is neither its library nor public API`)
    const autoloaders = new Set(
      [phpSdk, ...libraries.map(library => packageOf(repo, library)).filter(Boolean)].map(directory => `${directory}/autoload.php`),
    )
    for (const path of phpRequires(source, code)) {
      const required = path === undefined ? undefined : posix.normalize(posix.join(posix.dirname(file), path))
      if (!autoloaders.has(required)) {
        problems.push(
          `${file} requires ${path ?? 'a path that is no literal'}: an entry loads only the SDK's and its libraries' autoload.php`,
        )
      }
    }
    for (const type of phpTypes(code)) problems.push(`${file} declares ${type.kind} ${type.name}: private code of the entry`)
    for (const found of phpFunctions(code)) problems.push(`${file} declares function ${found.name}: private code of the entry`)
    return problems
  },

  /** (c): a test case (a public `test…` method), or a method of the file one calls, uses the composition through the library. */
  conformanceEvidence(repo, file, source, libraries, composition) {
    const code = phpCode(source)
    const uses = libraries.some(library => usesComposition(repo, code, library, composition))
    return {test: file.includes('/tests/') && testCases(phpFunctions(code)).length > 0, uses}
  },

  /** A test in another namespace than its library's, as an extension's is, that uses the composition through the library. */
  testsThroughLibrary(repo, file, source, library, composition) {
    const code = phpCode(source)
    return !namespacesOf(repo, library).includes(phpNamespace(code)) && usesComposition(repo, code, library, composition)
  },

  /** (e) and (f): the library's stage names, the factories that build them and its reads of the inputs. */
  stages(repo, library) {
    const names = []
    const built = new Set()
    const reads = []
    for (const file of sourcesUnder(repo, library)) {
      const source = repo.read(file) ?? ''
      const code = phpCode(source)
      names.push(...[...code.matchAll(phpConstant)].map(([, constant]) => constant))
      for (const found of phpFunctions(code)) {
        const factory =
          found.modifiers.includes('public') && found.modifiers.includes('static') && /\)\s*:\s*\\?(?:[\w\\]+\\)?Stage\b/u.test(found.text)
        if (factory) for (const [used] of found.body.matchAll(/\bSTAGE_[A-Z0-9_]+/gu)) built.add(used)
      }
      if (/(?:^|\/)\w*Options\.php$/u.test(file)) continue
      const entries = phpFunctions(code)
        .filter(found => found.name === 'run')
        .map(found => [code.indexOf(found.text), code.indexOf(found.text) + found.text.length])
      // In the source, as a string key is blanked in the code; one that starts in a comment or a string reads nothing.
      for (const read of source.matchAll(phpReads)) {
        if (code[read.index] !== source[read.index] || entries.some(([start, end]) => read.index >= start && read.index < end)) continue
        reads.push({file, line: lineAt(code, read.index), text: read[0].replaceAll(/\s/gu, '')})
      }
    }
    return {names, built, reads}
  },
}
