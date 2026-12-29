// Proves the Ruby extractor SDK's gem as the release attaches it: built twice from this commit, the same bytes; holding
// the SDK's library, README and license alone, at the release's version, for Ruby 3.3 and later, depending on Fiddle
// alone; and, installed by RubyGems into an empty directory, running an extractor that reads a file of its revision and
// an extension test, outside this repository. The `ruby` gate runs it (but `check --fast`), and the release proof runs
// it on the gem it attaches (`--gem`), which it builds once more to compare.
//
//   node packages/extractors/sdk-ruby/scripts/check-gem.mjs [--gem <file>]
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {buildGem, gemVersion, name, run, sdk} from './release-asset.mjs'

/** The gemspec's facts the proof holds the gem to, besides its files. */
export const expected = {
  name,
  requiredRuby: '>= 3.3',
  dependencies: [['fiddle', '~> 1.1, >= 1.1.1']],
  license: 'MIT',
}

/** What the gem in `file` says of itself: its name, version, required Ruby, runtime dependencies, license and files. */
export function inspectGem(file) {
  const script = `
    require "json"
    require "rubygems/package"
    spec = Gem::Package.new(ARGV[0]).spec
    puts JSON.generate({
      name: spec.name, version: spec.version.to_s, requiredRuby: spec.required_ruby_version.to_s,
      dependencies: spec.runtime_dependencies.map { |dependency| [dependency.name, dependency.requirement.to_s] },
      license: spec.license, files: spec.files.sort
    })`
  return JSON.parse(run('ruby', ['-e', script, file]))
}

/**
 * The files the gem in `directory` (the SDK's, unless given) must hold: its library, its README and the license, as Git
 * tracks them, less those deleted from the working tree and not yet staged, which `git ls-files` still lists and the
 * gemspec's glob doesn't.
 */
export function trackedFiles(directory = sdk) {
  const paths = ['lib', 'README.md', 'LICENSE']
  const deleted = new Set(run('git', ['ls-files', '-z', '--deleted', '--', ...paths], {cwd: directory}).split('\0'))
  return run('git', ['ls-files', '-z', '--', ...paths], {cwd: directory})
    .split('\0')
    .filter(path => !deleted.has(path) && (path.endsWith('.rb') || path === 'README.md' || path === 'LICENSE'))
    .toSorted()
}

/** What's wrong with the gem `facts` describe, at `version`. */
export function gemProblems(facts, version, files) {
  const problems = []
  for (const [key, value] of Object.entries({...expected, version})) {
    if (JSON.stringify(facts[key]) !== JSON.stringify(value)) {
      problems.push(`${key} is ${JSON.stringify(facts[key])}, not ${JSON.stringify(value)}`)
    }
  }
  const extra = facts.files.filter(file => !files.includes(file))
  const missing = files.filter(file => !facts.files.includes(file))
  if (extra.length) problems.push(`the gem holds ${extra.join(', ')}, which isn't the SDK's library, README or license`)
  if (missing.length) problems.push(`the gem lacks ${missing.join(', ')}`)
  return problems
}

/** An extractor and an extension test, outside this repository, on the gem `file` installed into an empty directory. */
function installed(file, version, scratch) {
  const home = join(scratch, 'gems')
  run('ruby', ['-S', 'gem', 'install', '--local', '--ignore-dependencies', '--no-document', '--install-dir', home, file])
  const revision = join(scratch, 'revision')
  run('git', ['init', '-q', revision])
  writeFileSync(join(revision, 'Gemfile'), 'gem "rails"\n')
  const request = {
    protocolVersion: 0,
    projection: {id: 'gem', definition: {id: 'gem'}},
    repository: {mode: 'in-place', root: revision, revision: {kind: 'commit', ref: 'HEAD', commit: '0'.repeat(40), dirty: false}},
    capabilities: {trusted: false, network: false},
  }
  // The installed gem alone, at its version, beside the gems Ruby installed (Fiddle among them).
  const environment = {
    ...process.env,
    GEM_HOME: home,
    GEM_PATH: [home, run('ruby', ['-e', 'print Gem.default_dir'])].join(process.platform === 'win32' ? ';' : ':'),
  }
  const extractor = `
    gem "${name}", "= ${version}"
    require "githubnext/projections"
    raise "loaded #{$LOADED_FEATURES.grep(/projections\\.rb/)}" unless $LOADED_FEATURES.grep(/githubnext\\/projections\\.rb/).all? { |path| path.start_with?(File.realpath(ENV["GEM_HOME"])) }
    GitHubNext::Projections.run do |request|
      {entities: request.files.map { |path| {id: "file:#{path}", kind: "file", label: request.read_text(path).strip} }}
    end`
  const extraction = JSON.parse(run('ruby', ['-e', extractor], {cwd: scratch, env: environment, input: JSON.stringify(request)}))
  const label = extraction.entities?.[0]?.label
  if (label !== 'gem "rails"') throw new Error(`the installed gem's extractor drew ${JSON.stringify(extraction)}`)
  const extension = `
    gem "${name}", "= ${version}"
    require "githubnext/projections/testing"
    built_in = -> { {entities: [{id: "a", kind: "k", label: "A"}]} }
    extended = -> { {entities: [{id: "a", kind: "k", label: "A"}, {id: "b", kind: "k", label: "B"}]} }
    added = GitHubNext::Projections::Testing.compose(built_in, extended).added
    raise "added #{added}" unless added == ["b"]`
  run('ruby', ['-e', extension], {cwd: scratch, env: environment})
}

/** `version` as RubyGems writes it: a prerelease's hyphen as `.pre.` (`0.7.0-rc.4` is `0.7.0.pre.rc.4`). */
export const rubygemsVersion = version => run('ruby', ['-e', 'print Gem::Version.new(ARGV[0])', version])

function main() {
  const {values} = parseArgs({options: {gem: {type: 'string'}}})
  // The gem's own version, as RubyGems writes it; the asset's name keeps the release's spelling.
  const version = rubygemsVersion(gemVersion())
  // Its real path: macOS's temporary directory is under /var, a link to /private/var, where Ruby loads files from.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'projections-gem-')))
  try {
    // A gem given is held to one built again here, with the same toolchain, as two builds of this commit are.
    const file = values.gem ?? buildGem(join(scratch, 'first'))
    const again = buildGem(join(scratch, 'second'))
    if (!readFileSync(file).equals(readFileSync(again))) {
      throw new Error(`Building the gem again from this commit gave bytes other than ${file}'s`)
    }
    const problems = gemProblems(inspectGem(file), version, trackedFiles())
    if (problems.length) throw new Error(`${file}:\n${problems.map(problem => `- ${problem}`).join('\n')}`)
    installed(file, version, scratch)
    console.log(`${file}: the SDK's library at ${version}, installed and run outside the repository`)
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
