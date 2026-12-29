/** Extractors implemented by this worker; every other built-in runs natively in the CLI. */
export const workerIds = ['typescript-public-api', 'nestjs-di', 'effect-di', 'nestjs-routes'] as const
export type WorkerExtractorId = (typeof workerIds)[number]

/** The built-ins that read the revision through the SDK's request, which lists its files itself: the helper lists none for them. */
export const fileReaders: readonly WorkerExtractorId[] = ['nestjs-routes']
