// Reading a renderer's source `renderer.json` from disk, for the Vite build (Node).
import {existsSync, readFileSync} from 'node:fs'
import {resolve} from 'node:path'

/** The JSON at `file`, relative to the working directory. */
export function readSourceFile(file) {
  return JSON.parse(readFileSync(resolve(file), 'utf8'))
}

/** Whether there is a file at `file`, relative to the working directory. */
export function sourceFileExists(file) {
  return existsSync(resolve(file))
}

/** `path`, relative to `directory`, as an absolute path with `/` separators, as Vite takes module paths. */
export function packagePath(directory, path) {
  return resolve(directory, path).replaceAll('\\', '/')
}
