// Builds the Java built-ins' programs the CLI embeds: for spring-di, one runnable jar of the Java extractor SDK, the
// projections-spring library (with the helper sources it ships as resources) and the built-in's entry
// (cmd/spring-di), compiled for Java 17 with the JDK alone. The CLI runs it with the repository's own JDK.
//
//   node packages/extractors/sdk-java/scripts/publish.mjs
//
// The JDK is JAVA_HOME's, else javac and jar on PATH. Without a JDK 17 or newer, a build omits the programs with a
// warning (spring-di then reports that the distribution was built without its program), unless
// PROJECTIONS_REQUIRE_HELPERS=1, which every release and CI build sets, or this script is run directly.
import {spawnSync} from 'node:child_process'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const sdk = fileURLToPath(new URL('..', import.meta.url))

/** The gitignored output the CLI's build embeds, and a source checkout's built-ins run their programs from. */
export const programsDirectory = path.join(sdk, 'cmd', 'publish')

/** Each Java built-in's program: its jar, its entry's main class, and the projects whose sources and resources it holds. */
export const programs = [
  {
    builtIn: 'spring-di',
    jar: 'projections-spring-di.jar',
    main: 'com.githubnext.projections.cmd.springdi.Main',
    projects: ['extractor', 'spring', 'cmd/spring-di'],
  },
]

/** The Java release every program is compiled for, and the oldest JDK that builds it: the SDK's floor. */
const release = 17

/** When every entry of a program's jar says it was written, so the same classes make the same jar. */
const written = new Date('1980-01-02T00:00:00Z')

class Unavailable extends Error {}

/** A JDK tool: JAVA_HOME's, else the one on PATH. */
const tool = (name, env) => (env.JAVA_HOME ? path.join(env.JAVA_HOME, 'bin', name) : name)

/** The feature release of the JDK whose `javac` is `javac`. */
function jdkRelease(javac, env) {
  const probe = spawnSync(javac, ['-version'], {env, encoding: 'utf8'})
  if (probe.error) throw new Unavailable(`\`${javac}\` could not be run (${probe.error.code ?? probe.error.message})`)
  const said = `${probe.stdout}${probe.stderr}`.trim()
  const version = /javac (\d+)/u.exec(said)?.[1]
  if (probe.status !== 0 || !version) throw new Unavailable(`\`${javac} -version\` failed: ${said}`)
  if (Number(version) < release) throw new Unavailable(`\`${javac}\` is JDK ${version}; ${release} or newer is required`)
  return Number(version)
}

/** Runs a JDK tool, failing with its status. */
function run(command, args, env) {
  const result = spawnSync(command, args, {env, stdio: ['ignore', 'inherit', 'inherit']})
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed with ${result.status}`)
}

/** Every regular file under `directory`, relative to it with `/`, sorted. */
const filesUnder = directory =>
  existsSync(directory)
    ? readdirSync(directory, {recursive: true, withFileTypes: true})
        .filter(entry => entry.isFile())
        .map(entry => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
        .toSorted()
    : []

/** Builds `program`'s jar into `output`, with the JDK's `javac` and `jar`. */
function build(program, output, env) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'projections-java-program-'))
  try {
    const classes = path.join(scratch, 'classes')
    const sources = program.projects.flatMap(project =>
      filesUnder(path.join(sdk, project, 'src/main/java'))
        .filter(file => file.endsWith('.java'))
        .map(file => path.join(sdk, project, 'src/main/java', file)),
    )
    const list = path.join(scratch, 'sources.txt')
    writeFileSync(list, sources.map(source => `"${source.replaceAll('\\', '\\\\')}"`).join('\n'))
    run(tool('javac', env), ['--release', String(release), '-encoding', 'utf8', '-Xlint:all', '-Werror', '-d', classes, `@${list}`], env)
    for (const project of program.projects) {
      const resources = path.join(sdk, project, 'src/main/resources')
      if (existsSync(resources)) cpSync(resources, classes, {recursive: true})
    }
    mkdirSync(path.join(classes, 'META-INF'), {recursive: true})
    writeFileSync(
      path.join(classes, 'META-INF', 'MANIFEST.MF'),
      ['Manifest-Version: 1.0', `Main-Class: ${program.main}`, 'Implementation-Vendor: GitHub Next', '', ''].join('\r\n'),
    )
    // Each file named in order, at one time, so the same classes make the same jar: the CLI's build embeds the jar,
    // and rebuilds whenever its bytes change.
    const entries = filesUnder(classes)
    for (const entry of entries) utimesSync(path.join(classes, entry), written, written)
    const names = path.join(scratch, 'entries.txt')
    writeFileSync(
      names,
      entries
        .flatMap(entry => ['-C', classes, entry])
        .map(part => `"${part.replaceAll('\\', '\\\\')}"`)
        .join('\n'),
    )
    // jar writes each entry's time in its JVM's time zone, so it packs in UTC wherever it runs.
    run(
      tool('jar', env),
      ['-J-Duser.timezone=UTC', '--create', '--no-manifest', '--file', path.join(output, program.jar), `@${names}`],
      env,
    )
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

/** Whether two directories hold the same files with the same bytes (the programs' are flat). */
function sameFiles(left, right) {
  if (!existsSync(right)) return false
  const names = readdirSync(left).toSorted()
  if (JSON.stringify(names) !== JSON.stringify(readdirSync(right).toSorted())) return false
  return names.every(name => readFileSync(path.join(left, name)).equals(readFileSync(path.join(right, name))))
}

/**
 * Builds the Java built-ins' programs into `programsDirectory` and returns it; `null` without a JDK 17 or newer unless
 * `strict`, after removing an earlier build's programs, which would otherwise be embedded as this checkout's.
 */
export function publishJavaPrograms({
  strict = process.env.PROJECTIONS_REQUIRE_HELPERS === '1',
  log = message => console.error(message),
} = {}) {
  const env = process.env
  let version
  try {
    version = jdkRelease(tool('javac', env), env)
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error
    const message = `The Java built-ins' programs require a JDK ${release} or newer at build time (JAVA_HOME, or javac and jar on PATH): ${error.message}.`
    if (strict) {
      throw new Error(`${message} Every extractor helper is required (PROJECTIONS_REQUIRE_HELPERS=1 or an explicit publish).`, {
        cause: error,
      })
    }
    log(
      `\n${'*'.repeat(78)}\nWARNING: ${message}\nOmitting them: ${programs.map(program => program.builtIn).join(' and ')} will report that this distribution was built without its program.\nSet PROJECTIONS_REQUIRE_HELPERS=1 to fail instead.\n${'*'.repeat(78)}\n`,
    )
    rmSync(programsDirectory, {recursive: true, force: true})
    return null
  }
  const staging = mkdtempSync(path.join(tmpdir(), 'projections-java-programs-'))
  try {
    for (const program of programs) build(program, staging, env)
    verifyJavaPrograms(staging)
    if (!sameFiles(staging, programsDirectory)) {
      rmSync(programsDirectory, {recursive: true, force: true})
      cpSync(staging, programsDirectory, {recursive: true})
    }
  } finally {
    rmSync(staging, {recursive: true, force: true})
  }
  log(`Published the Java built-ins' programs with JDK ${version} to ${programsDirectory}`)
  return programsDirectory
}

/** Verifies that the published programs are only their jars, each holding only first-party code and its manifest. */
export function verifyJavaPrograms(directory = programsDirectory) {
  const files = readdirSync(directory).toSorted()
  const expected = programs.map(program => program.jar).toSorted()
  if (JSON.stringify(files) !== JSON.stringify(expected)) {
    throw new Error(`The Java built-ins' programs must be only ${expected.join(', ')}; found ${files.join(', ')}`)
  }
  for (const program of programs) {
    const listing = spawnSync(tool('jar', process.env), ['--list', '--file', path.join(directory, program.jar)], {encoding: 'utf8'})
    if (listing.status !== 0) throw new Error(`jar --list of ${program.jar} failed: ${listing.stderr}`)
    const foreign = listing.stdout
      .split(/\r?\n/u)
      .filter(entry => entry && entry !== 'META-INF/MANIFEST.MF' && !entry.startsWith('com/githubnext/projections/'))
    if (foreign.length) throw new Error(`${program.jar} must hold only first-party code; found ${foreign.join(', ')}`)
  }
  return directory
}

if (import.meta.main) {
  try {
    publishJavaPrograms({strict: true})
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
