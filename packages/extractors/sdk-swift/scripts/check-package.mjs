// Proves the Swift extractor SDK's source archive (release-asset.mjs) as a team would use it: every file sits in one
// projections-swift/ directory, with Package.swift at its root, the license and the README, whose links all point at
// this repository at the release's tag; the conformance driver and the scripts stay out; the manifest declares the
// library products; and an extractor package outside the repository that depends on the unpacked archive by path builds
// with every warning an error and runs: it writes its extraction for a request, and its extension passes the testing
// harness.
//
//   node packages/extractors/sdk-swift/scripts/check-package.mjs [--archive FILE]
//
// Without --archive it packs the archive first, into a temporary directory. The release proof's swift-package job
// passes the release asset; the swift gate runs it without.
import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {packageName, packSwift, products, sdkVersion} from './release-asset.mjs'

/** The tar that reads the archive: Windows' own, since Git Bash's GNU tar, first on PATH there, reads `C:` as a host. */
const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'

/** The files and directories the package must hold, relative to its directory. */
const required = ['.gitignore', 'LICENSE', 'Package.swift', 'README.md', ...products.map(product => `Sources/${product}`)]

/** What stays in this repository: the conformance driver, which depends on the SDK by a path into it, and the scripts. */
const excluded = ['Conformance', 'scripts']

/** The proof extractor's manifest: it depends on the unpacked package by path, under the identity the mirror gives it. */
const manifest = `// swift-tools-version: 6.4
import PackageDescription

let package = Package(
    name: "proof",
    platforms: [.macOS(.v15)],
    dependencies: [.package(path: "../${packageName}")],
    targets: [
        .executableTarget(
            name: "Proof",
            dependencies: [
                .product(name: "ProjectionsExtractor", package: "${packageName}"),
                .product(name: "ProjectionsExtractorTesting", package: "${packageName}"),
            ]
        )
    ],
    swiftLanguageModes: [.v6]
)
`

/** The proof extractor: an entity per file, checked by the harness against an extension that adds one more. */
const proof = `import ProjectionsExtractor
import ProjectionsExtractorTesting

func extract(_ request: Request, extended: Bool) throws -> Extraction {
    var extraction = Extraction()
    for path in try request.files() {
        extraction.entities.append(Entity(id: "file:\\(path)", kind: "file", label: path))
    }
    if extended {
        extraction.entities.append(Entity(id: "proof:extended", kind: "note", label: "extended"))
    }
    return extraction
}

@main
struct Proof {
    static func main() {
        Extractor.run { request in
            let composition = try Preservation.compose(
                builtIn: { try extract(request, extended: false) },
                extend: { try extract(request, extended: true) }
            )
            guard composition.added == ["proof:extended"] else {
                throw Extractor.fail("The harness found \\(composition.added) added")
            }
            return try extract(request, extended: false)
        }
    }
}
`

/** A request for a materialized revision at `root`. */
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

/** What's wrong with the archive's entries: one outside the package's directory. */
function entryProblems(archive) {
  const entries = execFileSync(tar, ['-tzf', archive], {encoding: 'utf8'}).split(/\r?\n/u).filter(Boolean)
  const outside = entries.filter(entry => !entry.startsWith(`${packageName}/`))
  return outside.length ? [`${archive} holds ${outside.join(', ')}, outside ${packageName}/`] : []
}

/** What's wrong with the unpacked package at `directory`, at `version`: a file missing or kept out, or a link. */
function contentProblems(directory, version) {
  const missing = required.filter(path => !existsSync(join(directory, path))).map(path => `The archive has no ${path}`)
  const kept = excluded.filter(path => existsSync(join(directory, path))).map(path => `The archive holds ${path}, which stays here`)
  const readme = readFileSync(join(directory, 'README.md'), 'utf8')
  const links = [...readme.matchAll(/\]\(([^)\s]+)\)/gu)].map(match => match[1])
  const tag = `/blob/v${version}/`
  const relative = links
    .filter(
      link =>
        !/^(?:https?:|#|mailto:)/u.test(link) ||
        (link.startsWith('https://github.com/githubnext/projections/blob/') && !link.includes(tag)),
    )
    .map(link => `The README links to ${link}, which isn't this repository at v${version}`)
  return [...missing, ...kept, ...relative]
}

/** What's wrong with the manifest: a library product it doesn't declare. */
function manifestProblems(directory) {
  const dumped = JSON.parse(execFileSync('swift', ['package', 'dump-package', '--package-path', directory], {encoding: 'utf8'}))
  const declared = new Set(dumped.products.filter(product => 'library' in product.type).map(product => product.name))
  return products.filter(product => !declared.has(product)).map(product => `Package.swift declares no library ${product}`)
}

/** Builds the proof extractor on the unpacked package and runs it; what's wrong with what it writes. */
function runProblems(scratch) {
  const package_ = join(scratch, 'proof')
  mkdirSync(join(package_, 'Sources/Proof'), {recursive: true})
  writeFileSync(join(package_, 'Package.swift'), manifest)
  writeFileSync(join(package_, 'Sources/Proof/Proof.swift'), proof)
  const build = ['--package-path', package_, '--scratch-path', join(scratch, 'build')]
  execFileSync('swift', ['build', ...build, '-Xswiftc', '-warnings-as-errors'], {stdio: ['ignore', 'inherit', 'inherit']})
  const bin = execFileSync('swift', ['build', ...build, '--show-bin-path'], {encoding: 'utf8'}).trim()
  const revision = join(scratch, 'revision')
  mkdirSync(revision)
  writeFileSync(join(revision, 'README.md'), '# Proof\n')
  const output = execFileSync(join(bin, 'Proof'), {input: request(revision), encoding: 'utf8'})
  const ids = JSON.parse(output).entities?.map(entity => entity.id)
  return JSON.stringify(ids) === JSON.stringify(['file:README.md']) ? [] : [`The proof extractor wrote ${output}, not the README's entity`]
}

function main() {
  const {values} = parseArgs({options: {archive: {type: 'string'}}})
  const scratch = mkdtempSync(join(tmpdir(), 'projections-swift-check-'))
  try {
    const archive = values.archive ? resolve(values.archive) : join(scratch, packSwift(scratch))
    const version = sdkVersion()
    execFileSync(tar, ['-xzf', archive, '-C', scratch])
    const directory = join(scratch, packageName)
    const problems = [...entryProblems(archive), ...contentProblems(directory, version)]
    if (!problems.length) problems.push(...manifestProblems(directory), ...runProblems(scratch))
    for (const problem of problems) console.error(problem)
    if (problems.length) process.exitCode = 1
    else console.log(`${archive}: ${packageName} at ${version}, and an extractor built on it runs`)
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
