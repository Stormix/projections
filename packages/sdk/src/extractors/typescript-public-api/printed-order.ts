// The `printed` stage's normalization: unions, and members by name, in a canonical order, so a reordering that doesn't
// change the API doesn't change the text.
import type * as TypeScript from 'typescript'
import {resolvedName} from './printed-names.ts'
import {memberNameOf, withMembers} from './printed-syntax.ts'

type Node = TypeScript.Node

/** How the printed text is normalized, so a change that doesn't change the API doesn't change it. */
export interface PrintedOptions {
  /** Order each union's members by their text, as the checker writes them in the order it created their types. */
  readonly unions?: boolean
  /**
   * Order each class's, interface's and type literal's members by the name the compiler resolves (`m` and `'m'` are
   * one), keeping a name's overloads in their order. A list with a name that can't be resolved stays in its order.
   */
  readonly members?: boolean
}

export type Normalization = Required<PrintedOptions>

/** `node` with unions, and members by name, in a canonical order, as `normalization` asks; `text` prints a node. */
export function normalize(ts: typeof TypeScript, node: Node, normalization: Normalization, text: (item: Node) => string): Node {
  const {unions, members} = normalization
  if (!unions && !members) return node
  const visit = (current: Node): Node => {
    const next = ts.visitEachChild(current, visit, undefined)
    if (unions && ts.isUnionTypeNode(next)) {
      return ts.factory.updateUnionTypeNode(next, ts.factory.createNodeArray(next.types.toSorted((a, b) => text(a).localeCompare(text(b)))))
    }
    if (!members) return next
    if (ts.isTypeLiteralNode(next)) return ts.factory.updateTypeLiteralNode(next, ts.factory.createNodeArray(byName(ts, next.members)))
    return withMembers(ts, next, items => byName(ts, items))
  }
  return visit(node)
}

/** `items` by the name each resolves to, a name's items in their order; as they are when a name can't be resolved. */
function byName<T extends Node>(ts: typeof TypeScript, items: readonly T[]): T[] {
  const keyed = items.map((item, index) => ({item, index, key: resolvedName(ts, memberNameOf(ts, item))}))
  // A name that can't be resolved (a computed key) could be any of the others: the list stays in its order.
  if (keyed.some(entry => entry.key === undefined && memberNameOf(ts, entry.item) !== undefined)) return [...items]
  return keyed.toSorted((a, b) => (a.key ?? '').localeCompare(b.key ?? '') || a.index - b.index).map(entry => entry.item)
}
