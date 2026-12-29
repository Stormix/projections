// Builds what the CLI embeds of the Java SDK:
//
// - the Java built-ins' programs: for each of spring-di and jpa-schema, one runnable jar of the Java extractor SDK, the
//   built-in's library (projections-spring, with the helper sources it ships as resources; jpa) and the built-in's
//   entry (cmd/<built-in>), compiled for Java 17 with the JDK alone. The CLI runs spring-di's with the repository's own
//   JDK and jpa-schema's with the machine's Java.
// - the Java extractor SDK's jar, projections-extractor.jar, which the runner puts on a custom Java extractor's class
//   path, so a team's Extract.java runs with nothing of the SDK in its repository. A multi-release jar like the one
//   the release's Maven repository holds (.decisions/0060), so it needs a JDK 22 or newer. Interim, until the SDK
//   publishes to Maven Central (.decisions/0091-sdks-bundled-until-their-registry-publishes.md).
//
//   node packages/extractors/sdk-java/scripts/publish.mjs [--only programs|sdk]
//
// The JDK is JAVA_HOME's, else javac and jar on PATH. Without a new enough JDK, a build omits what it can't build with
// a warning (spring-di and jpa-schema then report that the distribution was built without their program, and a Java extractor that
// the CLI was built without the SDK), unless PROJECTIONS_REQUIRE_HELPERS=1, which every release and CI build sets, or
// this script is run directly.
import {spawnSync} from 'node:child_process'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {sdkVersion, versionedRelease} from './release-asset.mjs'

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
  {
    builtIn: 'jpa-schema',
    jar: 'projections-jpa-schema.jar',
    main: 'com.githubnext.projections.cmd.jpaschema.Main',
    projects: ['extractor', 'jpa', 'cmd/jpa-schema'],
  },
]

/** Where the Java extractor SDK's jar is published: the gitignored output the CLI's build embeds, and a source build runs from. */
export const sdkDirectory = path.join(sdk, 'extractor', 'publish')

/** The Java extractor SDK's jar, which the runner puts on a custom Java extractor's class path. */
export const sdkJar = 'projections-extractor.jar'

/** The Java release every program and the SDK are compiled for, and the oldest JDK that builds the programs: the SDK's floor. */
const release = 17

/** When every entry of a program's jar says it was written, so the same classes make the same jar. */
const written = new Date('1980-01-02T00:00:00Z')

class Unavailable extends Error {}

/** A JDK tool: JAVA_HOME's, else the one on PATH. */
const tool = (name, env) => (env.JAVA_HOME ? path.join(env.JAVA_HOME, 'bin', name) : name)

/** The feature release of the JDK whose `javac` is `javac`, which must be at least `minimum`. */
function jdkRelease(javac, env, minimum = release) {
  const probe = spawnSync(javac, ['-version'], {env, encoding: 'utf8'})
  if (probe.error) throw new Unavailable(`\`${javac}\` could not be run (${probe.error.code ?? probe.error.message})`)
  const said = `${probe.stdout}${probe.stderr}`.trim()
  const version = /javac (\d+)/u.exec(said)?.[1]
  if (probe.status !== 0 || !version) throw new Unavailable(`\`${javac} -version\` failed: ${said}`)
  if (Number(version) < minimum) throw new Unavailable(`\`${javac}\` is JDK ${version}; ${minimum} or newer is required`)
  return Number(version)
}

/** setup-java's name for a JDK it installed, beside the default: `JAVA_HOME_<feature>_<architecture>`. */
const installedJdk = /^JAVA_HOME_(\d+)_(?:X64|AARCH64|ARM64)$/u

/**
 * The environment and JDK release the SDK's jar builds with: the JDK JAVA_HOME or PATH gives when it is new enough,
 * else the newest of those setup-java installed beside it that is (`JAVA_HOME_25_X64`), as where a job's default JDK
 * is older for its own suites. Throws the default's `Unavailable` when none is.
 */
function sdkJdk(env) {
  const beside = Object.entries(env)
    .map(([name, home]) => ({feature: Number(installedJdk.exec(name)?.[1]), home}))
    .filter(({feature, home}) => feature >= versionedRelease && home)
    .toSorted((left, right) => right.feature - left.feature)
    .map(({home}) => ({...env, JAVA_HOME: home}))
  let first
  for (const candidate of [env, ...beside]) {
    try {
      return {env: candidate, version: jdkRelease(tool('javac', candidate), candidate, versionedRelease)}
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error
      first ??= error
    }
  }
  throw first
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

/** A file of arguments for a JDK tool: each quoted, so paths with spaces pass whole. */
function argumentFile(file, parts) {
  writeFileSync(file, parts.map(part => `"${part.replaceAll('\\', '\\\\')}"`).join('\n'))
  return `@${file}`
}

/** Compiles every source under `sourceDirectory` for `target` into `classes`, against `classpath`. */
function compile(sourceDirectory, target, classes, classpath, scratch, env) {
  const sources = filesUnder(sourceDirectory)
    .filter(file => file.endsWith('.java'))
    .map(file => path.join(sourceDirectory, file))
  const against = classpath.length ? ['-cp', classpath.join(path.delimiter)] : []
  const list = argumentFile(path.join(scratch, `sources-${target}.txt`), sources)
  run(tool('javac', env), ['--release', String(target), '-encoding', 'utf8', '-Xlint:all', '-Werror', ...against, '-d', classes, list], env)
}

/**
 * Packs `classes`, with `manifest` as its manifest, into the jar `file`. Each file is named in order, at one time, so
 * the same classes make the same jar: the CLI's build embeds the jar, and rebuilds whenever its bytes change.
 */
function pack(classes, manifest, file, scratch, env) {
  mkdirSync(path.join(classes, 'META-INF'), {recursive: true})
  writeFileSync(path.join(classes, 'META-INF', 'MANIFEST.MF'), [...manifest, '', ''].join('\r\n'))
  const entries = filesUnder(classes)
  for (const entry of entries) utimesSync(path.join(classes, entry), written, written)
  const names = argumentFile(
    path.join(scratch, 'entries.txt'),
    entries.flatMap(entry => ['-C', classes, entry]),
  )
  // jar writes each entry's time in its JVM's time zone, so it packs in UTC wherever it runs.
  run(tool('jar', env), ['-J-Duser.timezone=UTC', '--create', '--no-manifest', '--file', file, names], env)
}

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
    const list = argumentFile(path.join(scratch, 'sources.txt'), sources)
    run(tool('javac', env), ['--release', String(release), '-encoding', 'utf8', '-Xlint:all', '-Werror', '-d', classes, list], env)
    for (const project of program.projects) {
      const resources = path.join(sdk, project, 'src/main/resources')
      if (existsSync(resources)) cpSync(resources, classes, {recursive: true})
    }
    pack(
      classes,
      ['Manifest-Version: 1.0', `Main-Class: ${program.main}`, 'Implementation-Vendor: GitHub Next'],
      path.join(output, program.jar),
      scratch,
      env,
    )
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

/**
 * Builds the SDK's jar as `file`: its classes for Java 17, and the classes it keeps for Java 22 under
 * `META-INF/versions/22`, a multi-release jar, as the release's Maven repository packs it.
 */
function buildSdk(file, env) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'projections-java-sdk-'))
  try {
    const classes = path.join(scratch, 'classes')
    compile(path.join(sdk, 'extractor/src/main/java'), release, classes, [], scratch, env)
    const versioned = path.join(sdk, `extractor/src/main/java${versionedRelease}`)
    if (existsSync(versioned)) {
      compile(versioned, versionedRelease, path.join(classes, 'META-INF/versions', String(versionedRelease)), [classes], scratch, env)
    }
    const manifest = [
      'Manifest-Version: 1.0',
      'Multi-Release: true',
      'Automatic-Module-Name: com.githubnext.projections.extractor',
      'Implementation-Title: projections-extractor',
      `Implementation-Version: ${sdkVersion()}`,
      'Implementation-Vendor: GitHub Next',
    ]
    pack(classes, manifest, file, scratch, env)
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

/**
 * Builds the Java extractor SDK's jar into `sdkDirectory` and returns it; `null` without a JDK 22 or newer unless
 * `strict`, after removing an earlier build's jar, which would otherwise be embedded as this checkout's.
 */
export function publishJavaSdk({strict = process.env.PROJECTIONS_REQUIRE_HELPERS === '1', log = message => console.error(message)} = {}) {
  let jdk
  try {
    jdk = sdkJdk(process.env)
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error
    const message = `The Java extractor SDK's jar requires a JDK ${versionedRelease} or newer at build time (JAVA_HOME, javac and jar on PATH, or a JAVA_HOME_<release>_X64 that setup-java installed), since it keeps classes for Java ${versionedRelease}: ${error.message}.`
    if (strict) {
      throw new Error(`${message} Every extractor helper is required (PROJECTIONS_REQUIRE_HELPERS=1 or an explicit publish).`, {
        cause: error,
      })
    }
    log(
      `\n${'*'.repeat(78)}\nWARNING: ${message}\nOmitting it: a Java extractor will report that this CLI was built without the Java extractor SDK.\nSet PROJECTIONS_REQUIRE_HELPERS=1 to fail instead.\n${'*'.repeat(78)}\n`,
    )
    rmSync(sdkDirectory, {recursive: true, force: true})
    return null
  }
  const {env, version} = jdk
  const staging = mkdtempSync(path.join(tmpdir(), 'projections-java-sdk-publish-'))
  try {
    buildSdk(path.join(staging, sdkJar), env)
    if (!sameFiles(staging, sdkDirectory)) {
      rmSync(sdkDirectory, {recursive: true, force: true})
      cpSync(staging, sdkDirectory, {recursive: true})
    }
  } finally {
    rmSync(staging, {recursive: true, force: true})
  }
  log(`Published the Java extractor SDK's jar with JDK ${version} to ${sdkDirectory}`)
  return sdkDirectory
}

if (import.meta.main) {
  const {values} = parseArgs({options: {only: {type: 'string'}}})
  try {
    if (values.only !== undefined && !['programs', 'sdk'].includes(values.only)) {
      throw new Error(`--only takes programs or sdk, not ${values.only}`)
    }
    if (values.only !== 'sdk') publishJavaPrograms({strict: true})
    if (values.only !== 'programs') publishJavaSdk({strict: true})
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
