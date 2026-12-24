// The built-ins check's Java adapter: a library is a Java project of the Java SDK (a directory with `src/main/java`),
// read from source without a JDK. An entry is a built-in's program, `main` composing its library; its project holds
// nothing but its entries, in another package than its library's. A conformance test is a JUnit-style test (`@Test`,
// not `@Disabled` or `@Ignore`) in another package than its library's.
import {reachable} from '../bodies.mjs'
import {
  javaCode,
  javaImports,
  javaMethods,
  javaPackage,
  javaShadows,
  javaSourcesUnder,
  javaTypeDeclarations,
  javaTypes,
  programMain,
} from '../java-code.mjs'
import {javaSdk, javaSdkPackage, languages} from '../names.mjs'
import {javaStages} from '../stages-java.mjs'

/** Where a Java project's sources and tests are, under its directory. */
const mainSources = 'src/main/java'
const testSources = 'src/test/java'

/** The library's sources, outside its tests. */
const sourcesOf = (repo, library) => javaSourcesUnder(repo, `${library}/${mainSources}`)

/** The packages a library's sources declare. */
const packagesOf = (repo, library) => [
  ...new Set(
    sourcesOf(repo, library)
      .map(file => javaPackage(javaCode(repo.read(file) ?? '')))
      .filter(Boolean),
  ),
]

/** Whether `name` is `space` or inside it. */
const within = (name, space) => name === space || name.startsWith(`${space}.`)

/** The package an import names: a wildcard's, or the one before its type (and member, for a static import). */
const importedPackage = ({name, wildcard, isStatic}) => {
  if (wildcard && !isStatic) return name
  const parts = name.split('.')
  const types = parts.findIndex(part => /^[A-Z]/u.test(part))
  return parts.slice(0, types < 0 ? parts.length - (isStatic ? 2 : 1) : types).join('.')
}

/** Whether a package is public API to an entry: the JDK's, the SDK's, or one of its libraries'. */
const publicPackage = (space, libraries) =>
  within(space, 'java') || within(space, 'javax') || within(space, javaSdkPackage) || libraries.some(library => within(space, library))

/** Annotations that skip a test case (JUnit 5's and JUnit 4's), so it's no evidence. */
const disabled = new Set(['Disabled', 'Ignore'])

/** The test cases among `methods`: `@Test`, and not skipped. */
const testCases = methods =>
  methods.filter(method => method.annotations.includes('Test') && !method.annotations.some(annotation => disabled.has(annotation)))

/**
 * Whether code a test case of `code` runs uses the composition (`Type.member`) through one of `library`'s packages: by
 * its type's simple name (imported, or in the test's own package) or fully qualified.
 */
function usesComposition(repo, code, library, composition) {
  const methods = javaMethods(code)
  const live = reachable(methods, testCases(methods), javaShadows)
  const [type, member] = composition.replace(/\(\)$/u, '').split('.').slice(-2)
  if (!member) return false
  const imports = javaImports(code)
  const own = javaPackage(code) ?? ''
  const declared = javaTypes(code)
  return packagesOf(repo, library).some(space => {
    const imported = own === space || imports.some(found => (found.wildcard ? found.name === space : found.name === `${space}.${type}`))
    const names = [...(imported && !declared.includes(type) ? [type] : []), `${space}.${type}`]
    const call = name => new RegExp(`(?<![\\w.])${name.replaceAll('.', '\\.')}\\s*\\.\\s*${member}\\b`, 'u')
    return live.some(({body, text}) => names.some(name => !javaShadows(text, name.split('.')[0]) && call(name).test(body)))
  })
}

/** The project an entry file is in: the directory before its `src/main/java`. */
const projectOf = file => {
  const at = file.indexOf(`/${mainSources}/`)
  return at < 0 ? undefined : file.slice(0, at)
}

export const java = {
  kind: 'java',

  /** A directory with Java sources in `src/main/java`. */
  libraryKind: (repo, library) => sourcesOf(repo, library).length > 0,

  /** (a): a library of the Java SDK, documented, exporting a public type, and not a program. */
  libraryProblems(repo, library) {
    const problems = []
    if (!library.startsWith(`${javaSdk}/`)) {
      problems.push(`${library} isn't in the Java SDK (${javaSdk}), which publishes the built-ins' libraries`)
    }
    if (repo.read(`${library}/README.md`) === undefined) problems.push(`${library} has no README.md: a public library says what it offers`)
    const sources = sourcesOf(repo, library).map(file => ({file, code: javaCode(repo.read(file) ?? '')}))
    if (!sources.some(({code}) => javaTypeDeclarations(code).some(type => type.exported))) {
      problems.push(`${library} exports nothing: it declares no public type`)
    }
    for (const {file} of sources.filter(({code}) => programMain.test(code))) {
      problems.push(`${file} declares main(String[]): a program, rather than a library`)
    }
    return problems
  },

  ownsFile: file => file.endsWith(languages.java),

  /**
   * (b) for one Java entry file: its imports name only public API (the JDK, the SDK, its libraries), it's in another
   * package than its libraries' (inside one, it could call their package-private code without an import), and its
   * project compiles nothing but its entries, so it has no private code.
   */
  entryProblems(repo, file, source, declaration, context, libraries) {
    const spaces = libraries.flatMap(library => packagesOf(repo, library))
    const code = javaCode(source)
    const problems = javaImports(code)
      .filter(imported => !publicPackage(importedPackage(imported), spaces))
      .map(imported => `${file} imports ${imported.name}, which is neither its library nor public API`)
    const own = javaPackage(code) ?? ''
    if (spaces.includes(own)) {
      problems.push(
        `${file} is in its library's package ${own}, where it can use the library's package-private code: move it to a package of its own`,
      )
    }
    const project = projectOf(file)
    if (!project) return [...problems, `${file} isn't in a project's ${mainSources}`]
    for (const other of javaSourcesUnder(repo, `${project}/${mainSources}`)) {
      if (!declaration.entry.includes(other)) {
        problems.push(`${other} is compiled into the entry's project but isn't its entry: private code of the entry`)
      }
    }
    return problems
  },

  /** (c): a test case (`@Test`), or a method of the file one calls, uses the composition (`Type.member`) through the library. */
  conformanceEvidence(repo, file, source, libraries, composition) {
    const code = javaCode(source)
    const uses = libraries.some(library => usesComposition(repo, code, library, composition))
    return {test: file.includes(`/${testSources}/`) && testCases(javaMethods(code)).length > 0, uses}
  },

  /**
   * A test in another package than the library's, as an extension's is (one inside it could use its package-private
   * code), that uses the composition through the library: imported, or fully qualified.
   */
  testsThroughLibrary(repo, file, source, library, composition) {
    const code = javaCode(source)
    return !packagesOf(repo, library).includes(javaPackage(code) ?? '') && usesComposition(repo, code, library, composition)
  },

  /** (e) and (f): the library's stage names, the factories that build them and its reads of the inputs. */
  stages: javaStages,
}
