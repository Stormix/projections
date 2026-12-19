import assert from 'node:assert/strict'
import {cp, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {TestContext} from 'node:test'

export const fixtures = join(import.meta.dirname, '../../../packages/extractors/drizzle-schema/tests/fixtures')

export async function revision(t: TestContext, dialect: string, format: string, step: number): Promise<string> {
  const source = join(fixtures, 'library', dialect, format)
  const root = await mkdtemp(join(tmpdir(), 'drizzle-revision-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const copy = (path: string) => cp(join(source, path), join(root, path), {recursive: true})
  await copy('drizzle.config.ts')
  if (format === '0.x') {
    // Leave newer snapshots on disk to check that the journal selects the revision.
    await copy('drizzle/meta')
    const path = join(root, 'drizzle/meta/_journal.json')
    const journal: unknown = JSON.parse(await readFile(path, 'utf8'))
    assert.ok(typeof journal === 'object' && journal !== null && 'entries' in journal && Array.isArray(journal.entries))
    await writeFile(path, JSON.stringify({...journal, entries: journal.entries.slice(0, step)}))
  } else {
    const folders = await readdir(join(source, 'drizzle'))
    for (const folder of folders.toSorted().slice(0, step)) await copy(join('drizzle', folder))
  }
  return root
}
