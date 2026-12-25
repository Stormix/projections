// An enum as a program with `stripInternal` emits it: its `@internal` members aren't in its declaration file, so they
// are neither in its signature nor in its type (see `internal.ts`).
import type * as TypeScript from 'typescript'
import {enumDeclaration, type Json} from '@githubnext/projections-typescript-support/api'
import type {Api, Declaration} from './api.ts'
import {KEY_SEPARATOR, MEMBER_SEPARATOR, OBJECT_TYPE} from './constants.ts'
import {strippedDeclaration, stripsInternal} from './internal.ts'

/**
 * A drawn enum without the members a program with `stripInternal` leaves out: its signature written without them, and
 * its type's entries for them dropped. Any other export, or a program without the option, is left as it is.
 */
export function withoutInternalEnumMembers(api: Api, declaration: Declaration): void {
  const {checker, symbol, name} = declaration.exported
  const ts = api.analysis.compiler
  const enums = (symbol.declarations ?? []).filter(ts.isEnumDeclaration)
  if (!enums.length || enums.length !== symbol.declarations?.length || !stripsInternal(api, checker)) return
  const internal = enums.flatMap(item => item.members).filter(member => strippedDeclaration(api, checker, member))
  if (!internal.length) return
  const {entity} = declaration
  const keep = (member: TypeScript.EnumMember) => !internal.includes(member)
  const signature = typeof entity.data?.signature === 'string' ? entity.data.signature : ''
  const written = signature.replace(enumDeclaration(checker, symbol, name), enumDeclaration(checker, symbol, name, keep))
  const keys = new Set(internal.flatMap(member => keysOf(ts, member)))
  entity.data = {...entity.data, signature: written, contract: withoutEntries(entity.data?.contract, keys)}
}

/** How a member's key may be written in its enum's type: as its name, and quoted. */
function keysOf(ts: typeof TypeScript, member: TypeScript.EnumMember): string[] {
  const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : member.name.getText()
  return [name, JSON.stringify(name)]
}

/** `contract` with its type's entries for `keys` dropped: `{ High: 2; Low: 0 }` written without `Low`. */
function withoutEntries(contract: Json | undefined, keys: ReadonlySet<string>): Json {
  if (typeof contract !== 'object' || contract === null || Array.isArray(contract)) return contract ?? {}
  const type = contract.type
  if (typeof type !== 'object' || type === null || Array.isArray(type) || typeof type.text !== 'string') return contract
  const text = type.text
  if (!text.startsWith(OBJECT_TYPE.open) || !text.endsWith(OBJECT_TYPE.close)) return contract
  const entries = topLevel(text.slice(OBJECT_TYPE.open.length, -OBJECT_TYPE.close.length)).filter(entry => !keys.has(keyOf(entry)))
  const written = entries.length ? `${OBJECT_TYPE.open}${entries.join(MEMBER_SEPARATOR)}${OBJECT_TYPE.close}` : OBJECT_TYPE.empty
  return {...contract, type: {...type, text: written}}
}

/** An object type's members, split where they are separated outside any string. */
function topLevel(body: string): string[] {
  const entries: string[] = []
  let start = 0
  let quoted = false
  for (let index = 0; index < body.length; index++) {
    const character = body[index]
    if (character === '\\' && quoted) index++
    else if (character === '"') quoted = !quoted
    else if (!quoted && body.startsWith(MEMBER_SEPARATOR, index)) {
      entries.push(body.slice(start, index))
      start = index + MEMBER_SEPARATOR.length
    }
  }
  entries.push(body.slice(start))
  return entries
}

/** An object type member's key, as written before its `: `: a quoted key whole, though it holds `: ` itself. */
function keyOf(entry: string): string {
  let quoted = false
  for (let index = 0; index < entry.length; index++) {
    const character = entry[index]
    if (character === '\\' && quoted) index++
    else if (character === '"') quoted = !quoted
    else if (!quoted && entry.startsWith(KEY_SEPARATOR, index)) return entry.slice(0, index)
  }
  return entry
}
