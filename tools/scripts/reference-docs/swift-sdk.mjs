// The Swift extractor SDK's reference, read by the swift-public-api extractor (Swift 6.4 or newer on PATH), the same way
// it shows a team's Swift packages: the `ProjectionsExtractor` and `ProjectionsExtractorTesting` modules.
import {spawnSync} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {apiPage, firstParagraph} from './api.mjs'
import {code, extract, fail, outDir, root, to} from './shared.mjs'

const packagePath = 'packages/extractors/sdk-swift'

/** The modules the page shows, each with its section's heading. */
const modules = {ProjectionsExtractor: 'Extractor', ProjectionsExtractorTesting: 'Testing'}

/**
 * A Swift documentation comment as Markdown: the `///` lines directly above a declaration (and its attributes), their
 * markers removed, and DocC's symbol links (``Name``, ``Type/member``) as code.
 */
export function swiftDoc(lines, line) {
  let above = line - 2
  while (above >= 0 && /^\s*@\w/u.test(lines[above])) above--
  const comment = []
  for (; above >= 0 && /^\s*\/\/\//u.test(lines[above]); above--) comment.unshift(lines[above].replace(/^\s*\/\/\/ ?/u, ''))
  const text = comment
    .join('\n')
    .replaceAll(
      /(?<!\x60)\x60\x60([^\x60\n]+)\x60\x60(?!\x60)/gu,
      (_, symbol) => `\`${symbol.replaceAll('/', '.').replace(/-\(.*\)$|\([^)]*\)$/u, '')}\``,
    )
    .trim()
  return text || undefined
}

/** Documentation by `file:line` of the declaration it belongs to. */
async function swiftDocs(extraction) {
  const docs = new Map()
  const sources = new Map()
  for (const entity of extraction.entities) {
    const evidence = entity.evidence?.[0]
    const line = evidence?.location?.line
    if (!evidence?.source || !line) continue
    if (!sources.has(evidence.source)) sources.set(evidence.source, (await readFile(join(root, evidence.source), 'utf8')).split('\n'))
    const doc = swiftDoc(sources.get(evidence.source), line)
    if (doc) docs.set(`${evidence.source}:${line}`, doc)
  }
  return docs
}

export async function swiftApi() {
  const check = spawnSync('swift', ['--version'], {cwd: root, encoding: 'utf8'})
  if (check.status !== 0) {
    fail(
      'The Swift SDK reference reads the package with swift-public-api, which needs Swift 6.4 or newer on PATH (https://www.swift.org/install)',
    )
  }
  // Building the package for its symbol graphs runs the Swift toolchain, so the extractor needs trust.
  const extraction = extract('swift-public-api', {packagePath}, {trusted: true})
  const moduleOf = new Map()
  for (const relationship of extraction.relationships) {
    const module = extraction.entities.find(entity => entity.id === relationship.from && entity.kind === 'module')
    if (module) moduleOf.set(relationship.to, module.label)
  }
  const docs = await swiftDocs(extraction)
  const source = (await readFile(join(root, packagePath, 'Sources/ProjectionsExtractor/Extractor.swift'), 'utf8')).split('\n')
  // The entry point's documentation, past its example: what an extractor's process does.
  const entry = swiftDoc(source, source.findIndex(line => line.startsWith('public enum Extractor')) + 1) ?? ''
  const intro = entry
    .replaceAll(/\x60\x60\x60[\s\S]*?\x60\x60\x60/gu, '')
    .split(/\n\s*\n/u)
    .find(paragraph => paragraph.trim() && !paragraph.trim().endsWith(':'))
  return {
    [`${outDir}/swift-extractor-sdk.md`]: apiPage({
      title: 'Swift extractor SDK API',
      intro: `The public API of the Swift extractor SDK: the \`ProjectionsExtractor\` module (the request, the extraction, failures
and warnings, tools, paths and reads, token estimates, generated values and the pipeline an extractor runs) and
\`ProjectionsExtractorTesting\` (the check for stages added on top of an extractor's). Read with the
\`swift-public-api\` extractor, the same way it shows your packages' APIs; descriptions are the sources' documentation
comments. Start with [the guide](${to(`${packagePath}/README.md`)}).\n\n> ${firstParagraph(intro)}`,
      sources: [`${packagePath}/Sources`, 'via swift-public-api'],
      extraction,
      docs,
      language: 'swift',
      skip: entity => entity.kind === 'module',
      group: entity => {
        const module = moduleOf.get(entity.id)
        return modules[module] && `${modules[module]} (${code(module)})`
      },
    }),
  }
}
