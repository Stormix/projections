// Only the summary is shared. The message and cause can include project data.
export class DrizzleError extends Error {
  readonly summary: string

  constructor(summary: string, detail: string, options?: ErrorOptions) {
    super(detail, options)
    this.summary = summary
  }
}

export function invalidSnapshot(detail: string, options?: ErrorOptions) {
  return new DrizzleError('Could not read a Drizzle snapshot. Restore the original snapshot or regenerate the migration.', detail, options)
}
