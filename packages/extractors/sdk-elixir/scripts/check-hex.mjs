// Proves the Elixir extractor SDK's Hex package (release-asset.mjs) as Hex and a team would use it: the tarball holds
// VERSION, CHECKSUM, metadata.config and contents.tar.gz, in that order, with the inner checksum Hex verifies; its
// metadata names the package and the release's version and lists exactly the files it holds, which are the ones
// mix.exs's `package` lists; Hex itself unpacks it to the same, where Hex is installed (always in CI); and an extractor
// in a Mix project that depends on the unpacked package alone builds with every warning an error and writes its
// extraction for a request.
//
//   node packages/extractors/sdk-elixir/scripts/check-hex.mjs [--tar FILE]
//
// Without --tar it packs the package first, into a temporary directory. The release proof job passes the release
// asset; the elixir gate runs it without.
import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {packageFiles, packageName, packHex, sdkVersion} from './release-asset.mjs'

/**
 * Unpacks the tarball (argv: the tarball, the directory to unpack its contents into) with OTP's tar alone, checks its
 * format, and prints what it holds, a `key value` line each: name, app, version, elixir, the number of requirements,
 * each file, and whether Hex unpacked it to the same (`hex yes`), or `hex absent`.
 */
const unpack = `[tarball, destination] = System.argv()

fail = fn message ->
  IO.puts(:stderr, message)
  System.halt(1)
end

bytes = File.read!(tarball)
{:ok, entries} = :erl_tar.extract({:binary, bytes}, [:memory])
names = Enum.map(entries, fn {name, _} -> List.to_string(name) end)
expected = ["VERSION", "CHECKSUM", "metadata.config", "contents.tar.gz"]
if names != expected, do: fail.("The tarball holds #{inspect(names)}, not #{inspect(expected)}")
files = Map.new(entries, fn {name, data} -> {List.to_string(name), data} end)
if files["VERSION"] != "3", do: fail.("The tarball's VERSION is #{inspect(files["VERSION"])}, not 3")
inner = files["VERSION"] <> files["metadata.config"] <> files["contents.tar.gz"]
checksum = Base.encode16(:crypto.hash(:sha256, inner))
if files["CHECKSUM"] != checksum, do: fail.("The tarball's CHECKSUM isn't the inner checksum #{checksum}")

config = destination <> ".config"
File.write!(config, files["metadata.config"])
{:ok, terms} = :file.consult(String.to_charlist(config))
metadata = Map.new(terms)
contents = {:binary, files["contents.tar.gz"]}
{:ok, held} = :erl_tar.extract(contents, [:compressed, :memory])
held = Enum.map(held, fn {name, _} -> List.to_string(name) end)
if held != metadata["files"], do: fail.("contents.tar.gz holds #{inspect(held)}, but its metadata lists #{inspect(metadata["files"])}")
File.mkdir_p!(destination)
:ok = :erl_tar.extract(contents, [:compressed, {:cwd, String.to_charlist(destination)}])

Mix.start()
Mix.Local.append_archives()

# Hex reads key-value lists as maps, so only the fields that are strings or lists of them are compared.
compared = ~w(app build_tools description elixir files licenses name version)

hex =
  if Code.ensure_loaded?(:mix_hex_tarball) do
    case :mix_hex_tarball.unpack(bytes, :memory) do
      {:ok, %{metadata: read, contents: unpacked}} ->
        if Map.take(read, compared) != Map.take(metadata, compared), do: fail.("Hex read other metadata: #{inspect(read)}")
        if Enum.map(unpacked, fn {name, _} -> List.to_string(name) end) != held, do: fail.("Hex unpacked other files")
        "yes"

      other ->
        fail.("Hex refused the tarball: #{inspect(other, limit: 5)}")
    end
  else
    "absent"
  end

for key <- ~w(name app version elixir), do: IO.puts("#{key} #{metadata[key]}")
IO.puts("requirements #{length(metadata["requirements"])}")
for file <- held, do: IO.puts("file #{file}")
IO.puts("hex #{hex}")
`

/** The proof's Mix project, which depends on the unpacked package at `path` alone. */
const project = path => `defmodule Proof.MixProject do
  use Mix.Project

  def project do
    [
      app: :proof,
      version: "0.1.0",
      elixir: "~> 1.16",
      elixirc_options: [warnings_as_errors: true],
      deps: [{:${packageName}, path: ${JSON.stringify(path)}}]
    ]
  end
end
`

/** The proof's extractor: an entity per file. */
const proof = `defmodule Proof do
  def main do
    Projections.Extractor.run(fn request ->
      entities =
        for path <- Projections.Request.files(request) do
          %{"id" => "file:" <> path, "kind" => "file", "label" => path}
        end

      %{entities: entities}
    end)
  end
end
`

/** A request for a materialized revision at `root`, whose extraction goes to the file `result`. */
const request = (root, result) =>
  JSON.stringify({
    protocolVersion: 0,
    projection: {id: 'proof', definition: {id: 'proof'}},
    repository: {
      mode: 'materialized',
      root,
      revision: {kind: 'commit', ref: 'HEAD', commit: '0123456789abcdef0123456789abcdef01234567', dirty: false},
    },
    capabilities: {trusted: false, network: false},
    result: {file: result, maxBytes: 1_000_000},
  })

/** `elixir` or `mix` with `args`: on Windows through cmd.exe, which alone runs their batch files. */
const beam = (command, ...args) => (process.platform === 'win32' ? ['cmd.exe', '/d', '/s', '/c', command, ...args] : [command, ...args])

/** Runs `argv` in `cwd`, its output inherited; returns nothing. */
function run([command, ...args], cwd, options = {}) {
  execFileSync(command, args, {cwd, stdio: ['pipe', 'inherit', 'inherit'], ...options})
}

/** What's wrong with what the unpacking said, at `version`: its metadata, and its files against mix.exs's. */
export function metadataProblems(said, version, files = packageFiles()) {
  const lines = said.trim().split(/\r?\n/u)
  const field = key => lines.find(line => line.startsWith(`${key} `))?.slice(key.length + 1)
  const problems = []
  for (const [key, wanted] of [
    ['name', packageName],
    ['app', packageName],
    ['version', version],
    ['requirements', '0'],
  ]) {
    if (field(key) !== wanted) problems.push(`The package's ${key} is ${field(key)}, not ${wanted}`)
  }
  const held = lines.filter(line => line.startsWith('file ')).map(line => line.slice('file '.length))
  if (JSON.stringify(held) !== JSON.stringify(files)) {
    problems.push(`The package holds ${JSON.stringify(held)}, not mix.exs's files ${JSON.stringify(files)}`)
  }
  if (process.env.CI && field('hex') !== 'yes') problems.push('Hex is not installed, so it never unpacked the package')
  return problems
}

/** Builds the proof's Mix project against the package at `unpacked` and runs it: what's wrong, if anything. */
function runProblems(unpacked, scratch) {
  const proofProject = join(scratch, 'proof')
  mkdirSync(join(proofProject, 'lib'), {recursive: true})
  writeFileSync(join(proofProject, 'mix.exs'), project(unpacked.replaceAll('\\', '/')))
  writeFileSync(join(proofProject, 'lib', 'proof.ex'), proof)
  const env = {...process.env, MIX_ENV: 'prod', MIX_BUILD_PATH: join(scratch, 'build')}
  run(beam('mix', 'compile'), proofProject, {env})
  const revision = join(scratch, 'revision')
  mkdirSync(revision, {recursive: true})
  writeFileSync(join(revision, 'README.md'), '# Proof\n')
  const result = join(scratch, 'extraction.json')
  run(beam('mix', 'run', '--no-compile', '-e', 'Proof.main()'), proofProject, {env, input: request(revision, result)})
  const written = existsSync(result) ? readFileSync(result, 'utf8') : ''
  const ids = written ? JSON.parse(written).entities?.map(entity => entity.id) : undefined
  return JSON.stringify(ids) === JSON.stringify(['file:README.md'])
    ? []
    : [`The proof extractor wrote ${written || 'nothing'}, not the README's entity`]
}

function main() {
  const {values} = parseArgs({options: {tar: {type: 'string'}}})
  const scratch = mkdtempSync(join(tmpdir(), 'projections-hex-check-'))
  try {
    const tarball = values.tar ? resolve(values.tar) : join(scratch, packHex(scratch))
    const version = sdkVersion()
    const unpacked = join(scratch, packageName)
    const script = join(scratch, 'unpack.exs')
    writeFileSync(script, unpack)
    const [elixir, ...args] = beam('elixir', script, tarball, unpacked)
    const said = execFileSync(elixir, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']})
    const problems = metadataProblems(said, version)
    if (!problems.length) problems.push(...runProblems(unpacked, scratch))
    for (const problem of problems) console.error(problem)
    if (problems.length) process.exitCode = 1
    else {
      const hex = said.includes('\nhex yes') ? 'Hex unpacks it' : 'Hex is not installed to unpack it'
      console.log(`${tarball}: ${packageName} ${version}; ${hex}, and an extractor built on it alone runs`)
    }
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
