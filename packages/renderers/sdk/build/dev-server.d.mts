export function recordDevServer(root: string, file: string, record: unknown): () => void
export function readText(path: string): string
export function resolveFile(root: string, file: string): {path: string; exists: boolean}
/** Whether `directory` itself configures PostCSS: one of its configuration files, or a `postcss` field in its package.json. */
export function hasOwnPostcssConfig(directory: string): boolean
/** `directory` resolved from the working directory, as Vite resolves its root. */
export function resolveDirectory(directory: string | undefined): string
/** The version of the renderer SDK this module is part of (its nearest package.json's), if found. */
export function sdkVersion(): string | undefined
