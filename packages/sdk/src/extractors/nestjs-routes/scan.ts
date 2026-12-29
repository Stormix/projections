// What a source file declares that routes come from: its imports, its decorated classes and their methods, the calls
// that configure an application (`NestFactory.create`, `setGlobalPrefix`, `enableVersioning`,
// `RouterModule.register`), the functions it declares, which tell an implementation of a method from a use of it, and the
// `const` declarations, enums and exports at its top level that a path may be built from. The facts are as written;
// deciding what they mean to NestJS is the controllers' and applications' modules'.
import {itemAt} from './items.ts'
import {isWord, is, tokenize, type Token} from './lexer.ts'
import {declarations} from './scan/declarations.ts'
import {decorator, member} from './scan/decorators.ts'
import {functions} from './scan/functions.ts'
import {calls} from './scan/calls.ts'
import {imports} from './scan/imports.ts'
import {classAt} from './scan/members.ts'
import type {Class, Decorator, Scanned} from './scan/types.ts'
import {closing} from './syntax.ts'

export {CALLS, calls} from './scan/calls.ts'
export {imports} from './scan/imports.ts'
export {decorator} from './scan/decorators.ts'
export {functions} from './scan/functions.ts'
export {base, identifier, method, nothingScanned, parameterWritten, receiver, trimmed} from './scan/types.ts'
export type {
  Call,
  Class,
  Constant,
  Decorator,
  Enum,
  Export,
  FunctionDeclaration,
  Import,
  Method,
  Parameter,
  Problem,
  Scanned,
} from './scan/types.ts'

/** What `source` declares; a `TokenizeError` when it can't be tokenized (a string or comment that never ends). */
export function scan(source: string): Scanned {
  const tokens = tokenize(source)
  const [read, problems] = imports(tokens)
  const declared = declarations(tokens)
  return {
    imports: read,
    classes: classes(tokens),
    calls: calls(tokens),
    functions: functions(tokens),
    constants: declared.constants,
    enums: declared.enums,
    exports: declared.exports,
    problems,
  }
}

/** Modifiers that may come between a class's decorators and its `class` keyword. */
const CLASS_MODIFIERS = ['export', 'default', 'abstract', 'declare']

/** The indexes of the `class` keywords at the top level of `tokens`, inside no bracket. */
function topLevelClasses(tokens: readonly Token[]): Set<number> {
  const found = new Set<number>()
  let at = 0
  while (at < tokens.length) {
    if (isWord(tokens[at], 'class')) found.add(at)
    const close = closing(tokens, at)
    at = close === undefined ? at + 1 : close + 1
  }
  return found
}

/** Every class in `tokens`, with the decorators before it; a class inside another class's body isn't read. */
function classes(tokens: readonly Token[]): Class[] {
  const top = topLevelClasses(tokens)
  const found: Class[] = []
  let pending: Decorator[] = []
  let at = 0
  while (at < tokens.length) {
    const token = itemAt(tokens, at)
    const read = is(token, '@') ? decorator(tokens, at) : undefined
    if (read) {
      pending.push(read[0])
      at = read[1]
      continue
    }
    if (isWord(token, 'class') && !member(tokens, at)) {
      const [declared, next] = classAt(tokens, at, pending)
      pending = []
      declared.moduleScope = top.has(at)
      found.push(declared)
      at = next
      continue
    }
    if (!CLASS_MODIFIERS.some(modifier => isWord(token, modifier))) pending = []
    at++
  }
  return found
}
