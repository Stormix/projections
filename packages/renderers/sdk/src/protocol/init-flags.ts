// The flags an `init` sets for what its host reads, each `true` or absent.

/**
 * Whether an init's flags for what its host reads are well formed: `paintSize` and `extendedNouns` are `true` or
 * absent.
 */
export function hostFlags(message: Record<string, unknown>): boolean {
  return [message.paintSize, message.extendedNouns].every(flag => flag === undefined || flag === true)
}
