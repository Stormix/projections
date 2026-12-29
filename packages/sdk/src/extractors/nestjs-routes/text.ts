// Trimming characters from either end of a string by index, in linear time whatever the string holds.

/** `text` without `character` repeated at its start. */
export function trimStart(text: string, character: string): string {
  let start = 0
  while (text[start] === character) start++
  return text.slice(start)
}

/** `text` without `character` repeated at its end. */
export function trimEnd(text: string, character: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === character) end--
  return text.slice(0, end)
}

/** `text` without `/` at either end. */
export const trimSlashes = (text: string) => trimEnd(trimStart(text, '/'), '/')

/** `text` without `suffix` repeated at its end. */
export function withoutSuffixes(text: string, suffix: string): string {
  if (!suffix) return text
  let end = text.length
  while (end >= suffix.length && text.slice(end - suffix.length, end) === suffix) end -= suffix.length
  return text.slice(0, end)
}

/** `text` with its first `*` replaced by `value`, as Rust's `replacen('*', value, 1)` does. */
export function replaceFirstStar(text: string, value: string): string {
  const star = text.indexOf('*')
  if (star < 0) return text
  else return `${text.slice(0, star)}${value}${text.slice(star + 1)}`
}

/** `text` without `prefix` repeated at its start. */
export function withoutPrefixes(text: string, prefix: string): string {
  if (!prefix) return text
  let start = 0
  while (text.startsWith(prefix, start)) start += prefix.length
  return text.slice(start)
}
