// The built-ins as their sources declare them, read from one revision's files: the catalog's extractors, each one's
// default renderer and golden outputs (the extractions its tests, or its declared library's, compare with), and each
// built-in renderer's build options (name, handles and declared nouns). Nothing is run, built or inferred from names.
import {keyLocation, sourceReader} from './literals.mjs'
import {paths} from './constants.mjs'

/** Strings a Rust source declares with `pattern`'s first group, distinct. */
function rustLiterals(texts, pattern) {
  return [...new Set(texts.flatMap(text => [...text.matchAll(pattern)].map(match => match[1])))]
}

/** The one value of `values`, or an error naming what `where` declares instead. */
function one(values, what, where) {
  if (values.length !== 1) throw new Error(`${where} declares ${values.length === 0 ? 'no' : values.join(', ')} ${what}, not one`)
  return values[0]
}

/** The catalog's extractors in published order: each one's ID, crate directory and default renderer. */
function catalogExtractors(read, list, parseYaml) {
  const catalog = read(paths.catalog)
  const manifest = read(paths.catalogManifest)
  if (catalog === undefined || manifest === undefined) return []
  const registry = catalog.slice(catalog.indexOf('registry!('))
  const crates = [...registry.matchAll(/projections_extractor_([a-z0-9_]+)\s*=>/gu)].map(
    match => `projections-extractor-${match[1].replaceAll('_', '-')}`,
  )
  const directories = new Map(
    [...manifest.matchAll(/^(projections-extractor-[a-z0-9-]+)\s*=\s*\{[^}\n]*\bpath\s*=\s*"([^"]+)"/gmu)].map(match => [
      match[1],
      `packages/extractors/${match[2].replace(/^\.\.\//u, '')}`,
    ]),
  )
  return crates.map(crate => {
    const directory = directories.get(crate)
    if (!directory) throw new Error(`${paths.catalogManifest} has no path for ${crate}`)
    const sources = list(`${directory}/src`).filter(file => file.endsWith('.rs'))
    const texts = sources.map(read)
    const id = one(rustLiterals(texts, /pub const ID: &str = "([^"]+)";/gu), 'IDs', `${directory}/src`)
    const libraryFiles = libraries(read, parseYaml, id).flatMap(library => list(library))
    return {
      id,
      path: directory,
      renderer: one(rustLiterals(texts, /\brenderer: "([^"]+)"/gu), 'renderers', `${directory}/src`),
      goldens: goldens(read, list(directory), libraryFiles),
    }
  })
}

/**
 * The directories a built-in extractor's declaration (`.built-ins/extractors/<id>.yaml`) names as its library: where
 * its code lives when an SDK in its ecosystem's language holds it. None when the revision has no declaration.
 */
function libraries(read, parseYaml, id) {
  const text = read(`${paths.builtInDeclarations}/${id}.yaml`)
  if (text === undefined) return []
  return [parseYaml(text)?.parts?.[`extractors/${id}`]?.library ?? []].flat()
}

/** A crate's golden output: an expected extraction under its test fixtures (`*.expected.json`, `expected.json` or `expected/*.json`). */
const crateGolden = file => /\/tests?\/fixtures\//u.test(file) && /(?:^|\/|\.)expected(?:\.json$|\/[^/]+\.json$)/u.test(file)

/** A library's golden output: a file in a `fixtures/goldens` directory under its tests (`tests/` or `src/test/`). */
const libraryGolden = file => /\/(?:tests?|src\/test)\/(?:.*\/)?fixtures\/goldens\/[^/]+\.json$/u.test(file)

/**
 * An extractor's golden outputs and the kinds each holds: the extractions its crate's tests, and its library's, compare
 * a run with. Other expected files, such as a list of routes or a failure report, aren't extractions and are left out.
 */
function goldens(read, crateFiles, libraryFiles) {
  return [...crateFiles.filter(crateGolden), ...libraryFiles.filter(libraryGolden)].toSorted().flatMap(file => {
    const document = JSON.parse(read(file))
    if (!Array.isArray(document?.entities) || !Array.isArray(document.relationships)) return []
    const kinds = new Set()
    for (const collection of ['entities', 'relationships']) {
      for (const item of document[collection]) kinds.add(`${collection}:${item.kind}`)
    }
    return [{file, kinds}]
  })
}

/** Each built-in renderer package: its bundle name, the renderer names it handles and the nouns it declares. */
function rendererPackages(read, list, ts) {
  const reader = sourceReader(read, ts)
  const depth = paths.renderers.split('/').length + 1
  const directories = [
    ...new Set(
      list(paths.renderers)
        .map(file => file.split('/'))
        .filter(parts => parts.length > depth)
        .map(parts => parts.slice(0, depth).join('/')),
    ),
  ].toSorted()
  return directories.flatMap(directory => {
    const config = `${directory}/vite.config.ts`
    const options = reader.rendererConfig(config)
    if (!options) return []
    const nouns = reader.property(config, options, 'nouns')
    const nounAt = key => keyLocation(nouns, key)
    return [
      {
        name: reader.property(config, options, 'name'),
        path: directory,
        handles: reader.property(config, options, 'handles') ?? [],
        config,
        ...(nouns === undefined ? {} : {nouns, nounAt}),
      },
    ]
  })
}

/** Which built-ins declare their parts yet (`.built-ins.yaml`): by package directory, `declared` or `pending`. */
function partsStatus(read, parseYaml) {
  const text = read(paths.builtInsRatchet)
  if (text === undefined) return new Map()
  const ratchet = parseYaml(text) ?? {}
  // Older revisions name the declared parts under another key: whichever key isn't `pending`.
  const declared = ratchet.parts ?? Object.entries(ratchet).find(([key]) => key !== 'pending')?.[1] ?? {}
  return new Map([
    ...Object.keys(declared).map(name => [`packages/${name}`, 'declared']),
    ...(ratchet.pending ?? []).map(name => [`packages/${name}`, 'pending']),
  ])
}

/**
 * The built-ins of a revision, read through `read(file)` and `list(directory)` (repository-relative files under it),
 * with the TypeScript compiler's API (`ts`) and a YAML parser (`parseYaml`).
 */
export function builtIns({read, list, parseYaml, ts}) {
  const status = partsStatus(read, parseYaml)
  return {
    extractors: catalogExtractors(read, list, parseYaml).map(item => ({...item, parts: status.get(item.path)})),
    renderers: rendererPackages(read, list, ts).map(item => ({...item, parts: status.get(item.path)})),
  }
}

/**
 * A kind's entry in a renderer's declared nouns, as the kit looks it up: the collection's key (`entities:index`), else
 * the bare kind. Undefined when it declares neither.
 */
export function declaredEntry(nouns, collection, kind) {
  if (!nouns) return undefined
  const key = [`${collection}:${kind}`, kind].find(candidate => Object.hasOwn(nouns, candidate))
  return key === undefined ? undefined : {key, entry: nouns[key]}
}
