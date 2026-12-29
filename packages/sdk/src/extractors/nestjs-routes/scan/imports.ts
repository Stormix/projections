// A file's `import` declarations: the names each binds, and why one isn't read.
import {is, isWord, type Token} from '../lexer.ts'
import {closing, split, writtenTokens} from '../syntax.ts'
import {member} from './decorators.ts'
import type {Import, Problem} from './types.ts'
import {itemAt} from '../items.ts'
import {ALIASED_NAME_TOKENS} from '../constants.ts'

/** Why an import declaration isn't read. */
class Unreadable extends Error {}

/**
 * The names each `import … from '…'` declaration binds, and a problem for each declaration that isn't one TypeScript
 * accepts; side-effect imports, dynamic imports, `import.meta` and `import x = require()` bind none.
 */
export function imports(tokens: readonly Token[]): [Import[], Problem[]] {
  const found: Import[] = []
  const problems: Problem[] = []
  for (const [at, token] of tokens.entries()) {
    if (!isWord(token, 'import') || member(tokens, at)) continue
    try {
      found.push(...declaration(tokens, at))
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error
      problems.push({line: token.line, message: `an import declaration isn't read, as ${error.message}`})
    }
  }
  return [found, problems]
}

/** Whether `from '…'` is at `index`. */
function fromAt(tokens: readonly Token[], index: number): boolean {
  return isWord(tokens[index], 'from') && tokens[index + 1]?.kind === 'str'
}

/** The names the `import` declaration at `at` binds; an `Unreadable` says why it isn't one TypeScript accepts. */
function declaration(tokens: readonly Token[], at: number): Import[] {
  let index = at + 1
  const first = tokens[index]
  if (!first) throw new Unreadable('it ends after `import`')
  const notDeclaration = first.kind === 'str' || is(first, '(') || is(first, '.')
  const equals = first.kind === 'ident' && is(tokens[index + 1], '=')
  if (notDeclaration || equals) return []
  if (isWord(first, 'type') && !is(tokens[index + 1], ',') && !fromAt(tokens, index + 1)) index++
  const bound: [Token, string][] = []
  const defaulted = tokens[index]
  if (defaulted?.kind === 'ident' && !fromAt(tokens, index)) {
    bound.push([defaulted, 'default'])
    index++
    if (is(tokens[index], ',')) index++
    else if (!fromAt(tokens, index)) throw new Unreadable("a default import isn't followed by `,` or `from`")
  }
  const [star, alias, local] = [tokens[index], tokens[index + 1], tokens[index + 2]]
  if (is(star, '*') && isWord(alias, 'as') && local?.kind === 'ident') {
    bound.push([local, '*'])
    index += ALIASED_NAME_TOKENS
  } else if (is(star, '{')) {
    const close = closing(tokens, index)
    if (close === undefined) throw new Unreadable('its `{` is never closed')
    bound.push(...named(tokens.slice(index + 1, close)))
    index = close + 1
  } else if (!(bound.length && fromAt(tokens, index))) {
    throw new Unreadable("its bindings aren't a name, `* as name` or `{ … }`")
  }
  if (!fromAt(tokens, index)) throw new Unreadable("its bindings aren't followed by `from '…'`")
  const source = itemAt(tokens, index + 1).value ?? ''
  return bound.map(([name, imported]) => ({local: name.text, imported, source}))
}

/** The `{ … }` of an import: each binding's local name and the name it imports. */
function named(tokens: readonly Token[]): [Token, string][] {
  const name = (token: Token | undefined): token is Token => token?.kind === 'ident' || token?.kind === 'str'
  const imported = (token: Token) => token.value ?? token.text
  return split(tokens, false).map(whole => {
    const part = isWord(whole[0], 'type') && whole.length > 1 ? whole.slice(1) : whole
    const [first, alias, local] = part
    if (part.length === 1 && first?.kind === 'ident') return [first, imported(first)]
    else if (part.length === ALIASED_NAME_TOKENS && name(first) && isWord(alias, 'as') && local?.kind === 'ident') {
      return [local, imported(first)]
    } else throw new Unreadable(`\`${writtenTokens(part)}\` isn't a binding`)
  })
}
