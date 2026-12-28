// Checks the "removed in v1" ledger against the published schemas (removed-in-v1.mjs), as `path:line: message`.
// Usage: node tools/scripts/check-removed-in-v1.mjs
import {readFileSync, readdirSync} from 'node:fs'
import {join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {jsonLines, ledgerProblems} from './removed-in-v1.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const schemasDirectory = join(root, 'packages/schemas/schemas')
const ledgerPath = join(root, 'packages/schemas/removed-in-v1.json')
const posix = path => path.split(sep).join('/')

function schemaFiles(directory) {
  const found = []
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...schemaFiles(path))
    else if (entry.name.endsWith('.json')) found.push(path)
  }
  return found
}

const files = {}
const schemas = {}
for (const file of schemaFiles(schemasDirectory)) {
  const id = posix(relative(schemasDirectory, file)).replace(/\.json$/u, '')
  files[id] = file
  schemas[id] = JSON.parse(readFileSync(file, 'utf8'))
}
const ledgerText = readFileSync(ledgerPath, 'utf8')
const ledger = JSON.parse(ledgerText)

const ledgerLines = jsonLines(ledgerText)
// Where an entry sits in the ledger: the first entry in either list with the problem's schema and pointer.
function entryLine(problem) {
  for (const list of ['removals', 'removed']) {
    const index = (Array.isArray(ledger?.[list]) ? ledger[list] : []).findIndex(
      entry => entry?.schema === problem.schema && entry?.pointer === problem.pointer,
    )
    if (index >= 0) return ledgerLines.get(`/${list}/${index}`) ?? 1
  }
  return 1
}

// Entries in either list: a problem with one is reported at the ledger, not at its schema.
const entries = [ledger?.removals, ledger?.removed].flatMap(list => (Array.isArray(list) ? list : []))
const listedIds = new Set(entries.map(entry => `${entry?.schema}#${entry?.pointer}`))
for (const problem of ledgerProblems(schemas, ledger)) {
  const unlisted = problem.schema !== null && problem.schema in files && !listedIds.has(`${problem.schema}#${problem.pointer}`)
  if (unlisted) {
    const lines = jsonLines(readFileSync(files[problem.schema], 'utf8'))
    const line = lines.get(`${problem.pointer}/deprecated`) ?? lines.get(problem.pointer) ?? 1
    console.log(`${posix(relative(root, files[problem.schema]))}:${line}: ${problem.message}`)
  } else {
    console.log(`${posix(relative(root, ledgerPath))}:${entryLine(problem)}: ${problem.message}`)
  }
  process.exitCode = 1
}
