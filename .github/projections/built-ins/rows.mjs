// The rows of the built-ins extraction, as api/v0 declarations the `api` renderer lists one per row (see extract.mjs):
// each renderer package (`graph`) holds the extractors it draws by default (`graph/cargo-dependencies`), and each
// extractor the kinds its golden outputs hold (`graph/cargo-dependencies/entities:package`). IDs are those paths, so
// the rows list in that order; a row's qualified name reads `graph.cargo-dependencies.entities:package`, and its
// signature says what the renderer declares for the kind.
import {declaredEntry} from './sources.mjs'

const at = ({file, line}) => ({kind: 'source', source: file, ...(line ? {location: {line}} : {})})
const contains = (from, to) => ({id: `contains:${from}->${to}`, kind: 'contains', from, to, confidence: 'authoritative'})
const listed = (label, values) => (values.length ? [`${label} ${values.join(', ')}`] : [])

/** A renderer package's row: the renderer names it handles and how many kinds it declares nouns for. */
function rendererRow(renderer) {
  const declared = renderer.nouns ? Object.keys(renderer.nouns) : []
  const first = declared.length ? renderer.nounAt(declared[0]) : undefined
  const parts = renderer.parts ? [`parts ${renderer.parts}`] : []
  return {
    id: renderer.name,
    kind: 'module',
    label: renderer.name,
    confidence: 'authoritative',
    data: {
      signature: [`handles ${renderer.handles.join(', ')}`, `${declared.length} declared nouns`, ...parts].join(' · '),
      name: renderer.name,
      path: renderer.path,
      handles: renderer.handles,
      nouns: declared.length,
      ...(first ? {nounsSource: first.file} : {}),
      ...(renderer.parts ? {parts: renderer.parts} : {}),
    },
    evidence: [at(first ?? {file: renderer.config})],
  }
}

/** A kind's words as its renderer declares them: a noun (with `summary: false` or a `parent`), hidden (`false`), or nothing. */
function declaredWords(renderer, collection, kind) {
  const found = declaredEntry(renderer?.nouns, collection, kind)
  if (!found) return {}
  const source = renderer.nounAt(found.key)
  const where = {key: found.key, ...(source ? {source: source.file, line: source.line} : {})}
  if (found.entry === false) return {declared: 'hidden', ...where}
  const words = Object.fromEntries(
    ['singular', 'plural'].filter(name => typeof found.entry?.[name] === 'string').map(name => [name, found.entry[name]]),
  )
  const parent = found.entry?.parent
  return {
    declared: 'noun',
    noun: words,
    ...(found.entry?.summary === false ? {summary: false} : {}),
    ...(parent === false || typeof parent === 'string' ? {parent} : {}),
    ...where,
  }
}

/**
 * A kind's entry in words, as its row's signature reads: `package / packages`, `false (not drawn)` or `no entry`, with
 * `summary: false` and its `parent` (`parent: job`) when it declares them.
 */
function entryText({declared, noun, summary, parent}) {
  if (declared === 'hidden') return 'false (not drawn)'
  if (declared !== 'noun') return 'no entry'
  const words = `${noun.singular ?? '(no singular)'} / ${noun.plural ?? '(no plural)'}`
  return [words, ...(summary === false ? ['summary: false'] : []), ...(parent === undefined ? [] : [`parent: ${parent}`])].join(' · ')
}

/** An extractor's kind: the golden outputs that hold it and its renderer's declared words for it. */
function kindRow(parent, extractor, renderer, collection, kind, files) {
  const {line, ...words} = declaredWords(renderer, collection, kind)
  return {
    id: `${parent}/${collection}:${kind}`,
    kind: 'property',
    label: `${collection}:${kind}`,
    confidence: 'authoritative',
    data: {
      signature: entryText(words),
      extractor: extractor.id,
      renderer: extractor.renderer,
      collection,
      kind,
      ...words,
      observedIn: files,
    },
    evidence: [...(words.source ? [at({file: words.source, line})] : []), ...files.map(file => at({file}))],
  }
}

/** An extractor's row: its default renderer, its golden outputs and the kinds it emits without an entry. */
function extractorRow(id, extractor, renderer, rows) {
  const named = collection => rows.filter(row => row.data.collection === collection).map(row => row.data.kind)
  const unnamed = rows.filter(row => !row.data.declared).map(row => `${row.data.collection}:${row.data.kind}`)
  const goldens = extractor.goldens.map(golden => golden.file)
  const parts = [
    `→ ${extractor.renderer}`,
    ...(goldens.length ? [] : ['no golden output']),
    ...listed('entities', named('entities')),
    ...listed('relationships', named('relationships')),
    ...(unnamed.length ? [`${unnamed.length} without an entry`] : []),
    ...(extractor.parts ? [`parts ${extractor.parts}`] : []),
  ]
  return {
    id,
    kind: 'class',
    label: extractor.id,
    confidence: 'authoritative',
    data: {
      signature: parts.join(' · '),
      name: extractor.id,
      path: extractor.path,
      renderer: extractor.renderer,
      ...(renderer ? {rendererPackage: renderer.name} : {}),
      ...(goldens.length ? {goldens} : {}),
      ...(named('entities').length ? {entityKinds: named('entities')} : {}),
      ...(named('relationships').length ? {relationshipKinds: named('relationships')} : {}),
      ...(unnamed.length ? {unnamed} : {}),
      ...(extractor.parts ? {parts: extractor.parts} : {}),
    },
    evidence: [at({file: `${extractor.path}/Cargo.toml`})],
  }
}

/**
 * The extraction's rows: a renderer package's, each extractor it draws by default inside it, and each kind an
 * extractor's golden outputs hold inside the extractor. An extractor whose renderer no package handles stands alone.
 */
export function extraction({extractors, renderers}) {
  const entities = renderers.map(rendererRow)
  const relationships = []
  for (const extractor of extractors) {
    const renderer = renderers.find(item => item.name === extractor.renderer || item.handles.includes(extractor.renderer))
    const kinds = new Map()
    for (const golden of extractor.goldens) {
      for (const key of golden.kinds) kinds.set(key, [...(kinds.get(key) ?? []), golden.file])
    }
    const id = renderer ? `${renderer.name}/${extractor.id}` : extractor.id
    const rows = [...kinds.keys()].toSorted().map(key => {
      const separator = key.indexOf(':')
      return kindRow(id, extractor, renderer, key.slice(0, separator), key.slice(separator + 1), kinds.get(key))
    })
    const row = extractorRow(id, extractor, renderer, rows)
    entities.push(row, ...rows)
    if (renderer) relationships.push(contains(renderer.name, row.id))
    relationships.push(...rows.map(kind => contains(row.id, kind.id)))
  }
  const byId = (a, b) => (a.id < b.id ? -1 : Number(a.id > b.id))
  return {entities: entities.toSorted(byId), relationships: relationships.toSorted(byId)}
}
