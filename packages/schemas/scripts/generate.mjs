// Writes the published JSON Schemas (`schemas/<name>/v<version>.json`) from the TypeBox sources in
// `src/typebox`, the internal runner API's schema (`internal/runner-api.json`) from `src/runner`, the internal
// schemas of the repository's own files (`internal/<name>.json`, which .dollarlint.toml uses) from `src/repository`,
// `fixtures/data-rules.json`, the domain data rules the engine's rule table must equal,
// `fixtures/sdk/contract.json`, the extractor SDK contract (src/sdk.ts) tools/sdkgen generates the SDKs' constants and
// messages from, and `fixtures/artifact-contract.json`, the CI artifact contract (src/artifact.ts) the CLI reads, which
// the GitHub Action's scripts read as `artifact-contract.generated.mjs`, and the built-in comparators' IDs
// (src/constants.ts), which they read as `builtin-comparators.generated.mjs`, formatted as the repository formats them.
// `--check` fails instead when a file differs.
import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'

const check = process.argv.includes('--check')
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const output = join(root, 'schemas')
const {emit, schemaDocuments} = await import('../dist/typebox/index.js')
const {dataRules, vocabularies} = await import('../dist/domains.js')
const {runnerApiSchema} = await import('../dist/runner/api.js')
const {repositorySchemas, repositorySchemaDocument} = await import('../dist/repository/index.js')
const {artifactContract} = await import('../dist/artifact.js')
const {builtinComparators} = await import('../dist/constants.js')
const {sdkContract} = await import('../dist/sdk.js')

const require = createRequire(import.meta.url)
const oxfmt = join(dirname(require.resolve('oxfmt/package.json')), 'bin/oxfmt')
const format = (path, text) =>
  execFileSync(process.execPath, [oxfmt, `--stdin-filepath=${path}`], {cwd: join(root, '../..'), input: text, encoding: 'utf8'})

// Small objects and arrays on one line, larger ones expanded; the formatter keeps that layout.
function stringify(value, indent = '') {
  const inline = JSON.stringify(value)
  if (!value || typeof value !== 'object' || inline.length + indent.length <= 100) return inline
  const inner = `${indent}  `
  const items = Array.isArray(value)
    ? value.map(item => `${inner}${stringify(item, inner)}`)
    : Object.entries(value).map(([key, item]) => `${inner}${JSON.stringify(key)}: ${stringify(item, inner)}`)
  const [open, close] = Array.isArray(value) ? ['[', ']'] : ['{', '}']
  return `${open}\n${items.join(',\n')}\n${indent}${close}`
}

const expected = new Map(emit(schemaDocuments).map(({path, json}) => [path, format(path, `${stringify(json)}\n`)]))
const existing = (function walk(directory) {
  let entries
  try {
    entries = readdirSync(directory, {withFileTypes: true})
  } catch {
    return []
  }
  return entries.flatMap(entry =>
    entry.isDirectory() ? walk(join(directory, entry.name)) : [relative(output, join(directory, entry.name)).replaceAll('\\', '/')],
  )
})(output)

// The engine's rule table, without the descriptions it doesn't need: a primitive type is its name; an enum
// `{enum: values}`; an array `{array: type}`; a record `{record: name, fields}`.
function shape(field) {
  return field.type === 'enum'
    ? {enum: [...field.values]}
    : field.type === 'array'
      ? {array: shape(field.items)}
      : field.type === 'record'
        ? {record: field.name, fields: fieldsOf(field.fields)}
        : field.type
}
// A top-level field marked `presentation` says so; a record's fields can't be marked.
function fieldsOf(fields, top = false) {
  return Object.entries(fields).map(([name, field]) => {
    if (field.presentation && !top) throw new Error(`Only a top-level data field can be presentation, not ${name}`)
    const rule = {name, type: shape(field), required: field.required === true}
    if (!field.presentation) return rule
    return {...rule, presentation: true}
  })
}
const rules = dataRules.map(({schema, vocabulary, collection, kinds, fields}) => ({
  schema,
  vocabulary: vocabulary ?? null,
  collection,
  kinds: kinds ?? null,
  fields: fieldsOf(fields, true),
}))
// Files outside the published set, each written whole: the engine's data rules, the CI artifact contract, the internal
// runner API's schema and the internal schemas of the repository's own files (src/repository).
const files = [
  [
    'fixtures/data-rules.json',
    {version: 0, vocabularies: Object.fromEntries(Object.entries(vocabularies).map(([name, {schemas}]) => [name, schemas])), rules},
  ],
  ['fixtures/artifact-contract.json', artifactContract],
  ['fixtures/sdk/contract.json', sdkContract],
  ['internal/runner-api.json', runnerApiSchema()],
  ...repositorySchemas.map(schema => [`internal/${schema.name}.json`, repositorySchemaDocument(schema)]),
].map(([path, value]) => [path, format(`packages/schemas/${path}`, `${stringify(value)}\n`)])
// The GitHub Action's scripts have no dependencies, so they get the CI artifact contract as a module of their own.
const actionContract = 'packages/integrations/github-action/src/artifact-contract.generated.mjs'
files.push([
  `../../${actionContract}`,
  format(
    actionContract,
    `// Generated by packages/schemas/scripts/generate.mjs from packages/schemas/src/artifact.ts; don't edit it.

/**
 * The CI artifact contract: where each document of an artifact lives by manifest version (\`layouts\`), the version
 * writers write, and how much an artifact may hold by named profile (\`profiles\`). See packages/schemas/src/artifact.ts.
 */
export const artifactContract = ${stringify(artifactContract)}
`,
  ),
])
// And the built-in comparators' IDs, so they tell a built-in comparator's ID from a comparator file's path.
const actionComparators = 'packages/integrations/github-action/src/builtin-comparators.generated.mjs'
files.push([
  `../../${actionComparators}`,
  format(
    actionComparators,
    `// Generated by packages/schemas/scripts/generate.mjs from packages/schemas/src/constants.ts; don't edit it.

/**
 * Every built-in comparator's ID (\`builtinComparators\`): a definition's \`comparator\` string that is one of them names
 * a comparator that ships with the CLI, not a comparator file. See packages/schemas/src/constants.ts.
 */
export const builtinComparators = ${stringify([...builtinComparators])}
`,
  ),
])
const filesChanged = files.filter(([path, text]) => {
  try {
    return readFileSync(join(root, path), 'utf8') !== text
  } catch {
    return true
  }
})

const stale = existing.filter(path => !expected.has(path))
const staleInternal = (existsSync(join(root, 'internal')) ? readdirSync(join(root, 'internal')) : [])
  .map(name => `internal/${name}`)
  .filter(path => !files.some(([file]) => file === path))
const changed = [...expected].filter(([path, text]) => {
  try {
    return readFileSync(join(output, path), 'utf8') !== text
  } catch {
    return true
  }
})
if (check) {
  if (stale.length || changed.length || filesChanged.length || staleInternal.length) {
    for (const path of [...stale, ...changed.map(([changedPath]) => changedPath)]) console.error(`schemas/${path} is out of date`)
    for (const path of staleInternal) console.error(`${path} is out of date`)
    for (const [path] of filesChanged) console.error(`${path} is out of date`)
    console.error('Run `npm run generate --workspace @githubnext/projections-schemas`.')
    process.exit(1)
  }
} else {
  for (const path of stale) rmSync(join(output, path))
  for (const path of staleInternal) rmSync(join(root, path))
  for (const [path, text] of changed) {
    mkdirSync(dirname(join(output, path)), {recursive: true})
    writeFileSync(join(output, path), text)
  }
  for (const [path, text] of filesChanged) {
    mkdirSync(dirname(join(root, path)), {recursive: true})
    writeFileSync(join(root, path), text)
  }
  console.log(`${changed.length + filesChanged.length} written, ${stale.length + staleInternal.length} removed, ${expected.size} schemas`)
}
