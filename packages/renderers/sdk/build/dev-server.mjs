// Node-side file access for the renderer's Vite plugins (vite.ts runs at build
// and serve time in Node, but its sources stay free of Node imports).
import {existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

/**
 * Records a running development server at `file` under `root`, and returns a
 * function that removes the record.
 */
export function recordDevServer(root, file, record) {
  const path = join(root, file)
  mkdirSync(dirname(path), {recursive: true})
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  return () => rmSync(path, {force: true})
}

/** A file's text, for dependencies that import it with `?raw`. */
export function readText(path) {
  return readFileSync(path, 'utf8')
}

/**
 * `file` resolved from `root`, and whether it exists: a renderer's view or entry module. `/`-separated, and through
 * symbolic links as Vite identifies modules.
 */
export function resolveFile(root, file) {
  const path = resolve(root, file)
  const exists = existsSync(path)
  return {path: (exists ? realpathSync(path) : path).replaceAll('\\', '/'), exists}
}

/** The PostCSS configuration files postcss-load-config, which Vite uses, finds in a directory. */
const postcssConfigs = [
  'postcss.config.js',
  'postcss.config.cjs',
  'postcss.config.mjs',
  'postcss.config.ts',
  'postcss.config.cts',
  'postcss.config.mts',
  '.postcssrc',
  '.postcssrc.json',
  '.postcssrc.yaml',
  '.postcssrc.yml',
  '.postcssrc.js',
  '.postcssrc.cjs',
  '.postcssrc.mjs',
  '.postcssrc.ts',
  '.postcssrc.cts',
  '.postcssrc.mts',
]

/**
 * Whether `directory` itself configures PostCSS, as postcss-load-config would find it there: one of its configuration
 * files, or a `postcss` field in its package.json. An empty or whitespace-only file, whatever its name, or a field that
 * is `null`, is skipped, as the loader skips them and searches on.
 */
export function hasOwnPostcssConfig(directory) {
  const configures = name => {
    const path = join(directory, name)
    return existsSync(path) && readFileSync(path, 'utf8').trim() !== ''
  }
  if (postcssConfigs.some(configures)) return true
  try {
    const field = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).postcss
    return field !== undefined && field !== null
  } catch {
    return false
  }
}

/** `directory` resolved from the working directory, as Vite resolves its root. */
export function resolveDirectory(directory) {
  return resolve(directory ?? '.')
}

/**
 * The version of the renderer SDK this module is part of: its nearest package.json with a name and version, the
 * published `@githubnext/projections-sdk` or this workspace's package. `undefined` if none is found.
 */
export function sdkVersion() {
  for (let directory = dirname(fileURLToPath(import.meta.url)); ; directory = dirname(directory)) {
    const file = join(directory, 'package.json')
    if (existsSync(file)) {
      const manifest = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof manifest.name === 'string' && typeof manifest.version === 'string') return manifest.version
    }
    if (dirname(directory) === directory) return undefined
  }
}
