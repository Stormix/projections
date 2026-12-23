/**
 * What a generated file's leading comments say, by the common conventions: `@generated` (as Relay, Prisma and others
 * write it), Go's `Code generated … DO NOT EDIT.` and `auto-generated`.
 */
export const GENERATED_MARKERS: readonly RegExp[] = [/@generated\b/u, /\bDO NOT EDIT\b/u, /\bauto-?generated\b/iu]

/** The contract fact the `printed` stage records each declaration's text in (decision 0043). */
export const PRINTED_FACT = 'printed'

/** What a hop to one of the package's own modules is written as: moving a declaration between them isn't an API change. */
export const ELIDED_MODULE = '<module>'

/**
 * The options the `printed` stage's declaration-emitting twin of a program takes over the project's own: declarations
 * only, nothing written beside them, `@internal` declarations kept, since the stages decide what is public, and no
 * module resolution trace, which the compiler writes to stdout, where only the extraction goes.
 */
export const DECLARATION_EMIT_OPTIONS = {
  declaration: true,
  emitDeclarationOnly: true,
  noEmit: false,
  noEmitOnError: false,
  declarationMap: false,
  sourceMap: false,
  inlineSourceMap: false,
  composite: false,
  incremental: false,
  stripInternal: false,
  traceResolution: false,
} as const

/** A drawn member's key for a merged value's call signatures, its function declarations or a function type. */
export const STATIC_CALL = 'static call'
/** A drawn member's key for a merged value's construct signatures, or a constructor type. */
export const COMPANION_CONSTRUCTOR = 'constructor'
/** A drawn member's key for a merged value that has no members of its own to draw (`value`): its whole statement. */
export const STATIC_VALUE = 'static variable'

/** How an unnamed drawn member's key starts: a merged value's (its call, or `value`) apart from the type's own. */
export const UNNAMED_SIDE = {static: 'static ', instance: ''} as const
