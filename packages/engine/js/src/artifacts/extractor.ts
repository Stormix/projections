import type {Definition} from '@githubnext/projections-schemas'

/**
 * The extractor ID provenance records for a definition's extractor: a built-in's own, the built-in a Starlark script
 * composes (experimental), or `executable` for a command.
 */
export function recordedExtractor(extractor: Definition['extractor']): string {
  if (typeof extractor === 'string') return extractor
  else if ('builtin' in extractor) return extractor.builtin
  else return 'executable'
}
