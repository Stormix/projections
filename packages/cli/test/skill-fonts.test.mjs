import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import ts from 'typescript'

// The skill (`projections help agents`, and docs/agents/create-projection.md built from it) tells a renderer's author
// where `font="code"` goes. Each time its prose mentions it, it names the kit components that take it, and each does,
// so a renderer that follows it compiles: `Text` takes a `variant`, never a `font`.

const skill = fileURLToPath(new URL('../templates/SKILL.md', import.meta.url))
// A file beside this one, so the SDK resolves from the CLI's own dependencies; it is never written. With forward
// slashes, as TypeScript passes paths to its host on Windows too.
const probe = fileURLToPath(new URL('./skill-fonts.probe.ts', import.meta.url)).replaceAll(sep, '/')
/** How much of the prose around a mention a failure quotes, before and after it, in characters. */
const contextBefore = 60
const contextAfter = 100

/** The mention, a backtick written \x60 so no tool reads it as a template string's start. */
const mention = '\x60font="code"\x60'
/** A backticked component name: `Fact`. */
const component = '\x60[A-Z]\\w*\x60'
/** What follows each mention: ` on `, then the components, as a list (`A`, `B` and `C`). */
const components = new RegExp(`^ on (${component}(?:(?:, (?:and |or )?| and | or )${component})*)`, 'u')

/** The Markdown's prose: every line outside a code block, on one line. */
function prose(markdown) {
  let fenced = false
  const lines = []
  for (const line of markdown.split('\n')) {
    if (line.trimStart().startsWith('\x60\x60\x60')) fenced = !fenced
    else if (!fenced) lines.push(line)
  }
  return lines.join(' ').replaceAll(/\s+/gu, ' ')
}

/** Each prose mention of `font="code"`, with the components it names, if any. */
function mentions(markdown) {
  const text = prose(markdown)
  const found = []
  for (let index = text.indexOf(mention); index !== -1; index = text.indexOf(mention, index + 1)) {
    const names = components.exec(text.slice(index + mention.length))?.[1].match(/[A-Z]\w*/gu) ?? []
    found.push({context: text.slice(Math.max(0, index - contextBefore), index + contextAfter), names})
  }
  return found
}

/** The type errors of giving each component `font`, by component: none when every one takes it. */
function fontErrors(names) {
  const source = [
    "import type * as Kit from '@githubnext/projections-sdk/kit/react'",
    'type Props<C> = C extends (props: infer P) => unknown ? P : never',
    "type TakesFont<C> = 'font' extends keyof Props<C> ? true : false",
    ...names.map(name => `export const ${name}: TakesFont<typeof Kit.${name}> = true`),
  ].join('\n')
  const options = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  }
  const host = ts.createCompilerHost(options)
  const {getSourceFile, fileExists, readFile: read} = host
  host.getSourceFile = (file, language, ...rest) =>
    file === probe ? ts.createSourceFile(file, source, language) : getSourceFile.call(host, file, language, ...rest)
  host.fileExists = file => file === probe || fileExists.call(host, file)
  host.readFile = file => (file === probe ? source : read.call(host, file))
  const program = ts.createProgram([probe], options, host)
  return ts.getPreEmitDiagnostics(program).map(diagnostic => {
    const line = diagnostic.file?.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line ?? 0
    const lines = source.split('\n')
    return `${lines[line] ?? ''}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`
  })
}

test('the skill names the kit components that take font="code", and each does', async () => {
  const found = mentions(await readFile(skill, 'utf8'))
  assert.ok(found.length > 0, 'the skill says where font="code" goes')
  const unnamed = found.filter(({names}) => names.length === 0).map(({context}) => context)
  assert.deepEqual(unnamed, [], 'each mention of `font="code"` says which components take it ("on `Fact`, `ValueList` …")')
  assert.deepEqual(fontErrors([...new Set(found.flatMap(({names}) => names))]), [])
})
