// The bundled helper and a checkout to run it in, without the native Engine, so tests that only read the helper's own
// output run without it.
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {cp, mkdir, readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {checkApiOutput, PINNED} from './api-output.ts'

export const packageRoot = fileURLToPath(new URL('../', import.meta.url))
export const helper = path.join(packageRoot, 'dist/extractor.mjs')
const require = createRequire(import.meta.url)

/**
 * Installs the workspace's lockfile-pinned `typescript` into a repository checkout,
 * as the project's own package manager would.
 */
export async function installToolchain(checkout: string): Promise<string> {
  await mkdir(path.join(checkout, 'node_modules'), {recursive: true})
  const source = path.dirname(require.resolve('typescript/package.json'))
  await cp(source, path.join(checkout, 'node_modules/typescript'), {recursive: true})
  return checkout
}

/** Runs the bundled helper as the native CLI does: request on stdin, extraction on stdout; without a checkout, none. */
export async function runHelper(
  id: string,
  input: unknown,
  checkout: string | undefined,
  {node = process.execPath, args = [], options = []}: {node?: string; args?: string[]; options?: string[]} = {},
): Promise<{status: number | null; stdout: string; stderr: string}> {
  const child = spawn(node, [...args, helper, id, ...(checkout === undefined ? [] : [checkout]), ...options], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })
  child.stdin.end(JSON.stringify(input))
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const result = {status, stdout, stderr}
  if (id === PINNED) await checkApiOutput(result)
  return result
}

/**
 * Installs workspace packages and their runtime dependency closure into a checkout's
 * flat `node_modules`, as the project's own package manager would, so nothing
 * resolves from the workspace above the checkout.
 */
export async function installPackages(checkout: string, names: string[]): Promise<string> {
  const pending: [name: string, from: string][] = names.map(name => [name, packageRoot])
  const installed = new Set<string>()
  for (let next = pending.shift(); next; next = pending.shift()) {
    const [name, from] = next
    if (installed.has(name)) continue
    installed.add(name)
    // Not every package exports its manifest, so it is found the way Node walks `node_modules`.
    const manifest = createRequire(path.join(from, 'package.json'))
      .resolve.paths(name)
      ?.map(directory => path.join(directory, name, 'package.json'))
      .find(file => existsSync(file))
    if (!manifest) throw new Error(`${name} is not installed in the workspace`)
    const source = path.dirname(manifest)
    await cp(source, path.join(checkout, 'node_modules', name), {recursive: true, dereference: true})
    const parsed: unknown = JSON.parse(await readFile(manifest, 'utf8'))
    const dependencies: unknown = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'dependencies') : undefined
    const required = typeof dependencies === 'object' && dependencies !== null ? Object.keys(dependencies) : []
    for (const dependency of required) pending.push([dependency, source])
  }
  return checkout
}
