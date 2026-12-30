// The runner's scope globs as `globset` parses them (packages/cli/src/runtime/scope.rs), for ./scope-glob.ts.

import {MAX_ALTERNATES_DEPTH} from './constants.ts'
import {characterClass, type Parser, star} from './scope-glob-parts.ts'
import {last, type Token, Unparsed} from './scope-glob-token.ts'

/** An open group of alternatives: the deepest group that writes something closed inside it, and whether anything does. */
interface Group {
  inner: number
  writes: boolean
}

/**
 * Closes `group` inside `parent`: one whose branches write something nests a level deeper than its deepest, and
 * past `MAX_ALTERNATES_DEPTH` the runner's matcher doesn't compile the glob.
 */
function close(group: Group, parent: Group | undefined): void {
  if (!group.writes) return
  if (group.inner >= MAX_ALTERNATES_DEPTH) throw new Unparsed()
  if (parent) {
    parent.inner = Math.max(parent.inner, group.inner + 1)
    parent.writes = true
  }
}

/** `glob`'s tokens, as globset parses them. */
export function parse(glob: string): Token[] {
  const characters = Array.from(glob)
  let index = 0
  let previous: string | undefined
  let current: string | undefined
  const branches: Token[][] = [[]]
  const alternates: number[] = []
  const groups: Group[] = []
  const bump = () => {
    previous = current
    current = characters[index++]
    return current
  }
  const peek = () => characters[index]
  const branch = () => last(branches)
  const push = (token: Token) => branch().push(token)
  const parser: Parser = {bump, peek, previous: () => previous, branch, depth: () => branches.length}
  for (let character = bump(); character !== undefined; character = bump()) {
    const group = groups.at(-1)
    if (group && !'{},'.includes(character)) group.writes = true
    if (character === '?') push({kind: 'any'})
    else if (character === '*') star(parser)
    else if (character === '[') push(characterClass(bump, peek))
    else if (character === '{') {
      alternates.push(branches.length)
      branches.push([])
      groups.push({inner: 0, writes: false})
    } else if (character === '}') {
      const start = alternates.pop()
      const closed = groups.pop()
      if (start === undefined || closed === undefined) throw new Unparsed()
      close(closed, groups.at(-1))
      push({kind: 'alternates', branches: branches.splice(start)})
    } else if (character === ',' && alternates.length > 0) branches.push([])
    else if (character === '\\') {
      const escaped = bump()
      if (escaped === undefined) throw new Unparsed()
      push({kind: 'literal', character: escaped})
    } else push({kind: 'literal', character})
  }
  if (branches.length > 1) throw new Unparsed()
  return last(branches)
}
