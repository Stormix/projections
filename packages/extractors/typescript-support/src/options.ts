// The helper's options, after the extractor and the checkout, when there is one, in its arguments.

/** The tsconfig `--only <tsconfig>` names after the helper's arguments, if any (see `ExtractorContext.only`). */
export function onlyOption(options: readonly string[]): string | undefined {
  if (!options.length) return undefined
  const [flag, value, ...rest] = options
  if (flag !== '--only' || typeof value !== 'string' || !value.trim() || rest.length) {
    throw new Error('Usage: extractor.mjs <extractor> [<absolute repository checkout>] [--only <tsconfig>]')
  }
  return value
}
