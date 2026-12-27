// Entries that are a name then a value (`Value.name`), such as an "Also changed" path: one that changes in place reads
// as its name once and its value old → new.
import type {Entry, Side} from './model.js'
import type {Value} from './sections.js'

/**
 * The diff's entries, each that changed in place and is a name then a value in both revisions with one name given its
 * name and its value in each (`Entry.named`). A pane's entries are as they are.
 */
export function withNames(marked: Entry[], before: readonly Value[] | undefined, after: readonly Value[] | undefined, side: Side): Entry[] {
  if (side !== 'diff' || !before || !after) return marked
  const [old, now] = [new Map(before.map(value => [value.key, value])), new Map(after.map(value => [value.key, value]))]
  return marked.map(entry => {
    const [was, is] = [old.get(entry.key), now.get(entry.key)]
    if (entry.mark !== 'modified' || is?.name === undefined || is.name !== was?.name) return entry
    if (was.value === undefined || is.value === undefined) return entry
    return {...entry, named: {name: is.name, was: was.value, now: is.value}}
  })
}
