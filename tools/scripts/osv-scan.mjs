// Checks the repository's locked dependencies against OSV (https://osv.dev), which aggregates GitHub's advisories and
// RustSec's: the root package-lock.json (npm) and Cargo.lock (crates.io), and every tracked NuGet packages.lock.json,
// Go go.mod, Python requirements*.txt (exact pins only: a range names no one version), uv.lock and poetry.lock. Files
// under fixtures/ and testdata/ are test data and aren't scanned.
//
//   node tools/scripts/osv-scan.mjs           fail on any advisory affecting a locked version
//   node tools/scripts/osv-scan.mjs --allow <id>  ignore one advisory (repeatable), e.g. a tracked maintenance notice
//
// It needs network access to api.osv.dev and sends only package names and versions. It never calls npm's audit endpoint.
import {execFileSync} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const api = 'https://api.osv.dev/v1'
const batchSize = 1000
// How much of `git ls-files -z` to read: the file list of a large tree outgrows Node's 1 MiB default for execFileSync.
const maxFileListBytes = 64 * 1024 * 1024

/** Registry packages in an npm v2/v3 lockfile; workspace links and the root aren't published packages. */
export function npmPackages(lock) {
  const found = new Map()
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key.includes('node_modules/') || entry.link || !entry.version) continue
    const name = entry.name ?? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
    found.set(`${name}@${entry.version}`, {ecosystem: 'npm', name, version: entry.version})
  }
  return [...found.values()]
}

/** crates.io packages in a Cargo.lock; path and git dependencies have no registry source. */
export function cratePackages(text) {
  const found = []
  for (const block of text.split(/^\[\[package\]\]$/mu).slice(1)) {
    const field = name => new RegExp(`^${name} = "([^"]*)"$`, 'm').exec(block)?.[1]
    if (field('source')?.startsWith('registry+')) found.push({ecosystem: 'crates.io', name: field('name'), version: field('version')})
  }
  return found
}

/**
 * A crate vendored under packages/vendor, as the crates.io package it was copied from: its manifest's `[package]` name
 * and version. Cargo.lock records a vendored crate as a path dependency, with no registry source, so cratePackages
 * leaves it out.
 */
export function vendoredCrate(text) {
  const table = /^\[package\]$(?<body>[\s\S]*?)(?=^\[|(?![\s\S]))/mu.exec(text)?.groups?.body ?? ''
  const field = name => new RegExp(`^${name} = "([^"]*)"$`, 'm').exec(table)?.[1]
  const [name, version] = [field('name'), field('version')]
  return name && version ? [{ecosystem: 'crates.io', name, version}] : []
}

/** NuGet packages in a packages.lock.json, for every target framework; project references aren't published packages. */
export function nugetPackages(lock) {
  const found = []
  for (const framework of Object.values(lock.dependencies ?? {})) {
    for (const [name, entry] of Object.entries(framework)) {
      if (entry.type !== 'Project' && entry.resolved) found.push({ecosystem: 'NuGet', name, version: entry.resolved})
    }
  }
  return found
}

/** The lines of a go.mod directive, single or in a block, split into words, without comments. */
function goDirective(text, verb) {
  const lines = []
  let block = false
  for (const raw of text.split('\n')) {
    const words = raw
      .replace(/\/\/.*$/u, '')
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
    if (block) {
      if (words.length === 1 && words[0] === ')') block = false
      else if (words.length) lines.push(words)
    } else if (words[0] === verb) {
      if (words.length === 2 && words[1] === '(') block = true
      else lines.push(words.slice(1))
    }
  }
  return lines
}

/**
 * Go modules a go.mod requires, which since Go 1.17 lists every module the build uses, after its replace directives: a
 * module replaced by a local directory isn't fetched. go.sum isn't read: it also holds modules only consulted for the
 * module graph, and older versions, which the build doesn't use.
 */
export function goPackages(text) {
  const replaced = new Map()
  for (const words of goDirective(text, 'replace')) {
    const arrow = words.indexOf('=>')
    const [from, fromVersion] = words.slice(0, arrow)
    const [to, toVersion] = words.slice(arrow + 1)
    replaced.set(fromVersion ? `${from}@${fromVersion}` : from, toVersion ? {name: to, version: toVersion} : undefined)
  }
  const found = []
  for (const [name, version] of goDirective(text, 'require')) {
    const key = replaced.has(`${name}@${version}`) ? `${name}@${version}` : name
    const target = replaced.has(key) ? replaced.get(key) : {name, version}
    if (target) found.push({ecosystem: 'Go', ...target})
  }
  return found
}

/** PyPI packages a requirements file pins exactly (`name==version`); a range names no one version to check. */
export function requirementsPackages(text) {
  const found = []
  // A backslash continues a line, as pip-compile writes each pin's --hash options.
  for (const raw of text.replaceAll(/\\\r?\n/gu, ' ').split('\n')) {
    const line = raw
      .replace(/(^|\s)#.*$/u, '')
      .replaceAll(/\s--hash[=\s]\S+/gu, '')
      .trim()
    const pin = /^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*===?\s*([^\s,;]+)\s*(?:;.*)?$/u.exec(line)
    if (pin) found.push({ecosystem: 'PyPI', name: pin[1], version: pin[2]})
  }
  return found
}

/** PyPI packages in a uv.lock or poetry.lock; workspace members and path, Git and URL sources aren't from PyPI. */
export function pythonLockPackages(text) {
  const found = []
  for (const section of text.split(/^\[\[package\]\]$/mu).slice(1)) {
    const block = section.split(/^\[(?!package\.)/mu)[0]
    const field = name => new RegExp(`^${name} = "([^"]*)"$`, 'm').exec(block)?.[1]
    const uvSource = /^source = \{ ?(\w+)/mu.exec(block)?.[1]
    const fromIndex = uvSource ? uvSource === 'registry' : !/^\[package\.source\]$/mu.test(block)
    if (fromIndex && field('name') && field('version')) found.push({ecosystem: 'PyPI', name: field('name'), version: field('version')})
  }
  return found
}

/** The tracked dependency files beyond the root lockfiles, each with its reader; test data isn't scanned. */
export const readers = [
  {match: /(?:^|\/)packages\.lock\.json$/u, read: text => nugetPackages(JSON.parse(text))},
  {match: /(?:^|\/)go\.mod$/u, read: goPackages},
  {match: /(?:^|\/)requirements[^/]*\.txt$/u, read: requirementsPackages},
  {match: /(?:^|\/)(?:uv|poetry)\.lock$/u, read: pythonLockPackages},
  {match: /^packages\/vendor\/[^/]+\/Cargo\.toml$/u, read: vendoredCrate},
]
const testData = /(?:^|\/)(?:fixtures|testdata)\//u

/** Which of these repository paths are scanned, each with its reader. */
export function scanned(paths) {
  return paths.flatMap(path => {
    const reader = testData.test(path) ? undefined : readers.find(({match}) => match.test(path))
    return reader ? [{path, read: reader.read}] : []
  })
}

async function post(path, body) {
  const response = await fetch(`${api}${path}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
  if (!response.ok) throw new Error(`OSV ${path} answered ${response.status}: ${await response.text()}`)
  return response.json()
}

/** Advisory IDs per package; follows OSV's pagination for packages with many advisories. */
async function advisories(packages) {
  const results = []
  for (let start = 0; start < packages.length; start += batchSize) {
    const slice = packages.slice(start, start + batchSize)
    const queries = slice.map(({ecosystem, name, version}) => ({package: {ecosystem, name}, version}))
    const {results: batch} = await post('/querybatch', {queries})
    for (const [index, result] of batch.entries()) {
      const ids = (result.vulns ?? []).map(vuln => vuln.id)
      let token = result.next_page_token
      while (token) {
        const page = await post('/query', {...queries[index], page_token: token})
        ids.push(...(page.vulns ?? []).map(vuln => vuln.id))
        token = page.next_page_token
      }
      if (ids.length) results.push({...slice[index], ids})
    }
  }
  return results
}

async function summary(id) {
  const response = await fetch(`${api}/vulns/${encodeURIComponent(id)}`)
  if (!response.ok) return ''
  const vuln = await response.json()
  return vuln.summary ?? vuln.details?.split('\n')[0] ?? ''
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const allowed = new Set(process.argv.flatMap((argument, index, argv) => (argv[index - 1] === '--allow' ? [argument] : [])))
  const tracked = execFileSync('git', ['ls-files', '-z'], {cwd: root, encoding: 'utf8', maxBuffer: maxFileListBytes})
    .split('\0')
    .filter(Boolean)
  const files = scanned(tracked)
  const found = [
    ...npmPackages(JSON.parse(await readFile(`${root}package-lock.json`, 'utf8'))),
    ...cratePackages(await readFile(`${root}Cargo.lock`, 'utf8')),
    ...(await Promise.all(files.map(async ({path, read}) => read(await readFile(`${root}${path}`, 'utf8'))))).flat(),
  ]
  const packages = [...new Map(found.map(item => [`${item.ecosystem} ${item.name}@${item.version}`, item])).values()]
  const affected = await advisories(packages)
  let failures = 0
  for (const {ecosystem, name, version, ids} of affected) {
    for (const id of ids) {
      const status = allowed.has(id) ? 'allowed' : 'advisory'
      if (status === 'advisory') failures++
      console.log(`${status} ${id} ${ecosystem} ${name}@${version}: ${await summary(id)}`)
    }
  }
  console.log(`osv: ${packages.length} packages checked (root lockfiles and ${files.length} more), ${failures} unallowed advisories`)
  if (failures) process.exit(1)
}
