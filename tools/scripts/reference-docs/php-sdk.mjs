// The PHP extractor SDK's reference, read by the php-public-api extractor, the same way it shows a team's Composer
// packages: the `GitHubNext\Projections\Extractor` namespace and its `Testing` one. The protocol's and domain schemas'
// generated types (`\Schema`, `\Domains`) are left out: the schemas' own reference describes them.
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {apiPage, firstParagraph} from './api.mjs'
import {code, extract, fail, outDir, root, to} from './shared.mjs'

const project = 'packages/extractors/sdk-php'
const namespace = 'GitHubNext\\Projections\\Extractor\\'

/** The namespaces the page shows, each with its section's heading. */
const namespaces = {[namespace.slice(0, -1)]: 'Extractor', [`${namespace}Testing`]: 'Testing'}

/**
 * The text of the PHPDoc comment that ends on `lines[end]`, if one does: its markers removed and its tags (`@param`,
 * `@return`, `@internal`, …) left out, as the page says those in the signature.
 */
export function phpDocAt(lines, end) {
  if (!/\*\/\s*$/u.test(lines[end] ?? '')) return undefined
  let start = end
  while (start > 0 && !/^\s*\/\*\*/u.test(lines[start])) start--
  if (!/^\s*\/\*\*/u.test(lines[start])) return undefined
  const body = lines.slice(start, end + 1).map(line =>
    line
      .replace(/^\s*\/\*\*\s?/u, '')
      .replace(/\s*\*\/\s*$/u, '')
      .replace(/^\s*\*\s?/u, ''),
  )
  const tag = body.findIndex(line => /^@\w/u.test(line.trim()))
  return (tag < 0 ? body : body.slice(0, tag)).join('\n').trim() || undefined
}

/** A declaration's documentation from its source `lines`, the one on line `line` (1-based): the PHPDoc above it. */
export function phpDoc(lines, line) {
  let above = line - 2
  // Attributes (`#[\Override]`) sit between a declaration and its comment.
  while (above >= 0 && /^\s*#\[/u.test(lines[above])) above--
  return phpDocAt(lines, above)
}

/** Documentation by `file:line` of the declaration it belongs to. */
async function phpDocs(extraction) {
  const docs = new Map()
  const sources = new Map()
  for (const entity of extraction.entities) {
    const evidence = entity.evidence?.[0]
    const line = evidence?.location?.line
    if (!evidence?.source || !line) continue
    if (!sources.has(evidence.source)) sources.set(evidence.source, (await readFile(join(root, evidence.source), 'utf8')).split('\n'))
    const doc = phpDoc(sources.get(evidence.source), line)
    if (doc) docs.set(`${evidence.source}:${line}`, doc)
  }
  return docs
}

export async function phpApi() {
  const read = extract('php-public-api', {root: project})
  const moduleOf = new Map()
  for (const relationship of read.relationships) {
    const module = read.entities.find(entity => entity.id === relationship.from && entity.kind === 'module')
    if (module) moduleOf.set(relationship.to, module.label)
  }
  if (!read.entities.some(entity => entity.kind === 'module' && entity.label in namespaces)) {
    fail(`php-public-api found no ${namespace} namespace in ${project}`)
  }
  // Each declaration named as the page's reader writes it after `use GitHubNext\Projections\Extractor\…`.
  const extraction = {
    ...read,
    entities: read.entities.map(entity => ({...entity, label: entity.label.replace(namespace, '')})),
  }
  const docs = await phpDocs(extraction)
  const entry = (await readFile(join(root, project, 'src/Extractor.php'), 'utf8')).split('\n')
  const intro = phpDoc(entry, entry.findIndex(line => line.startsWith('final class Extractor')) + 1)
  return {
    [`${outDir}/php-extractor-sdk.md`]: apiPage({
      title: 'PHP extractor SDK API',
      intro: `The public API of \`githubnext/projections-php\`, the PHP extractor SDK: the \`GitHubNext\\Projections\\Extractor\`
namespace (the request, the extraction, failures and warnings, tools, paths, token estimates, generated values and the
pipeline an extractor runs) and its \`Testing\` namespace (fixture requests, golden files and the check for stages added
on top of an extractor's). The protocol's and domain schemas' generated types, in \`\\Schema\` and \`\\Domains\`, follow
the [schemas](schemas/README.md). Read with the \`php-public-api\` extractor, the same way it shows your packages' APIs;
descriptions are the sources' PHPDoc comments. Start with [the guide](${to(`${project}/README.md`)}).\n\n> ${firstParagraph(intro)}`,
      sources: [`${project}/src`, 'via php-public-api'],
      extraction,
      docs,
      language: 'php',
      skip: entity => entity.kind === 'module',
      group: entity => {
        const module = moduleOf.get(entity.id)
        return namespaces[module] && `${namespaces[module]} (${code(module)})`
      },
    }),
  }
}
