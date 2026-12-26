// The stage rules' Go and C# readers (see stages.mjs), from source and without a toolchain.
import {csharpCode, sourcesUnder} from './csharp.mjs'
import {goCode} from './go.mjs'
import {languages} from './names.mjs'
import {lineAt, matching, optionsModule} from './stages-text.mjs'

/** Each match of `pattern` in `code`, a read of the inputs at its line, but those inside an entry, each `[start, end)`. */
const readsIn = (file, code, pattern, entries) =>
  [...code.matchAll(pattern)]
    .filter(read => !entries.some(([start, end]) => read.index >= start && read.index < end))
    .map(read => ({file, line: lineAt(code, read.index), text: read[0].trim()}))

/** A Go stage name: an exported constant `Stage<Name> = "…"`, alone or in a block. */
const goConstant = /^\s*(?:const\s+)?(Stage[A-Z]\w*)\s*(?:string\s*)?=(?!=)/gmu
/** An exported function, not a method: its name, then its type parameters or parameters. */
const goFunction = /^func\s+([A-Z]\w*)\s*(?=[[(])/gmu
/** What follows a factory's parameters: it returns a `Stage`, by package or not, then its body. */
const goReturnsStage = /^\s*(?:\w+\.)?Stage(?:\[[^\]]*\])?\s*\{/u
/** Reads of the inputs: the SDK's `DecodeInputs`, or the request's `Inputs`. */
const goReads = /\.\s*(?:DecodeInputs\s*\(|Inputs\b)/gu
/** The package's entry declaration, which runs a composition as an extractor and may read the inputs: `func Run`. */
const goEntry = /^func\s+Run\s*(?=\()/gmu

/** The `[start, end)` of each `func Run` in `code`, its signature and body. */
function goEntries(code) {
  return [...code.matchAll(goEntry)].map(found => {
    const afterParameters = matching(code, found.index + found[0].length, '(', ')')
    const open = code.indexOf('{', afterParameters)
    return [found.index, open < 0 ? code.length : matching(code, open, '{', '}')]
  })
}

/** The stage facts of a Go package (see stages.mjs). */
export function goStages(repo, library) {
  const names = []
  const built = new Set()
  const reads = []
  const files = (repo.list(library) ?? []).filter(name => name.endsWith(languages.go) && !name.endsWith('_test.go'))
  for (const name of files) {
    const file = `${library}/${name}`
    const code = goCode(repo.read(file) ?? '')
    names.push(...[...code.matchAll(goConstant)].map(([, constant]) => constant))
    for (const found of code.matchAll(goFunction)) {
      let at = found.index + found[0].length
      if (code[at] === '[') at = matching(code, at, '[', ']')
      const afterParameters = matching(code, code.indexOf('(', at), '(', ')')
      const returned = goReturnsStage.exec(code.slice(afterParameters))
      if (!returned) continue
      const open = afterParameters + returned[0].length - 1
      for (const [used] of code.slice(open, matching(code, open, '{', '}')).matchAll(/\bStage[A-Z]\w*/gu)) built.add(used)
    }
    if (!optionsModule(name, 'go')) reads.push(...readsIn(file, code, goReads, goEntries(code)))
  }
  return {names, built, reads}
}

/** A C# stage name: `public const string Stage<Name> = "…"`. */
const csharpConstant = /\bpublic\s+const\s+string\s+(Stage\w+)\s*=/gu
/** A public static member of a `Stage<…>` type, a method or a property: its name. */
const csharpFactory = /\bpublic\s+static\s+(?:[\w.]+\.)?Stage\s*<(?:[^<>]|<[^<>]*>)*>\s+(\w+)\b/gu
/** Reads of the inputs: the request's `Inputs`. */
const csharpReads = /\.\s*Inputs\b/gu
/** The project's entry declaration, which runs a composition as an extractor and may read the inputs: `Run`. */
const csharpEntry = /\bpublic\s+static\b[\w<>?.,\s]+?\bRun\s*(?=\()/gu

/**
 * The end of the C# member whose declaration continues at `at`: past its `;` at depth zero, or past its block when no
 * initializer (`= …;`) follows it, as a method's body has none and a property's `{ get; }` does.
 */
function memberEnd(code, at) {
  const pairs = {'(': ')', '{': '}', '[': ']'}
  for (let index = at; index < code.length; index++) {
    const character = code[index]
    if (character === ';') return index + 1
    if (!(character in pairs)) continue
    index = matching(code, index, character, pairs[character]) - 1
    if (character === '{' && !/^\s*=/u.test(code.slice(index + 1))) return index + 1
  }
  return code.length
}

/** Whether a C# file is its library's options module: a file named `Options.cs`, or `<Something>Options.cs`. */
const csharpOptions = file => /Options\.cs$/u.test(file)

/** The stage facts of a C# project (see stages.mjs). */
export function csharpStages(repo, library) {
  const names = []
  const built = new Set()
  const reads = []
  for (const file of sourcesUnder(repo, library)) {
    const code = csharpCode(repo.read(file) ?? '')
    names.push(...[...code.matchAll(csharpConstant)].map(([, constant]) => constant))
    for (const found of code.matchAll(csharpFactory)) {
      const start = found.index + found[0].length
      for (const [used] of code.slice(start, memberEnd(code, start)).matchAll(/\bStage[A-Z]\w*/gu)) built.add(used)
    }
    const entries = [...code.matchAll(csharpEntry)].map(found => [found.index, memberEnd(code, found.index + found[0].length)])
    if (!csharpOptions(file)) reads.push(...readsIn(file, code, csharpReads, entries))
  }
  return {names, built, reads}
}
