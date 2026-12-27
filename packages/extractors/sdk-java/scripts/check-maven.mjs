// Proves the Java extractor SDK's Maven repository (release-asset.mjs) as a team would use it: every artifact's jar,
// sources jar, javadoc jar and POM are where Maven looks for them, each with checksums that match, and each jar holds
// its artifact's resources (spring-di's helper sources); each POM carries the SDK's version, and the testing harness and
// spring-di's library depend on the SDK at it; and an extractor and an
// extension test compiled against the jars alone, for Java 17, run: the extractor writes its extraction for a request,
// the harness accepts an extension that keeps its built-in's items, and spring-di's library composes its stages.
//
//   node packages/extractors/sdk-java/scripts/check-maven.mjs [--zip FILE]
//
// Without --zip it packs the repository first, into a temporary directory. The release proof job passes the release
// asset; the java gate runs it without.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, join, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {artifacts, checksums, groupId, jdkFeature, packMaven, pomVersion, sdkVersion, versionedRelease} from './release-asset.mjs'

/** The SDK's directory. */
const sdk = fileURLToPath(new URL('..', import.meta.url))

/** The extractor the proof compiles against the jars: an entity per file, and an extension that adds one more. */
const proof = `import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.testing.Preservation;
import com.githubnext.projections.extractors.spring.SpringDi;

public final class Proof {
    static Extraction extract(Request request, boolean extended) {
        Extraction extraction = new Extraction();
        for (String path : request.files()) {
            extraction.entities().add(new Entity().id("file:" + path).kind("file").label(path));
        }
        if (extended) {
            extraction.entities().add(new Entity().id("proof:extended").kind("note").label("extended"));
        }
        return extraction;
    }

    public static void main(String[] args) {
        if (!SpringDi.defaults().names().contains(SpringDi.STAGE_METADATA)) {
            throw new IllegalStateException("spring-di's library composes " + SpringDi.defaults());
        }
        Extractor.run(request -> {
            Preservation.compose(() -> extract(request, false), () -> extract(request, true));
            return extract(request, false);
        });
    }
}
`

/** Parses each POM it's given with the JDK's XML parser, strictly, as Maven does: a POM it can't parse has no dependencies. */
const poms = `import java.io.File;
import javax.xml.parsers.DocumentBuilderFactory;

public final class Poms {
    public static void main(String[] args) throws Exception {
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        for (String pom : args) {
            String root = factory.newDocumentBuilder().parse(new File(pom)).getDocumentElement().getLocalName();
            if (!root.equals("project")) {
                throw new IllegalStateException(pom + " is a " + root + ", not a project");
            }
        }
    }
}
`

/** A request for a materialized revision at `root` holding one file. */
const request = root =>
  JSON.stringify({
    protocolVersion: 0,
    projection: {id: 'proof', definition: {id: 'proof'}},
    repository: {
      mode: 'materialized',
      root,
      revision: {kind: 'commit', ref: 'HEAD', commit: '0123456789abcdef0123456789abcdef01234567', dirty: false},
    },
    capabilities: {trusted: false, network: false},
  })

/**
 * What's wrong with an artifact's POM, `text`, at `version`: it names another artifact or version, depends on another
 * of the group's artifacts at another version, or lacks a dependency the artifact requires (`requires`), at the
 * version, which a build that resolves it alone needs: one that isn't optional and is in the compile scope.
 */
export function pomProblems(text, artifact, version) {
  const problems = []
  if (pomVersion(text) !== version) problems.push(`${artifact.artifactId}: its POM isn't ${version}`)
  if (!text.includes(`<groupId>${groupId}</groupId>`) || !text.includes(`<artifactId>${artifact.artifactId}</artifactId>`)) {
    problems.push(`${artifact.artifactId}: its POM names another artifact`)
  }
  const dependencies = [...text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/gu)].map(([, dependency]) => dependency)
  for (const dependency of dependencies) {
    if (dependency.includes(`<groupId>${groupId}</groupId>`) && !dependency.includes(`<version>${version}</version>`)) {
      problems.push(`${artifact.artifactId}: its POM depends on another artifact of ${groupId} at another version than ${version}`)
    }
  }
  for (const required of artifact.requires) {
    const found = dependencies.some(
      dependency =>
        dependency.includes(`<groupId>${groupId}</groupId>`) &&
        dependency.includes(`<artifactId>${required}</artifactId>`) &&
        dependency.includes(`<version>${version}</version>`) &&
        /<optional>([^<]*)<\/optional>/u.exec(dependency)?.[1].trim() !== 'true' &&
        (/<scope>([^<]*)<\/scope>/u.exec(dependency)?.[1].trim() ?? 'compile') === 'compile',
    )
    if (!found) {
      problems.push(
        `${artifact.artifactId}: its POM doesn't depend on ${required} ${version} for compiling, as a build that resolves it alone needs`,
      )
    }
  }
  return problems
}

/** What's wrong with one artifact's files in the repository at `repository`, at `version`. */
function artifactProblems(repository, artifact, version) {
  const problems = []
  const directory = join(repository, ...groupId.split('.'), artifact.artifactId, version)
  const base = `${artifact.artifactId}-${version}`
  for (const file of [`${base}.jar`, `${base}-sources.jar`, `${base}-javadoc.jar`, `${base}.pom`]) {
    const path = join(directory, file)
    if (!existsSync(path)) {
      problems.push(`${artifact.artifactId}: no ${file}`)
      continue
    }
    const bytes = readFileSync(path)
    for (const algorithm of checksums) {
      const sum = join(directory, `${file}.${algorithm}`)
      const expected = createHash(algorithm).update(bytes).digest('hex')
      if (!existsSync(sum) || readFileSync(sum, 'utf8').trim() !== expected) {
        problems.push(`${artifact.artifactId}: ${file}.${algorithm} doesn't match`)
      }
    }
  }
  const jar = join(directory, `${base}.jar`)
  if (artifact.directory === 'extractor' && existsSync(jar)) {
    const listed = execFileSync('jar', ['--list', '--file', jar], {encoding: 'utf8'}).split(/\r?\n/u)
    const native = `META-INF/versions/${versionedRelease}/com/githubnext/projections/extractor/NativeReads.class`
    if (!listed.includes(native)) {
      problems.push(`${artifact.artifactId}: its jar has no ${native}, which Java ${versionedRelease} reads with`)
    }
    const unpacked = mkdtempSync(join(tmpdir(), 'projections-manifest-'))
    try {
      execFileSync('jar', ['--extract', '--file', jar, 'META-INF/MANIFEST.MF'], {cwd: unpacked})
      if (!/^Multi-Release: true$/mu.test(readFileSync(join(unpacked, 'META-INF/MANIFEST.MF'), 'utf8'))) {
        problems.push(
          `${artifact.artifactId}: its jar isn't marked Multi-Release, so Java ${versionedRelease} wouldn't read its versioned classes`,
        )
      }
    } finally {
      rmSync(unpacked, {recursive: true, force: true})
    }
  }
  const pom = join(directory, `${base}.pom`)
  if (existsSync(pom)) problems.push(...pomProblems(readFileSync(pom, 'utf8'), artifact, version))
  if (existsSync(jar)) problems.push(...resourceProblems(jar, artifact))
  return problems
}

/** The resources of `artifact` (spring-di's helper sources, say) its jar lacks. */
function resourceProblems(jar, artifact) {
  const resources = join(sdk, artifact.directory, 'src/main/resources')
  if (!existsSync(resources)) return []
  const listed = new Set(execFileSync('jar', ['--list', '--file', jar], {encoding: 'utf8'}).split(/\r?\n/u))
  return readdirSync(resources, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => relative(resources, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .filter(name => !listed.has(name))
    .map(name => `${artifact.artifactId}: its jar lacks the resource ${name}`)
}

/**
 * The JDK of the SDK's floor (Java 17) where CI installed it beside a newer one, as setup-java names it on x64 and on
 * Arm (AARCH64; ARM64 as well, in case a runner names it so); undefined elsewhere. tools/cli's floorJdk reads the same
 * names for `tools test`, but a package script can't import tools/.
 */
export function floorJdk(env = process.env) {
  return env.JAVA_HOME_17_X64 ?? env.JAVA_HOME_17_AARCH64 ?? env.JAVA_HOME_17_ARM64
}

/** This JDK's java, and the floor's too where CI installed it beside a newer one. */
function proofJavas() {
  const floor = floorJdk()
  return ['java', ...(floor ? [join(floor, 'bin', 'java')] : [])]
}

/** Compiles and runs the proof against the repository's jars on each of `javas`: what's wrong, if anything. */
function runProblems(repository, version, scratch, javas) {
  const jars = artifacts.map(artifact =>
    join(repository, ...groupId.split('.'), artifact.artifactId, version, `${artifact.artifactId}-${version}.jar`),
  )
  const sources = join(scratch, 'proof')
  const classes = join(scratch, 'proof-classes')
  mkdirSync(sources, {recursive: true})
  writeFileSync(join(sources, 'Proof.java'), proof)
  writeFileSync(join(sources, 'Poms.java'), poms)
  const classpath = jars.join(delimiter)
  const compiled = [join(sources, 'Proof.java'), join(sources, 'Poms.java')]
  execFileSync('javac', ['--release', '17', '-Xlint:all', '-Werror', '-cp', classpath, '-d', classes, ...compiled], {stdio: 'inherit'})
  const pomFiles = artifacts.map(artifact =>
    join(repository, ...groupId.split('.'), artifact.artifactId, version, `${artifact.artifactId}-${version}.pom`),
  )
  execFileSync('java', ['-cp', classes, 'Poms', ...pomFiles], {stdio: 'inherit'})
  const revision = join(scratch, 'revision')
  mkdirSync(revision, {recursive: true})
  writeFileSync(join(revision, 'README.md'), '# Proof\n')
  return javas.flatMap(java => {
    const output = execFileSync(java, ['-cp', [classes, classpath].join(delimiter), 'Proof'], {
      input: request(revision),
      encoding: 'utf8',
    })
    const ids = JSON.parse(output).entities?.map(entity => entity.id)
    return JSON.stringify(ids) === JSON.stringify(['file:README.md'])
      ? []
      : [`The proof extractor on ${java} wrote ${output}, not the README's entity`]
  })
}

function main() {
  const {values} = parseArgs({options: {zip: {type: 'string'}}})
  // Packing the jar's Java 22 classes needs JDK 22: on an older one, a developer's gate skips what CI proves.
  if (!values.zip && !process.env.CI && jdkFeature() < versionedRelease) {
    console.log(`Skipped: packing the SDK needs JDK ${versionedRelease} or newer, and this is JDK ${jdkFeature()}`)
    return
  }
  const scratch = mkdtempSync(join(tmpdir(), 'projections-maven-check-'))
  try {
    const zip = values.zip ? resolve(values.zip) : join(scratch, packMaven(scratch))
    const version = sdkVersion()
    const repository = join(scratch, 'repository')
    mkdirSync(repository)
    execFileSync('jar', ['--extract', '--file', zip], {cwd: repository})
    const javas = proofJavas()
    const problems = [
      ...artifacts.flatMap(artifact => artifactProblems(repository, artifact, version)),
      ...runProblems(repository, version, scratch, javas),
    ]
    for (const problem of problems) console.error(problem)
    if (problems.length) process.exitCode = 1
    else console.log(`${zip}: ${artifacts.length} artifacts at ${version}, and an extractor built on them runs on ${javas.join(' and ')}`)
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
