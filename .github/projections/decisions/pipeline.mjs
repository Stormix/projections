// The decisions extraction from the records' facts (record.mjs), drawn by a pipeline of named stages over one context
// (`@githubnext/projections-sdk/extractor`), so a team can insert, replace or drop a stage of its own (`DECISIONS`):
//
//   decisions/records       an entity per record, of the kind it declares, by the ID it declares; a record whose ID
//                           another record already took, or that declares none, by its file's name instead
//                           (`0027-no-merge-queue`), so the rules can see both
//   decisions/paths         an entity per path a record governs (`path:<glob>`), with whether the revision has it or
//                           a file it matches; never what those files hold, so editing them changes no record
//   decisions/supersession  `supersedes`: a record → each existing record its `supersedes` names
//   decisions/links         `links-to`: a record → each existing record its `links` or its body link to
//   decisions/governance    `governs`: a record → each path its `paths` names
//
// The facts stay as the records write them, `superseded_by` and references to records that don't exist included:
// rules.yaml judges them, and the comparator (comparator.yaml) says what a change to them means.
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'
import {Context, Pipeline, extraction, stageNames} from '@githubnext/projections-sdk/extractor'
import {
  GOVERNS,
  LINKS_TO,
  FILE_ID_PREFIX,
  NOT_RECORDS,
  PATH_ID_PREFIX,
  PATH_KIND,
  RECORD_KINDS,
  RECORDS_DIRECTORY,
  SCHEMA,
  SUPERSEDES,
  UNKNOWN_RECORD_KIND,
} from './constants.mjs'
import {readRecord} from './record.mjs'

/** The default pipeline's stage names, in order: stable, so a team's pipeline can put its own stages beside them. */
export const DECISIONS = stageNames('decisions', {
  RECORDS: 'records',
  PATHS: 'paths',
  SUPERSESSION: 'supersession',
  LINKS: 'links',
  GOVERNANCE: 'governance',
})

/** A glob as the records' `paths` write them: `*` within a path segment, `**` across them, `?` one character. */
export function globPattern(glob) {
  let pattern = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob.charAt(index)
    if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/'
      pattern += slash ? '(?:.*/)?' : '.*'
      index += slash ? 2 : 1
    } else if (char === '*') pattern += '[^/]*'
    else if (char === '?') pattern += '[^/]'
    else pattern += /[.+^${}()|[\]\\]/u.test(char) ? `\\${char}` : char
  }
  return new RegExp(`^${pattern}$`, 'u')
}

/**
 * Each record's entity ID, by its file: the ID it declares, unless an earlier record (by file name) took it; else its
 * file's name (`0027-no-merge-queue`), unless a record declares that or another record has it; else `file:` and its
 * path, which no record can declare. So every record reaches the rules, a malformed one beside the one it collides
 * with.
 */
function entityIds(records) {
  const claimable = id => id !== undefined && !id.startsWith(PATH_ID_PREFIX) && !id.startsWith(FILE_ID_PREFIX)
  const declared = new Set()
  const claimed = new Set()
  for (const record of records) {
    if (!claimable(record.id) || declared.has(record.id)) continue
    declared.add(record.id)
    claimed.add(record)
  }
  const taken = new Set(declared)
  return new Map(
    records.map(record => {
      const stem = record.name.replace(/\.md$/u, '')
      const id = claimed.has(record) ? record.id : [stem, `${FILE_ID_PREFIX}${record.file}`].find(name => !taken.has(name))
      taken.add(id)
      return [record.file, id]
    }),
  )
}

const at = file => ({kind: 'source', source: file})
const relationship = (kind, from, to, evidence) => ({
  id: `${kind}:${from}->${to}`,
  kind,
  from,
  to,
  confidence: 'authoritative',
  evidence: [at(evidence)],
})

/**
 * A repository-relative link target as the revision's files list it: without its fragment, `./` or `..` steps and a
 * trailing slash. One that leaves the repository is none of its files.
 */
function repositoryPath(link) {
  const target = path.posix.normalize(link.replace(/#.*$/u, '')).replace(/\/$/u, '')
  return target === '..' || target.startsWith('../') ? '' : target
}

/** Whether a `links` entry names a path in the repository: not a URL (`https:`, `mailto:`) and not an anchor alone. */
const localLink = link => !/^[a-z][a-z0-9+.-]*:|^#/iu.test(link)

/**
 * A record's entity: the fields it declares, its sections, Decision section, rejected alternatives and references,
 * and each `links` entry that names a repository path, with whether the revision has it (`exists`: one of its files,
 * or a folder holding some).
 */
function recordEntity(record, id, exists) {
  const {name: _name, ...facts} = record
  const localLinks = record.links.filter(localLink).map(link => ({link, exists: exists(repositoryPath(link))}))
  return {
    id,
    kind: RECORD_KINDS.includes(record.kind) ? record.kind : UNKNOWN_RECORD_KIND,
    label: record.title ?? record.name,
    confidence: 'authoritative',
    data: {...facts, localLinks, rejectedAlternatives: record.alternatives.length},
    evidence: [at(record.file)],
  }
}

/**
 * The paths the records govern. A path without wildcards is `literal`, naming one file or folder, and says whether the
 * revision has it (`exists`, however the path is written: `src/` or `./src/a.ts`); a glob says whether it `matches` any of the revision's `files`. Nothing about the files a
 * path matches is kept beyond that, so editing them changes no path, and no record that governs one.
 */
function pathEntities(records, files, exists) {
  const globs = [...new Set(records.flatMap(record => record.paths))].toSorted()
  return globs.map(glob => {
    const pattern = globPattern(glob)
    const literal = !/[*?]/u.test(glob)
    return {
      id: `${PATH_ID_PREFIX}${glob}`,
      kind: PATH_KIND,
      label: glob,
      confidence: 'authoritative',
      data: {
        glob,
        literal,
        ...(literal ? {exists: exists(repositoryPath(glob))} : {matches: files.some(file => pattern.test(file))}),
      },
      evidence: records.filter(record => record.paths.includes(glob)).map(record => at(record.file)),
    }
  })
}

/** A stage that adds each relationship `relationships(record, context)` gives for every record. */
function relationshipStage(name, relationships) {
  return {
    name,
    run(context) {
      for (const record of context.analysis.records) {
        for (const item of relationships(record, context)) context.graph.connect(item)
      }
    },
  }
}

/** Each record, as the entity of its kind. */
export const recordsStage = {
  name: DECISIONS.RECORDS,
  run({analysis: {records, ids, exists}, graph}) {
    for (const record of records) graph.entity(recordEntity(record, ids.get(record.file), exists))
  },
}

/** Each path a record governs. */
export const pathsStage = {
  name: DECISIONS.PATHS,
  run({analysis: {records, files, exists}, graph}) {
    for (const entity of pathEntities(records, files, exists)) graph.entity(entity)
  },
}

/** A record → each record its `supersedes` names that exists. */
export const supersessionStage = relationshipStage(DECISIONS.SUPERSESSION, (record, {analysis: {ids, recordIds}}) =>
  record.supersedes.filter(id => recordIds.has(id)).map(id => relationship(SUPERSEDES, ids.get(record.file), id, record.file)),
)

/** A record → each record it links to that exists. */
export const linksStage = relationshipStage(DECISIONS.LINKS, (record, {analysis: {ids}}) =>
  record.references
    .filter(reference => ids.has(reference.file))
    .map(reference => relationship(LINKS_TO, ids.get(record.file), ids.get(reference.file), record.file)),
)

/** A record → each path it governs. */
export const governanceStage = relationshipStage(DECISIONS.GOVERNANCE, (record, {analysis: {ids}}) =>
  [...new Set(record.paths)].map(glob => relationship(GOVERNS, ids.get(record.file), `${PATH_ID_PREFIX}${glob}`, record.file)),
)

/** The default pipeline: records and paths first, then the relationships between them. */
export const decisionsPipeline = new Pipeline([recordsStage, pathsStage, supersessionStage, linksStage, governanceStage])

/**
 * The context the stages share, from the `records` (record.mjs, in file name order) and the revision's `files`: its
 * analysis holds them, each record's entity ID by its file (`ids`), the set of those IDs (`recordIds`) and
 * `exists(path)`, whether the revision has a file or folder.
 */
export function decisionsContext({records, files}) {
  const ids = entityIds(records)
  const listed = new Set(files)
  // `.` is the repository's root, which every revision has.
  const exists = target => target === '.' || (Boolean(target) && (listed.has(target) || files.some(file => file.startsWith(`${target}/`))))
  return new Context({records, files, ids, recordIds: new Set(ids.values()), exists}, [])
}

/** Whether a file is a decision record: a Markdown file directly in the records' directory, its README aside. */
const isRecord = file =>
  path.posix.dirname(file) === RECORDS_DIRECTORY && file.endsWith('.md') && !NOT_RECORDS.includes(path.posix.basename(file))

/**
 * The extraction of the revision a `request` names (`@githubnext/projections-sdk/extractor`'s request, or a fixture's
 * from `fixtureRequest`), as `pipeline` (the default one, unless given) draws it. Everything is read from the
 * revision's files, never by running anything.
 */
export async function extract(request, pipeline = decisionsPipeline) {
  // A YAML parser, from the dependencies installed in the checkout: the extractor's folder holds no packages of its own.
  const {parse: parseYaml} = createRequire(path.join(request.checkout ?? request.root, 'package.json'))('yaml')
  // The revision's own files, as the runner lists them: never ignored scratch output or installed dependencies.
  const files = request.files()
  const contentOf = file => readFileSync(path.join(request.root, file))
  const records = files.filter(isRecord).map(file => readRecord(file, contentOf(file).toString('utf8'), parseYaml))
  const context = decisionsContext({records, files})
  await pipeline.run(context)
  return extraction({schema: SCHEMA, entities: context.graph.entities(), relationships: context.graph.relationships()})
}
