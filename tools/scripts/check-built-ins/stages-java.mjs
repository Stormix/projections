// The stage rules' Java reader (see stages.mjs), from source and without a JDK.
import {closing} from './bodies.mjs'
import {exportedAt, javaCode, javaSourcesUnder, javaTypeDeclarations} from './java-code.mjs'
import {lineAt} from './stages-text.mjs'

/** A Java stage name: `public static final String STAGE_<NAME> = "…"`, in a type another package can name. */
const javaConstant = /\bpublic\s+static\s+final\s+String\s+(STAGE_[A-Z0-9_]+)\s*=/gu
/** A public static method returning a `Stage<…>`, in a type another package can name: its name. */
const javaFactory = /\bpublic\s+static\s+(?:final\s+)?(?:<[^>{};]*>\s+)?(?:[\w.]+\.)?Stage\s*<(?:[^<>]|<[^<>]*>)*>\s+(\w+)\s*\(/gu
/** Reads of the inputs: the request's `inputs()`. */
const javaReads = /\.\s*inputs\s*\(\s*\)/gu
/** The library's entry declaration, which runs a composition as an extractor and may read the inputs: `main`. */
const javaEntry = /\bpublic\s+static\b[\w<>?.,[\]\s]+?\bmain\s*\(/gu

/** Whether a Java file is its library's options module: `Options.java`, or `<Something>Options.java`. */
const javaOptions = file => /Options\.java$/u.test(file)

/** The `[start, end)` of the method whose parameters open just before `at`: its signature and body. */
function methodSpan(code, start, at) {
  const afterParameters = closing(code, at - 1)
  const open = code.indexOf('{', afterParameters)
  return [start, open < 0 ? code.length : closing(code, open)]
}

/** The stage facts of a Java library (see stages.mjs). */
export function javaStages(repo, library) {
  const names = []
  const built = new Set()
  const reads = []
  for (const file of javaSourcesUnder(repo, `${library}/src/main/java`)) {
    const code = javaCode(repo.read(file) ?? '')
    const types = javaTypeDeclarations(code)
    names.push(...[...code.matchAll(javaConstant)].filter(found => exportedAt(types, found.index)).map(([, constant]) => constant))
    for (const found of code.matchAll(javaFactory)) {
      if (!exportedAt(types, found.index)) continue
      const [start, end] = methodSpan(code, found.index, found.index + found[0].length)
      for (const [used] of code.slice(start, end).matchAll(/\bSTAGE_[A-Z0-9_]+/gu)) built.add(used)
    }
    if (javaOptions(file)) continue
    const entries = [...code.matchAll(javaEntry)].map(found => methodSpan(code, found.index, found.index + found[0].length))
    for (const read of code.matchAll(javaReads)) {
      if (entries.some(([start, end]) => read.index >= start && read.index < end)) continue
      reads.push({file, line: lineAt(code, read.index), text: read[0].replaceAll(/\s/gu, '')})
    }
  }
  return {names, built, reads}
}
