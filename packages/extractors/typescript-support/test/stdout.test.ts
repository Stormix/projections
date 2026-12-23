// A tsconfig may turn on the compiler's own reporting (`traceResolution`, `extendedDiagnostics`), which writes to
// stdout; the helper's stdout carries only the extraction, so the extractors that read a tsconfig keep it quiet.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {checkout} from './effect-runs.ts'
import {runHelper} from './helper.ts'

const root = fileURLToPath(new URL('./fixtures/traced/', import.meta.url))

function request(extractor: string) {
  const definition = {id: 'traced', extractor, renderer: 'graph', inputs: {tsconfig: 'tsconfig.json'}}
  return {
    protocolVersion: 0,
    projection: {id: definition.id, definition},
    repository: {root, mode: 'materialized', revision: {kind: 'commit', commit: 'fixture', ref: 'HEAD', dirty: false}},
    capabilities: {trusted: false, network: false},
  }
}

for (const extractor of ['effect-di', 'typescript-public-api']) {
  test(`${extractor} writes only its extraction on stdout when the tsconfig traces module resolution`, async () => {
    const result = await runHelper(extractor, request(extractor), checkout)
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stdout, /Resolving module/u)
    const extraction: unknown = JSON.parse(result.stdout)
    assert.ok(typeof extraction === 'object' && extraction !== null && 'entities' in extraction && Array.isArray(extraction.entities))
    assert.ok(extraction.entities.length > 0, `${extractor} read nothing from the fixture`)
  })
}
