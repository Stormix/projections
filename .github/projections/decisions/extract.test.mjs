// node --test .github/projections/decisions/
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {fixtureRequest, isolated, matchGolden} from '@githubnext/projections-sdk/extractor/testing'
import {parse as parseYaml} from 'yaml'
import {alternative, readRecord} from './record.mjs'
import {DECISIONS, decisionsContext, decisionsPipeline, extract as extractRevision, globPattern} from './pipeline.mjs'

/** A record's text: front matter from `fields`, then `body`. */
const recordText = (fields, body) => `---\n${fields}\n---\n\n${body}`
const sections = '## Decision\n\nKeep it.\n\n## Why\n\nBecause.\n\n## Implications\n\n- None.\n'

/** The items `pipeline` draws for a revision of files in memory, as extract() reads a checkout's. */
async function extract(files, pipeline = decisionsPipeline) {
  const names = Object.keys(files).toSorted()
  const records = names.filter(file => /^\.decisions\/\d.*\.md$/u.test(file)).map(file => readRecord(file, files[file], parseYaml))
  const context = decisionsContext({records, files: names})
  await pipeline.run(context)
  return {entities: context.graph.entities(), relationships: context.graph.relationships()}
}

const byId = (items, id) => items.find(item => item.id === id)

test('a record reads as the facts it writes, an ID YAML reads as a number padded as its file name writes it', () => {
  const record = readRecord(
    '.decisions/0007-short.md',
    recordText(
      'id: 0007\ntitle: Short\nstatus: accepted\ndate: 2026-12-18\nkind: invariant\nsupersedes: 3\nkeywords: [a, b]\npaths: [src/**]\nlinks: [.decisions/0003-older.md, "https://example.com"]',
      `${sections}\n## Rejected alternatives\n\n- Long: it's long.\n- Medium\n  sized: wrapped: still one entry.\n- No reason given\n\nSee [0003](0003-older.md#why) and [the README](README.md).\n`,
    ),
    parseYaml,
  )
  assert.equal(record.id, '0007')
  assert.equal(record.fileId, '0007')
  assert.deepEqual(record.supersedes, ['0003'])
  assert.deepEqual(record.supersededBy, [])
  assert.deepEqual(record.sections, ['Decision', 'Why', 'Implications', 'Rejected alternatives'])
  assert.equal(record.decision, 'Keep it.')
  assert.deepEqual(record.alternatives, [
    {alternative: 'Long', reason: "it's long."},
    {alternative: 'Medium sized', reason: 'wrapped: still one entry.'},
    {alternative: 'No reason given'},
  ])
  // The `links` entry and the body link name the same record once; the README and the URL are no record.
  assert.deepEqual(record.references, [{id: '0003', file: '.decisions/0003-older.md'}])
})

test('an alternative is split at its first colon followed by a space', () => {
  assert.deepEqual(alternative('A: b: c'), {alternative: 'A', reason: 'b: c'})
  assert.deepEqual(alternative('A:b'), {alternative: 'A:b'})
  assert.deepEqual(alternative(': b'), {alternative: ': b'})
  // A name may hold colons of its own: a namespaced identifier keeps its reason.
  assert.deepEqual(alternative('`node:fs`: not suitable here'), {alternative: '`node:fs`', reason: 'not suitable here'})
  assert.deepEqual(alternative('std::fs: too low level'), {alternative: 'std::fs', reason: 'too low level'})
})

test('a record without front matter, or with headings only in code, has none of what it lacks', () => {
  const record = readRecord('.decisions/0001-bare.md', '# Bare\n\n```md\n## Decision\n```\n', parseYaml)
  assert.equal(record.frontMatter, false)
  assert.equal(record.id, undefined)
  assert.deepEqual(record.sections, [])
  assert.equal(record.decision, '')
  const unnamed = readRecord('.decisions/notes.md', recordText('id: 1', sections), parseYaml)
  assert.equal(unnamed.fileId, undefined)
})

test('globs match as the records write them', () => {
  assert.ok(globPattern('packages/**').test('packages/a/b.ts'))
  assert.ok(globPattern('**/*.ts').test('a.ts'))
  assert.ok(globPattern('**/*.ts').test('a/b/c.ts'))
  assert.ok(!globPattern('docs/*.md').test('docs/a/b.md'))
  assert.ok(globPattern('docs/a?.md').test('docs/ab.md'))
})

const revision = {
  '.decisions/0001-old.md': recordText(
    "id: '0001'\ntitle: Old\nstatus: superseded\nkind: decision\nsuperseded_by: ['0002']\npaths: [src/**]",
    sections,
  ),
  '.decisions/0002-new.md': recordText(
    "id: '0002'\ntitle: New\nstatus: accepted\nkind: principle\nsupersedes: ['0001', '0009']\npaths: [src/**, gone/**]",
    `${sections}\nLike [0001](0001-old.md) and [0008](0008-missing.md).\n`,
  ),
  '.decisions/0002-twin.md': recordText(
    "id: '0002'\ntitle: Twin\nkind: unknown\nlinks: [docs/guide.md#start, docs, docs/gone.md, 'https://example.com']",
    sections,
  ),
  '.decisions/README.md': '# Decisions\n',
  'src/a.ts': 'a',
  'src/b.ts': 'b',
  'docs/guide.md': '# Guide\n',
}

test('records are keyed by the IDs they declare, a second claim on one by its file name', async () => {
  const {entities} = await extract(revision)
  assert.deepEqual(
    entities.map(entity => [entity.id, entity.kind, entity.label]),
    [
      ['0001', 'decision', 'Old'],
      ['0002', 'principle', 'New'],
      ['0002-twin', 'record', 'Twin'],
      ['path:gone/**', 'path', 'gone/**'],
      ['path:src/**', 'path', 'src/**'],
    ],
  )
  assert.equal(byId(entities, '0002-twin').data.id, '0002')
  assert.equal(byId(entities, '0002').data.rejectedAlternatives, 0)
  assert.deepEqual(byId(entities, 'path:src/**').evidence, [
    {kind: 'source', source: '.decisions/0001-old.md'},
    {kind: 'source', source: '.decisions/0002-new.md'},
  ])
})

test('relationships join only records and paths that exist; the facts keep every name a record writes', async () => {
  const {entities, relationships} = await extract(revision)
  assert.deepEqual(relationships.map(relationship => relationship.id).toSorted(), [
    'governs:0001->path:src/**',
    'governs:0002->path:gone/**',
    'governs:0002->path:src/**',
    'links-to:0002->0001',
    'supersedes:0002->0001',
  ])
  assert.deepEqual(byId(entities, '0002').data.supersedes, ['0001', '0009'])
  assert.deepEqual(
    byId(entities, '0002').data.references.map(reference => reference.id),
    ['0001', '0008'],
  )
})

test('a governed glob says whether it matches a file, and editing or adding the files it matches changes nothing', async () => {
  const paths = async files => (await extract(files)).entities.filter(entity => entity.kind === 'path')
  const before = await paths(revision)
  assert.deepEqual(byId(before, 'path:gone/**').data, {glob: 'gone/**', literal: false, matches: false})
  assert.deepEqual(byId(before, 'path:src/**').data, {glob: 'src/**', literal: false, matches: true})
  assert.deepEqual(await paths({...revision, 'src/b.ts': 'b, edited', 'src/c.ts': 'c'}), before)
})

test("a team's pipeline drops or adds a stage by its name", async () => {
  const {relationships} = await extract(revision, decisionsPipeline.without(DECISIONS.LINKS))
  assert.ok(!relationships.some(relationship => relationship.kind === 'links-to'))
  const owners = {
    name: 'team/owners',
    run({analysis: {records, ids}, graph}) {
      for (const record of records) graph.entity({id: `owner:${ids.get(record.file)}`, kind: 'owner', label: record.name})
    },
  }
  const {entities} = await extract(revision, decisionsPipeline.after(DECISIONS.LINKS, owners))
  assert.ok(entities.some(entity => entity.id === 'owner:0002-twin'))
})

test('a link to a repository path says whether the revision has it; a URL is no local link', async () => {
  const {entities} = await extract(revision)
  assert.deepEqual(byId(entities, '0002-twin').data.localLinks, [
    {link: 'docs/guide.md#start', exists: true},
    {link: 'docs', exists: true},
    {link: 'docs/gone.md', exists: false},
  ])
})

/**
 * The fixture revisions: a repository of three records, the pull request the comparator tests read, that pull request
 * with the superseded record edited as well, and a rewrite.
 */
const fixtures = ['before', 'after', 'edited', 'rewritten']

test('each fixture revision extracts to its golden extraction, which comparator.test.yaml compares', async () => {
  for (const name of fixtures) {
    const root = fileURLToPath(new URL(`fixtures/${name}`, import.meta.url))
    matchGolden(
      fileURLToPath(new URL(`fixtures/${name}.json`, import.meta.url)),
      await isolated(() => extractRevision(fixtureRequest(root))),
    )
  }
})

test('a Decision keeps its code spans, backticks and all, and its HTML, so a change inside them is a change', () => {
  const decision = body => readRecord('.decisions/0001-a.md', recordText("id: '0001'", `## Decision\n\n${body}\n`), parseYaml).decision
  assert.notEqual(decision('Use `Result<Before>`.'), decision('Use `Result<After>`.'))
  assert.equal(decision('Use `Result<Before>` and <kbd>Ctrl</kbd>.'), 'Use `Result<Before>` and <kbd>Ctrl</kbd>.')
  // Emphasis and links are simplified only outside code spans, so `__init__` stays itself.
  assert.equal(decision('Use `__init__`, **not** [it](x.md).'), 'Use `__init__`, not it.')
  assert.notEqual(decision('Use `__init__`.'), decision('Use `init`.'))
  // Spaces inside a code span are kept: they can be the change.
  assert.notEqual(decision('Use `value === "a  b"`.'), decision('Use `value === "a b"`.'))
  assert.equal(decision('Use   `a  b`   here.'), 'Use `a  b` here.')
  // A link whose words are code loses its brackets and target, its code kept.
  assert.equal(decision('Use [`granit-parser`](https://crates.io/crates/granit-parser), pinned.'), 'Use `granit-parser`, pinned.')
  assert.equal(decision('See [the `Result` type][r].'), 'See the `Result` type.')
})

test("a Decision's link targets are kept beside its words, so a link that points elsewhere is a change", () => {
  const record = body => readRecord('.decisions/0001-a.md', recordText("id: '0001'", body), parseYaml)
  const v1 = record('## Decision\n\nUse [the schema](https://example.com/v1.json) and [the guide][g].\n\n## Why\n\n[g]: docs/g.md\n')
  const v2 = record('## Decision\n\nUse [the schema](https://example.com/v2.json) and [the guide][g].\n\n## Why\n\n[g]: docs/g.md\n')
  assert.equal(v1.decision, v2.decision)
  assert.deepEqual(v1.decisionLinks, ['https://example.com/v1.json', 'docs/g.md'])
  assert.deepEqual(v2.decisionLinks, ['https://example.com/v2.json', 'docs/g.md'])
  // A shortcut reference too, resolved by its definition wherever the body gives it.
  const shortcut = target => record(`## Decision\n\nUse [guide].\n\n## Why\n\n[guide]: ${target}\n`).decisionLinks
  assert.deepEqual(shortcut('https://example.com/v1'), ['https://example.com/v1'])
  assert.notDeepEqual(shortcut('https://example.com/v1'), shortcut('https://example.com/v2'))
})

test("a level-3 heading named Decision inside another section isn't the record's Decision", () => {
  const body = '## Why\n\n### Decision\n\nAn aside.\n\n## Decision\n\nThe real one.\n'
  assert.equal(readRecord('.decisions/0001-a.md', recordText("id: '0001'", body), parseYaml).decision, 'The real one.')
})

test('a body links to what its links name outside code: inline, with a title, or by a reference definition', () => {
  const body = [
    '## Decision',
    '',
    'See [one](0001-one.md "The first"), [two][2] and `[not](0003-code.md)`.',
    '',
    '[2]: 0002-two.md',
    '',
    '```md',
    '[fenced](0004-fenced.md)',
    '```',
  ].join('\n')
  const record = readRecord('.decisions/0009-x.md', recordText("id: '0009'", body), parseYaml)
  assert.deepEqual(
    record.references.map(reference => reference.id),
    ['0001', '0002'],
  )
})

test('a code span closes only on its own run of backticks, an escaped bracket and an unused definition make no link', () => {
  const body = [
    '## Decision',
    '',
    'Write ``a `b` [example](0099-code.md)`` and \\[old](0098-escaped.md), then [real](0001-one.md).',
    '',
    '[unused]: 0097-unused.md',
  ].join('\n')
  const record = readRecord('.decisions/0009-x.md', recordText("id: '0009'", body), parseYaml)
  assert.deepEqual(
    record.references.map(reference => reference.id),
    ['0001'],
  )
  assert.deepEqual(record.decisionLinks, ['0001-one.md'])
  assert.match(record.decision, /\x60\x60a \x60b\x60 \[example\]\(0099-code\.md\)\x60\x60/u)
})

test('a record that can have neither its ID nor its file name is keyed by its path, so the rules still see it', async () => {
  const {entities} = await extract({
    '.decisions/0001-valid.md': recordText("id: '0001'\ntitle: Valid", sections),
    '.decisions/0001.md': recordText("id: '0001'\ntitle: Bare", sections),
  })
  assert.deepEqual(
    entities.map(entity => [entity.id, entity.label]),
    [
      ['0001', 'Valid'],
      ['file:.decisions/0001.md', 'Bare'],
    ],
  )
})

test('a link is looked up as the repository lists it, and a literal path may name a folder', async () => {
  const {entities} = await extract({
    '.decisions/0001-a.md': recordText(
      "id: '0001'\nlinks: [./docs/guide.md, docs/../docs/guide.md#top, docs/, ../outside.md]\npaths: [src]",
      sections,
    ),
    'docs/guide.md': '# Guide\n',
    'src/a.ts': 'a',
    'src/b.ts': 'b',
  })
  assert.deepEqual(
    byId(entities, '0001').data.localLinks.map(link => link.exists),
    [true, true, true, false],
  )
  assert.deepEqual(byId(entities, 'path:src').data, {glob: 'src', literal: true, exists: true})
  // The repository's root, however it is written, exists.
  const root = await extract({'.decisions/0001-a.md': recordText("id: '0001'\nlinks: [., ./]\npaths: [.]", sections)})
  assert.deepEqual(
    byId(root.entities, '0001').data.localLinks.map(link => link.exists),
    [true, true],
  )
  assert.equal(byId(root.entities, 'path:.').data.exists, true)
})

test('a literal path exists however it is written', async () => {
  const {entities} = await extract({
    '.decisions/0001-a.md': recordText("id: '0001'\npaths: [src/, ./src/a.ts]", sections),
    'src/a.ts': 'a',
  })
  assert.equal(byId(entities, 'path:src/').data.exists, true)
  assert.equal(byId(entities, 'path:./src/a.ts').data.exists, true)
})

test('a four-backtick block holds triple-backtick examples, whose headings and links are code', () => {
  const example = ['\x60\x60\x60\x60md', '\x60\x60\x60', '## Why', '[old](0009-old.md)', '\x60\x60\x60', '\x60\x60\x60\x60'].join('\n')
  const record = readRecord('.decisions/0001-a.md', recordText("id: '0001'", `${sections}\n${example}\n`), parseYaml)
  assert.deepEqual(record.references, [])
  assert.deepEqual(record.sections, ['Decision', 'Why', 'Implications'])
})

test('an indented code block shows links rather than making them, but a list item indented under a list still links', () => {
  const body = `${sections}\nFor example:\n\n    [example](0099-not-a-record.md)\n\n- An item\n\n    continued: see [two](0002-two.md).\n`
  const record = readRecord('.decisions/0001-a.md', recordText("id: '0001'", body), parseYaml)
  assert.deepEqual(
    record.references.map(reference => reference.id),
    ['0002'],
  )
})

test('a body link to a records file whose name starts with no ID is kept, without one, for the rules to report', () => {
  const record = readRecord('.decisions/0001-a.md', recordText("id: '0001'", `${sections}\nSee [old](001-old.md).\n`), parseYaml)
  assert.deepEqual(record.references, [{file: '.decisions/001-old.md'}])
})
