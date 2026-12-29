// An item of an array at an index known to be in range, such as a token found by its index or a list kept beside
// another: a missing one is a bug in the reader, reported as one.

/** The item of `items` at `index`, which is in range. */
export function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`nestjs-routes: no item at index ${index} of ${items.length}, which is in range`)
  return item
}
