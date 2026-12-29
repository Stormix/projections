// A module's enums, and its `export` lists and re-exports.
import {is, isWord, type Token} from '../lexer.ts'
import {closing, split, writtenTokens} from '../syntax.ts'
import type {Enum, Export} from './types.ts'
import {itemAt} from '../items.ts'
import {ALIASED_NAME_TOKENS, EXPORT_STAR_AS_TOKENS, FROM_CLAUSE_TOKENS} from '../constants.ts'

/**
 * The enum declared at `at` (its `enum` keyword), each member with its initializer as written (`exported` when the
 * declaration is), added to `found`; returns the index past its body.
 */
export function enumeration(tokens: readonly Token[], at: number, exported: boolean, found: Enum[]): number | undefined {
  const name = tokens[at + 1]
  if (name?.kind !== 'ident') return undefined
  const open = at + 2
  const close = is(tokens[open], '{') ? closing(tokens, open) : undefined
  if (close === undefined) return undefined
  const members: [string, string | undefined][] = []
  for (const part of split(tokens.slice(open + 1, close), false)) {
    const [first, equals] = part
    let member: string
    if (first?.kind === 'ident') member = first.text
    else if (first?.kind === 'str') member = first.value ?? ''
    else continue
    const value = is(equals, '=') && part.length > 2 ? writtenTokens(part.slice(2)) : undefined
    members.push([member, value])
  }
  found.push({name: name.text, members, exported, line: name.line})
  return close + 1
}

/**
 * The names the `export` declaration at `at` exports by list or from another module (`export { a as b }`,
 * `export { a } from './a'`, `export * from './a'`, `export * as a from './a'`), added to `found`; `undefined` for any
 * other `export`, whose declaration is read as any other is. Type-only exports export no value.
 */
export function exports(tokens: readonly Token[], at: number, found: Export[]): number | undefined {
  const from = (index: number): string | undefined => {
    const source = tokens[index + 1]
    if (source?.kind !== 'str' || !isWord(tokens[index], 'from')) return undefined
    return source.value
  }
  const next = tokens[at + 1]
  if (!next) return undefined
  if (is(next, '*')) {
    const [alias, name] = [tokens[at + 2], tokens[at + EXPORT_STAR_AS_TOKENS - 1]]
    const aliased = isWord(alias, 'as') && (name?.kind === 'ident' || name?.kind === 'str')
    const exported = aliased ? (name.value ?? name.text) : '*'
    const index = aliased ? at + EXPORT_STAR_AS_TOKENS : at + 2
    const source = from(index)
    if (source === undefined) return undefined
    found.push({exported, local: '*', source})
    return index + FROM_CLAUSE_TOKENS
  }
  if (isWord(next, 'type') && is(tokens[at + 2], '{')) {
    const close = closing(tokens, at + 2)
    return close === undefined ? undefined : close + 1
  }
  if (!is(next, '{')) return undefined
  const close = closing(tokens, at + 1)
  if (close === undefined) return undefined
  const source = from(close + 1)
  const name = (token: Token) => token.value ?? token.text
  for (const part of split(tokens.slice(at + 2, close), false)) {
    const [local, alias] = part
    if (isWord(local, 'type') && part.length > 1) continue
    else if (part.length === 1) found.push({exported: name(itemAt(part, 0)), local: name(itemAt(part, 0)), source})
    else if (part.length === ALIASED_NAME_TOKENS && isWord(alias, 'as')) {
      found.push({exported: name(itemAt(part, 2)), local: name(itemAt(part, 0)), source})
    }
  }
  if (source === undefined) return close + 1
  else return close + 1 + FROM_CLAUSE_TOKENS
}
