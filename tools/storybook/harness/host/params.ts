// The harness's query parameters and the synthetic saved extractions they configure.
import type {Definition, DomainSchema, Extraction, ExtractionDocument} from '@githubnext/projections-schemas'
import {isProjectionTarget, type EvidenceLink, type ExtractionChoice, type TargetAnnotation} from '@githubnext/projections-host'
import type {ComparisonExplorerProps} from '@githubnext/projections-host/ui'
import {demonstration, laterRevision} from './fixtures.js'
import {commitHexLength, sha256HexLength} from '../../src/constants.js'

export const params = new URLSearchParams(location.search)

/** `?annotations=<JSON TargetAnnotation[]>`: markers a consumer such as a review app would supply. */
function demoAnnotations(): TargetAnnotation[] | undefined {
  const text = params.get('annotations')
  if (!text) return undefined
  try {
    const value: unknown = JSON.parse(text)
    return Array.isArray(value)
      ? value.filter(
          (item): item is TargetAnnotation =>
            typeof item === 'object' && item !== null && isProjectionTarget((item as {target?: unknown}).target),
        )
      : undefined
  } catch {
    return undefined
  }
}
export const annotations = demoAnnotations()

/** `?evidenceLinks`: where a review app would link evidence, for example a file at a commit. */
export const evidenceLink: EvidenceLink = (location, side) =>
  `https://example.test/${side}/${location.path}${location.line !== undefined && location.line !== 0 ? `#L${location.line}` : ''}`

export type RendererChoice = 'auto' | 'minimal' | 'none' | 'hostile'

/** Synthetic saved extractions. No extractor ran; the digests are placeholders the explorer does not verify. */
/** `?defaults=<JSON>` sets the definition's `presentation` block, as a projection definition would. */
const defaults = ((): Definition['presentation'] => {
  try {
    return params.has('defaults') ? (JSON.parse(params.get('defaults')!) as Definition['presentation']) : undefined
  } catch {
    return undefined
  }
})()

/** The recipe's placeholder digests: one at the base, another at every later revision. */
const recipeAtBase = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809'
const recipeSince = 'f908e7d6c5b4a392817f6e5d4c3b2a19f908e7d6c5b4a392817f6e5d4c3b2a19'

/**
 * What produced a revision's extraction besides its definition: nothing configures it, unless `?recipe` gives it an
 * OpenRewrite recipe that every revision after the base changes, so comparing with the base leads with it.
 */
function configurationOf(commit: string): NonNullable<ExtractionDocument['provenance']['configuration']> {
  if (!params.has('recipe')) return {declared: [], files: []}
  return {declared: ['rewrite.yml'], files: [{path: 'rewrite.yml', sha256: commit === 'a1' ? recipeAtBase : recipeSince}]}
}

/** `?longIds` lengthens every ID and label without spaces, to check that narrow screens wrap them. */
function withLongIds(extraction: Extraction): Extraction {
  const long = (id: string) => `${id}.platform-services.internal.example.com/workloads/production/us-east-1/${id}-deployment-controller-v2`
  return {
    ...extraction,
    entities: extraction.entities.map(entity => ({
      ...entity,
      id: long(entity.id),
      label: long(entity.id),
      ...(entity.previousIds ? {previousIds: entity.previousIds.map(long)} : {}),
    })),
    relationships: extraction.relationships.map(relationship => ({
      ...relationship,
      id: long(relationship.id),
      from: long(relationship.from),
      to: long(relationship.to),
      ...(relationship.label ? {label: long(relationship.id)} : {}),
      ...(relationship.previousIds ? {previousIds: relationship.previousIds.map(long)} : {}),
    })),
  }
}

/** `?inertUrls=<JSON string[]>` puts repository-like URLs in labels and data for renderer isolation tests. */
function withInertUrls(extraction: Extraction): Extraction {
  const text = params.get('inertUrls')
  if (!text) return extraction
  const urls: unknown = JSON.parse(text)
  if (!Array.isArray(urls) || !urls.every((url): url is string => typeof url === 'string')) {
    throw new Error('inertUrls must be an array of strings')
  }
  return {
    ...extraction,
    entities: extraction.entities.map((entity, index) => {
      const url = urls[index % urls.length]
      return url ? {...entity, label: url, data: {...entity.data, url}} : entity
    }),
  }
}

export function documents(
  schema: DomainSchema,
  presentation: string | undefined,
  comparator: 'default' | 'priority',
  renderer: Definition['renderer'],
): ExtractionChoice[] {
  const data = demonstration(schema, presentation)
  const definition = (inputs?: Record<string, string>): Definition => ({
    id: 'checkout',
    title: 'Checkout evolution',
    extractor: 'synthetic',
    renderer,
    ...(comparator === 'priority'
      ? {comparator: {file: 'comparators/priority-order.comparator.yaml', options: {priority: ['payments', 'audit']}}}
      : {}),
    ...(inputs ? {inputs} : {}),
    ...(defaults ? {presentation: defaults} : {}),
  })
  const document = (extraction: Extraction, commit: string, digest: string, revisionDefinition = definition()): ExtractionDocument => ({
    format: 'projections.extraction',
    version: 0,
    projection: {id: 'checkout', title: 'Checkout evolution', renderer},
    extraction: withInertUrls(params.has('longIds') ? withLongIds(extraction) : extraction),
    provenance: {
      revision: {kind: 'commit', ref: commit, commit: commit.padEnd(commitHexLength, '0'), dirty: false},
      extractor: {id: 'synthetic', version: '0'},
      definition: revisionDefinition,
      definitionDigest: `sha256:${digest.repeat(sha256HexLength)}`,
      configuration: configurationOf(commit),
      reproducibility: 'hermetic',
      limitations: ['Synthetic demonstration; no repository extractor was executed.'],
    },
    digest: '0'.repeat(sha256HexLength),
  })
  return [
    {key: 'v1', label: 'v1 · base', document: document(data.before, 'a1', 'a')},
    {key: 'v2', label: 'v2 · first push', document: document(data.after, 'b2', 'a')},
    {key: 'v3', label: 'v3 · latest push', document: document(laterRevision(data.after), 'c3', 'a')},
    {key: 'v3-head', label: 'v3 · head definition', document: document(laterRevision(data.after), 'c3', 'b', definition({scope: 'head'}))},
  ]
}

/** `?width=<px>` sizes the view so its toolbar is that wide, for example to check the toolbar's planned layouts. */
export const toolbarWidth = Number(params.get('width')) || undefined
export {explorerPadding} from '../../src/constants.js'

/** The explorer's initial state and options that the query parameters set (`?mode`, `?view`, `?loop` and so on). */
export function explorerOptions(): Partial<ComparisonExplorerProps> {
  const mode = (['side-by-side', 'animated', 'swipe', 'diff'] as const).find(value => value === params.get('mode'))
  const view = params.get('view')
  const holds = params.get('holds')
  return {
    ...(mode ? {initialMode: mode} : {}),
    ...(view === 'table' || view === 'text' ? {initialView: view} : {}),
    ...(params.get('selectable') === 'false' ? {selectable: false} : {}),
    ...(params.has('connector') ? {initialConnector: params.get('connector') !== 'false'} : {}),
    ...(params.has('loop') ? {initialLoop: params.get('loop') !== 'false'} : {}),
    ...(holds === 'pause' || holds === 'timeline' ? {initialHolds: holds} : {}),
    ...(params.get('fill') === 'false' ? {fill: false} : {}),
    // `?utilityArea` floats playback over the stage (and `?caption`, in explorer.tsx, adds a host's caption there).
    ...(params.has('utilityArea') ? {utilityArea: true} : {}),
    // `?noInfo` leaves About this projection out, and with it dismissing notices.
    ...(params.has('noInfo') ? {features: {info: false}} : {}),
  }
}
