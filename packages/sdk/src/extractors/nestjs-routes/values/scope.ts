// What a name means in a module: a `const`, an enum's member, or what an import binds, followed to the module that
// exports it through its export lists and re-exports.
import {MAX_REFERENCES} from '../constants.ts'
import {itemAt} from '../items.ts'
import type {Values} from '../values.ts'
import {lookup, member, seenKey, type Seen} from './lookups.ts'

export {lookup, seenKey} from './lookups.ts'
export type {Seen} from './lookups.ts'

/** `first` before `rest`. */
const prepended = (first: string, rest: readonly string[]) => [first, ...rest]
/**
 * The value `names` has in `file`'s own scope: a sibling member of the enum `within`, a `const`, an enum's member, or
 * what an import binds.
 */
export function local(
  values: Values,
  file: string,
  names: readonly string[],
  within: string | undefined,
  depth: number,
  seen: Seen,
): string | undefined {
  const key = seenKey(file, lookup(names, within))
  if (depth > MAX_REFERENCES || seen.has(key)) return undefined
  seen.add(key)
  values.reached(depth)
  const module = values.module(file)
  const [first, ...rest] = names
  if (!module || first === undefined) return undefined
  const sibling = within !== undefined && !rest.length ? member(module, within, first) : undefined
  if (sibling) return sibling.value === undefined ? undefined : values.evaluate(file, sibling.value, within, depth + 1, seen)
  // An enum before a namespace it merges with (`enum Paths` and `namespace Paths`), whose own exports aren't read.
  if (module.enums.some(declared => declared.name === first)) {
    if (rest.length !== 1) return undefined
    const value = member(module, first, itemAt(rest, 0))?.value
    if (value === undefined) return undefined
    else return values.evaluate(file, value, first, depth + 1, seen)
  }
  const constant = module.constants.find(declared => declared.name === first)
  if (constant) {
    return constant.value === undefined || rest.length ? undefined : values.evaluate(file, constant.value, undefined, depth + 1, seen)
  }
  const imported = module.imports.find(each => each.local === first)
  const target = imported && values.resolve(file, imported.source)
  if (!imported || target === undefined || imported.imported === 'default') return undefined
  else if (imported.imported === '*') return exported(values, target, rest, depth + 1, seen)
  else return exported(values, target, prepended(imported.imported, rest), depth + 1, seen)
}

/**
 * The value of what the module `path` exports as `names`: through its export lists and re-exports, its own
 * declarations, then each module it re-exports everything from.
 */
function exported(values: Values, path: string, names: readonly string[], depth: number, seen: Seen): string | undefined {
  const [first, ...rest] = names
  if (first === undefined) return undefined
  const key = seenKey(path, `export ${names.join('.')}`)
  if (depth > MAX_REFERENCES || seen.has(key)) return undefined
  seen.add(key)
  values.reached(depth)
  const module = values.module(path)
  if (!module) return undefined
  const named = module.exports.find(each => each.exported === first)
  if (named?.source === undefined && named) return local(values, path, prepended(named.local, rest), undefined, depth + 1, seen)
  else if (named?.source !== undefined) {
    const target = values.resolve(path, named.source)
    const next = named.local === '*' ? rest : prepended(named.local, rest)
    return target === undefined ? undefined : exported(values, target, next, depth + 1, seen)
  }
  // Only an exported declaration is the module's export: a private one never hides what it re-exports.
  const declared =
    module.constants.some(constant => constant.exported && constant.name === first) ||
    module.enums.some(declaredEnum => declaredEnum.exported && declaredEnum.name === first)
  if (declared) return local(values, path, names, undefined, depth + 1, seen)
  for (const everything of module.exports) {
    if (everything.exported !== '*' || everything.source === undefined) continue
    const target = values.resolve(path, everything.source)
    const value = target === undefined ? undefined : exported(values, target, names, depth + 1, seen)
    if (value !== undefined) return value
  }
  return undefined
}
