// The Elixir extractor SDK's reference, read from the compiled SDK's own documentation (its modules' docs chunks and
// specs) with Elixir on PATH, as the Go and Python pages need theirs: each documented module, and its functions with
// their specs, from tools/scripts/reference-docs/elixir-docs.exs.
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {apiPage, firstParagraph} from './api.mjs'
import {fail, outDir, root, run, to} from './shared.mjs'

const project = 'packages/extractors/sdk-elixir'

/** The page's sections: each module by the namespace it is in, the SDK's core otherwise. */
const sections = [
  ['Projections.Schema.', 'Protocol types (`Projections.Schema`)'],
  ['Projections.Domains.', 'Domain types (`Projections.Domains`)'],
  ['Projections.Testing', 'Testing (`Projections.Testing`)'],
  ['Projections.', 'Extractor (`Projections`)'],
]

/** The SDK's documented modules: compiled into a directory of their own, then read by Elixir. */
function documented() {
  const build = mkdtempSync(join(tmpdir(), 'projections-elixir-docs-'))
  try {
    const environment = {...process.env, MIX_ENV: 'prod', MIX_BUILD_PATH: build}
    run('mix', ['compile'], {cwd: join(root, project), env: environment})
    const ebin = join(build, 'lib/githubnext_projections/ebin')
    return JSON.parse(run('elixir', ['-pa', ebin, 'tools/scripts/reference-docs/elixir-docs.exs', root]))
  } finally {
    rmSync(build, {recursive: true, force: true})
  }
}

/** Where a module is declared, as evidence. */
const at = module => ({source: module.source, location: {line: module.line}})

/** The modules as an extraction the API page reads: each module an entity holding its functions. */
function extraction(modules) {
  const entities = []
  const relationships = []
  const docs = new Map()
  for (const module of modules) {
    const id = `module:${module.module}`
    entities.push({id, kind: 'module', label: module.module, data: {signature: `defmodule ${module.module}`}, evidence: [at(module)]})
    if (module.doc) docs.set(id, module.doc)
    for (const function_ of module.functions) {
      const member = `${id}.${function_.name}`
      const evidence = {source: module.source, location: {line: function_.line}}
      entities.push({id: member, kind: 'function', label: function_.name, data: {signature: function_.signature}, evidence: [evidence]})
      relationships.push({id: `contains:${member}`, kind: 'contains', from: id, to: member})
      if (function_.doc) docs.set(member, function_.doc)
    }
  }
  return {extraction: {entities, relationships}, docs}
}

export async function elixirApi() {
  const modules = documented()
  const sdk = modules.find(module => module.module === 'Projections.Extractor')
  if (!sdk) fail(`The Elixir SDK in ${project} documents no Projections.Extractor`)
  const {extraction: read, docs} = extraction(modules)
  return {
    [`${outDir}/elixir-extractor-sdk.md`]: apiPage({
      title: 'Elixir extractor SDK API',
      intro: `The public API of \`githubnext_projections\`, the Elixir extractor SDK: the \`Projections\` modules (the request, the
extraction, failures and warnings, tools, reads, token estimates, generated values and the pipeline an extractor runs),
the protocol's and domain schemas' records, and \`Projections.Testing\` (fixtures, golden files and the check for stages
added on top of an extractor's). Read from the compiled SDK's own documentation with Elixir; descriptions are the
sources' \`@moduledoc\` and \`@doc\`, signatures their \`@spec\`. Start with [the guide](${to(`${project}/README.md`)}).\n\n> ${firstParagraph(sdk.doc)}`,
      sources: [`${project}/lib`, 'via its docs chunks'],
      extraction: read,
      docs,
      docKey: entity => entity.id,
      language: 'elixir',
      group: entity => sections.find(([prefix]) => entity.label.startsWith(prefix) || entity.label === prefix.slice(0, -1))?.[1],
      name: entity => entity.label,
    }),
  }
}
