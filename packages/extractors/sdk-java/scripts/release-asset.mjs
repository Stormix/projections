// Packs the Java extractor SDK's artifacts as a Maven repository, the release asset a team adds as a file repository
// until Maven Central is approved (docs/design/proposals/extractor-sdks.md#per-ecosystem): for each artifact
// (`projections-extractor`, `projections-extractor-testing` and `projections-spring`, spring-di's library), its jar,
// sources jar, javadoc jar and published POM, each with the checksums Maven verifies, and the artifact's
// maven-metadata.xml, zipped as githubnext-projections-maven-VERSION.zip. It builds with the JDK alone (javac, jar, javadoc), for Java 17.
//
//   node packages/extractors/sdk-java/scripts/release-asset.mjs OUTPUT
//
// Writes OUTPUT/githubnext-projections-maven-VERSION.zip, its .sha256 and OUTPUT/asset-name (the file name, for the
// workflow). check-maven.mjs proves the zip.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const sdk = fileURLToPath(new URL('..', import.meta.url))

/** The group every artifact is published under (packages/extractors/sdk-java/README.md). */
export const groupId = 'com.githubnext.projections'

/**
 * The artifacts, in dependency order: each one's directory, artifactId, the Java module name its jar declares, and the
 * artifacts of the group its POM must depend on, so a build that resolves it alone gets them.
 */
export const artifacts = [
  {directory: 'extractor', artifactId: 'projections-extractor', module: 'com.githubnext.projections.extractor', requires: []},
  {
    directory: 'extractor-testing',
    artifactId: 'projections-extractor-testing',
    module: 'com.githubnext.projections.extractor.testing',
    requires: ['projections-extractor'],
  },
  {
    directory: 'spring',
    artifactId: 'projections-spring',
    module: 'com.githubnext.projections.extractors.spring',
    requires: ['projections-extractor'],
  },
]

/** The Java release every artifact is compiled for: the SDK's floor. */
const release = '17'

/**
 * The Java release of the classes a jar keeps apart for it (`src/main/java22`, under `META-INF/versions/22`): the first
 * with the foreign function API, through which the SDK reads without following a link where the JDK offers no
 * `SecureDirectoryStream`. Packing them needs a JDK of at least this version.
 */
export const versionedRelease = 22

/** The feature version of the `javac` on PATH: 17 for `javac 17.0.12`. */
export function jdkFeature() {
  const said = execFileSync('javac', ['-version'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']})
  const found = /javac (\d+)/u.exec(said)
  if (!found) throw new Error(`javac -version said ${said.trim()}, which names no version`)
  return Number(found[1])
}

/** The checksums Maven verifies for each file it downloads: each file's extension and its algorithm. */
export const checksums = ['sha1', 'md5', 'sha256', 'sha512']

/** The SDK's version: its published POM's own `<version>`, which `tools version` sets. */
export function sdkVersion() {
  return pomVersion(readFileSync(join(sdk, 'extractor/pom.xml'), 'utf8'))
}

/** A POM's own `<version>`: the first after its `<artifactId>`, before any dependency. */
export function pomVersion(pom) {
  const end = pom.indexOf('<dependencies>')
  const own = end < 0 ? pom : pom.slice(0, end)
  const found = /<artifactId>[^<]*<\/artifactId>\s*<version>([^<]+)<\/version>/u.exec(own)
  if (!found) throw new Error('The POM has no <version> after its <artifactId>')
  return found[1]
}

/** Runs a JDK tool, failing with its output. */
const jdk = (tool, args) => execFileSync(tool, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']})

/** Every `.java` file under `directory`, sorted. */
export const sourcesUnder = directory =>
  readdirSync(directory, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && entry.name.endsWith('.java'))
    .map(entry => join(entry.parentPath, entry.name))
    .toSorted()

/** The jar's manifest: the module name a module path gives it, and what it is. */
const manifest = (artifact, version) =>
  [
    'Manifest-Version: 1.0',
    `Automatic-Module-Name: ${artifact.module}`,
    `Implementation-Title: ${artifact.artifactId}`,
    `Implementation-Version: ${version}`,
    'Implementation-Vendor: GitHub Next',
    '',
  ].join('\n')

/** Builds one artifact's jars and POM into `files`, against the classes of the artifacts before it; returns its classes. */
function build(artifact, version, scratch, classpath, files) {
  const sources = join(sdk, artifact.directory, 'src/main/java')
  const classes = join(scratch, artifact.artifactId, 'classes')
  const docs = join(scratch, artifact.artifactId, 'docs')
  const path = classpath.length ? ['-cp', classpath.join(delimiter)] : []
  const compiled = ['--release', release, '-encoding', 'utf8', ...path, ...sourcesUnder(sources)]
  jdk('javac', ['-Xlint:all', '-Werror', '-d', classes, ...compiled])
  const manifestFile = join(scratch, artifact.artifactId, 'MANIFEST.MF')
  writeFileSync(manifestFile, manifest(artifact, version))
  const base = join(files, `${artifact.artifactId}-${version}`)
  // Resources (spring-di's helper sources, compiled at extraction time) ship beside the classes.
  const resources = join(sdk, artifact.directory, 'src/main/resources')
  const bundled = existsSync(resources) ? ['-C', resources, '.'] : []
  // A multi-release jar: Java 22 and newer load the versioned classes in place of their Java 17 versions.
  const versionedSources = join(sdk, artifact.directory, `src/main/java${versionedRelease}`)
  const versioned = existsSync(versionedSources) ? join(scratch, artifact.artifactId, `classes-${versionedRelease}`) : undefined
  if (versioned) {
    if (jdkFeature() < versionedRelease) {
      throw new Error(`${artifact.artifactId} keeps classes for Java ${versionedRelease}: pack it with JDK ${versionedRelease} or newer`)
    }
    const against = ['-cp', [classes, ...classpath].join(delimiter)]
    jdk('javac', [
      '-Xlint:all',
      '-Werror',
      '--release',
      `${versionedRelease}`,
      '-encoding',
      'utf8',
      ...against,
      '-d',
      versioned,
      ...sourcesUnder(versionedSources),
    ])
  }
  const versionedClasses = versioned ? ['--release', `${versionedRelease}`, '-C', versioned, '.'] : []
  const versionedSourceFiles = versioned ? ['--release', `${versionedRelease}`, '-C', versionedSources, '.'] : []
  jdk('jar', ['--create', '--file', `${base}.jar`, '--manifest', manifestFile, '-C', classes, '.', ...bundled, ...versionedClasses])
  jdk('jar', ['--create', '--no-manifest', '--file', `${base}-sources.jar`, '-C', sources, '.', ...versionedSourceFiles])
  jdk('javadoc', ['-quiet', '-Xdoclint:all,-missing', '-d', docs, ...compiled])
  jdk('jar', ['--create', '--no-manifest', '--file', `${base}-javadoc.jar`, '-C', docs, '.'])
  cpSync(join(sdk, artifact.directory, 'pom.xml'), `${base}.pom`)
  return classes
}

/** The artifact's maven-metadata.xml, which names its one version. */
const metadata = (artifact, version) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<metadata>',
    `  <groupId>${groupId}</groupId>`,
    `  <artifactId>${artifact.artifactId}</artifactId>`,
    '  <versioning>',
    `    <latest>${version}</latest>`,
    `    <release>${version}</release>`,
    `    <versions><version>${version}</version></versions>`,
    '  </versioning>',
    '</metadata>',
    '',
  ].join('\n')

/** Writes each of `directory`'s files' checksums beside it, as Maven reads them: the digest alone. */
function writeChecksums(directory) {
  for (const name of readdirSync(directory, {withFileTypes: true})) {
    if (!name.isFile() || checksums.some(extension => name.name.endsWith(`.${extension}`))) continue
    const bytes = readFileSync(join(directory, name.name))
    for (const algorithm of checksums) {
      writeFileSync(join(directory, `${name.name}.${algorithm}`), createHash(algorithm).update(bytes).digest('hex'))
    }
  }
}

/** Packs the Maven repository of the SDK's artifacts into `output`; returns the zip's file name. */
export function packMaven(output) {
  const version = sdkVersion()
  const destination = resolve(output)
  mkdirSync(destination, {recursive: true})
  const scratch = mkdtempSync(join(tmpdir(), 'projections-maven-'))
  try {
    const repository = join(scratch, 'repository')
    const classpath = []
    for (const artifact of artifacts) {
      const directory = join(repository, ...groupId.split('.'), artifact.artifactId)
      const files = join(directory, version)
      mkdirSync(files, {recursive: true})
      classpath.push(build(artifact, version, scratch, classpath, files))
      writeChecksums(files)
      writeFileSync(join(directory, 'maven-metadata.xml'), metadata(artifact, version))
      writeChecksums(directory)
    }
    const filename = `githubnext-projections-maven-${version}.zip`
    jdk('jar', ['--create', '--no-manifest', '--file', join(destination, filename), '-C', repository, '.'])
    return filename
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [output] = process.argv.slice(2)
  if (!output) throw new Error('Usage: release-asset.mjs OUTPUT')
  const filename = packMaven(output)
  const digest = createHash('sha256')
    .update(readFileSync(join(resolve(output), filename)))
    .digest('hex')
  writeFileSync(join(resolve(output), `${filename}.sha256`), `${digest}  ${filename}\n`)
  writeFileSync(join(resolve(output), 'asset-name'), filename)
  console.log(`${filename} (sha256 ${digest})`)
}
