// The Ruby extractor SDK's reference, read by Ruby itself (Ruby 3.3 or newer on PATH): ruby-api.rb loads the gem and
// lists its public constants and methods, with the comments above each, as the page reads an extraction.
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {apiPage, firstParagraph} from './api.mjs'
import {code, outDir, root, run, to} from './shared.mjs'

const project = 'packages/extractors/sdk-ruby'

/** The modules the page shows, each with its section's heading. */
const modules = {'GitHubNext::Projections': 'Extractor', 'GitHubNext::Projections::Testing': 'Testing'}

/** The comment at the top of the gem's entry file, without its markers and Ruby's magic comment. */
async function intro() {
  const lines = (await readFile(join(root, project, 'lib/githubnext/projections.rb'), 'utf8')).split('\n')
  const comment = lines.slice(1).filter((line, index, all) => /^#/u.test(line) && all.slice(0, index).every(above => /^#|^$/u.test(above)))
  return comment.map(line => line.replace(/^# ?/u, '')).join('\n')
}

export async function rubyApi() {
  const listed = JSON.parse(run('ruby', [`-I${project}/lib`, 'tools/scripts/reference-docs/ruby-api.rb']))
  const extraction = {entities: listed.entities, relationships: listed.relationships}
  const parentOf = new Map(listed.relationships.map(relationship => [relationship.to, relationship.from]))
  return {
    [`${outDir}/ruby-extractor-sdk.md`]: apiPage({
      title: 'Ruby extractor SDK API',
      intro: `The public API of \`githubnext-projections\`, the Ruby extractor SDK: \`GitHubNext::Projections\` (the request,
the extraction, failures and warnings, tools, reads of the revision, token estimates, generated values and the pipeline an
extractor runs) and \`GitHubNext::Projections::Testing\` (fixtures, golden files and the check for stages added on top of an
extractor's). The protocol's and domain schemas' types, \`Schema\` and \`Domains\`, are generated records whose fields are the
schemas' (\`entity.previous_ids\` for \`previousIds\`). Read with Ruby from the gem's public constants and methods;
descriptions are the comments above each. Start with [the guide](${to(`${project}/README.md`)}).\n\n> ${firstParagraph(await intro())}`,
      sources: [`${project}/lib`, 'via tools/scripts/reference-docs/ruby-api.rb'],
      extraction,
      docs: new Map(Object.entries(listed.docs)),
      language: 'ruby',
      skip: entity => entity.kind === 'module' && entity.id in modules,
      group: entity => {
        const module = parentOf.get(entity.id)
        return modules[module] && `${modules[module]} (${code(module)})`
      },
    }),
  }
}
