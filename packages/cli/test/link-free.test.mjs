// A Java extractor on the Java SDK, run by the CLI with `extractor.linkFree`, reads the revision's files from the
// runner's copy with no links in it (.decisions/0072): on Java 17, where Windows and macOS have no directory walk that
// refuses links, its reads work, a link in the revision is never read through, and on Linux, where the SDK walks
// safely itself, the extraction is the one a run without the copy makes.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync, readdirSync} from 'node:fs'
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {executionEnvironment, runBounded} from './process.mjs'
import {commit, git} from './repository.mjs'

const windows = process.platform === 'win32'
const executable = fileURLToPath(new URL(`../dist/projections${windows ? '.exe' : ''}`, import.meta.url))
const sdk = fileURLToPath(new URL('../../extractors/sdk-java/extractor/src/main/java/', import.meta.url))

/** A JDK to run the extractor on: Java 17, the SDK's floor, where the runner image or setup-java names one. */
function jdk() {
  const homes = ['JAVA_HOME_17_X64', 'JAVA_HOME_17_ARM64', 'JAVA_HOME_17_arm64', 'JAVA_HOME'].map(name => process.env[name])
  return homes.find(home => home && existsSync(path.join(home, 'bin', `java${windows ? '.exe' : ''}`)))
}

const temporary = []
after(() => Promise.all(temporary.map(directory => rm(directory, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}))))
async function temporaryDirectory(prefix) {
  const made = await mkdtemp(path.join(tmpdir(), prefix))
  temporary.push(made)
  return made
}

/** Reads every file of the revision; one it can't read is an entity saying so, never its contents. */
const extractor = `
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;

public final class Main {
    public static void main(String[] args) {
        Extractor.run(request -> {
            Extraction extraction = new Extraction();
            for (String path : request.files()) {
                if (path.startsWith(".github/")) {
                    continue;
                }
                Entity entity = new Entity().id("file:" + path).kind("file");
                try {
                    entity.label(request.readText(path).trim());
                } catch (Exception refused) {
                    entity.kind("refused").label(path);
                }
                extraction.entities().add(entity);
            }
            return extraction;
        });
    }
}
`

/** The SDK and the extractor, compiled for Java 17 into a new directory: its classpath. */
async function compile(home) {
  const build = await temporaryDirectory('projections-link-free-build-')
  const sources = readdirSync(sdk, {recursive: true})
    .filter(name => name.endsWith('.java'))
    .map(name => path.join(sdk, name))
  await writeFile(path.join(build, 'Main.java'), extractor)
  // An argument file: the SDK's sources would be longer than Windows lets a command line be.
  const quoted = [...sources, path.join(build, 'Main.java')].map(source => `"${source.replaceAll('\\', '\\\\')}"`)
  await writeFile(path.join(build, 'sources.txt'), quoted.join('\n'))
  const classes = path.join(build, 'classes')
  execFileSync(path.join(home, 'bin', 'javac'), [
    '--release',
    '17',
    '-encoding',
    'utf8',
    '-d',
    classes,
    `@${path.join(build, 'sources.txt')}`,
  ])
  return classes
}

async function show(root, args) {
  const env = executionEnvironment(process.env)
  const output = await runBounded(executable, ['show', ...args, '--trust', '--json'], {
    label: 'Projections CLI',
    cwd: root,
    env,
    timeoutMs: 120_000,
  })
  return JSON.parse(output.stdout)
}

const files = document => Object.fromEntries(document.extraction.entities.map(entity => [entity.id, `${entity.kind}: ${entity.label}`]))

test('a Java 17 extractor declaring linkFree reads the copy with no links in it, in place and from another commit', async t => {
  const home = jdk()
  if (!home) {
    t.skip('No JDK: set JAVA_HOME (or JAVA_HOME_17_X64) to one')
    return
  }
  const classes = await compile(home)
  const outside = await temporaryDirectory('projections-link-free-outside-')
  await writeFile(path.join(outside, 'secret.txt'), 'outside the revision')
  const root = await temporaryDirectory('projections-link-free-repository-')
  git(root, 'init', '-q')
  git(root, 'config', 'user.name', 'CLI test')
  git(root, 'config', 'user.email', 'cli@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  await mkdir(path.join(root, 'src'))
  await writeFile(path.join(root, 'src/a.txt'), 'alpha')
  await writeFile(path.join(root, 'src/b.txt'), 'beta')
  // Windows makes a symlink only with a privilege the runner may lack; there the reads alone are the proof. A link is
  // left out of the copy even when it names a file inside: Git records the link, not the file.
  if (!windows) await symlink('a.txt', path.join(root, 'src/inner.txt'))
  const command = [path.join(home, 'bin', `java${windows ? '.exe' : ''}`), '-cp', classes, 'Main']
  for (const [id, linkFree] of [
    ['with-copy', ['linux', 'macos', 'windows']],
    ['without-copy', undefined],
  ]) {
    await mkdir(path.join(root, '.github/projections', id), {recursive: true})
    await writeFile(
      path.join(root, '.github/projections', id, 'projection.json'),
      JSON.stringify({id, title: id, extractor: {command, access: 'files', ...(linkFree && {linkFree})}, renderer: 'graph'}),
    )
  }
  const first = commit(root)
  await writeFile(path.join(root, 'src/b.txt'), 'beta, changed')
  commit(root)
  // A link out of the revision, untracked: Git lists it in the working tree, which is read in place.
  if (!windows) await symlink(path.join(outside, 'secret.txt'), path.join(root, 'src/outside.txt'))

  const committed = {'file:src/a.txt': 'file: alpha', 'file:src/b.txt': 'file: beta, changed'}
  if (!windows) committed['file:src/inner.txt'] = 'refused: src/inner.txt'
  const expected = windows ? committed : {...committed, 'file:src/outside.txt': 'refused: src/outside.txt'}
  const inPlace = await show(root, ['-p', 'with-copy'])
  assert.deepEqual(files(inPlace), expected)
  // The extraction names the links the copy left out, and says nothing of a copy that left none out.
  assert.equal(
    JSON.stringify(inPlace).includes('a copy with no links in it, which left out'),
    !windows,
    'the extraction names what the copy left out',
  )
  // Another commit is a temporary copy of it, from which the runner makes the copy with no links in it.
  const earlier = await show(root, [first, '-p', 'with-copy'])
  assert.deepEqual(files(earlier), {...committed, 'file:src/b.txt': 'file: beta'})
  assert.ok(!JSON.stringify([inPlace, earlier]).includes('outside the revision'), 'nothing outside the revision is read')
  // Where the SDK walks without following links itself, the copy changes nothing the extractor sees.
  if (process.platform === 'linux') {
    assert.deepEqual(files(await show(root, ['-p', 'without-copy'])), expected)
  }
})
