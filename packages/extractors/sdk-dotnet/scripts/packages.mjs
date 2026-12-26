// The .NET extractor SDK's NuGet packages (docs/maintainers/nuget-publishing.md): packed deterministically from this
// directory's solution, read back, held to packages.json, and installed from a local folder feed. check-pack.mjs and
// release-asset.mjs run them; nothing here publishes.
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {unzip} from '../../../integrations/github-action/src/zip.mjs'
import {helperFiles, publishDirectory} from '../../dotnet-support/scripts/publish.mjs'

export const sdkDirectory = fileURLToPath(new URL('../', import.meta.url))
const root = path.resolve(sdkDirectory, '../../..')
const solution = 'GitHubNext.Projections.slnx'
/** What every package holds and its metadata, with the release version and commit left out (check-pack.mjs --update). */
export const expectedFile = path.join(sdkDirectory, 'packages.json')
/** Where a package that carries the prebuilt .NET helper puts it, which a consumer's build copies beside its program. */
const helperPath = 'buildTransitive/projections-dotnet-helper/'
/** The most a package may unpack to: the helper's four files and an SDK assembly are a few hundred kilobytes. */
const maxUnpackedBytes = 64 * 1024 * 1024
const env = {...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1'}

function run(argv, options) {
  const result = spawnSync(argv[0], argv.slice(1), {stdio: 'inherit', ...options, env: {...env, ...options.env}})
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${argv.join(' ')} failed with exit code ${result.status}`)
  return result
}

/** The release version every package carries: `<Version>` in Directory.Build.props, which `tools version` writes. */
export function releaseVersion() {
  const text = readFileSync(path.join(sdkDirectory, 'Directory.Build.props'), 'utf8')
  const version = /<Version>([^<]+)<\/Version>/u.exec(text)?.[1]
  if (!version) throw new Error('packages/extractors/sdk-dotnet/Directory.Build.props has no <Version>')
  return version
}

/** The commit packed, which each package's repository metadata names: HEAD, or undefined outside a Git checkout. */
function headCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'})
  return result.status === 0 ? result.stdout.trim() : undefined
}

/**
 * The time every entry in a package is stamped with, so packing one commit twice gives the same bytes: the commit's
 * time, or SOURCE_DATE_EPOCH's outside a Git checkout.
 */
function packTimestamp() {
  const result = spawnSync('git', ['log', '-1', '--format=%ct'], {cwd: root, encoding: 'utf8'})
  const seconds = Number(result.status === 0 ? result.stdout.trim() : process.env.SOURCE_DATE_EPOCH)
  if (!Number.isSafeInteger(seconds)) throw new TypeError('Pack in a Git checkout, or set SOURCE_DATE_EPOCH, for a deterministic timestamp')
  return new Date(seconds * 1000).toISOString().replace(/\.\d+Z$/u, 'Z')
}

/** The `.nupkg` files in `directory`, sorted. */
export const packagesIn = directory =>
  readdirSync(directory)
    .filter(name => name.endsWith('.nupkg'))
    .toSorted()
    .map(name => path.join(directory, name))

/**
 * The solution's libraries that don't pack: every project in the slnx that builds a library (no `<OutputType>Exe`)
 * and isn't a test project must set `<IsPackable>true</IsPackable>`, since Directory.Build.props turns packing off and
 * `dotnet pack` silently skips a project that leaves it off. Returns one problem each.
 */
export function unpackedLibraries() {
  const projects = [...readFileSync(path.join(sdkDirectory, solution), 'utf8').matchAll(/<Project Path="([^"]+\.csproj)"/gu)]
  return projects.flatMap(([, project = '']) => {
    const text = readFileSync(path.join(sdkDirectory, project), 'utf8')
    const executable = /<OutputType>\s*Exe\s*<\/OutputType>/u.test(text)
    const test = /<IsTestProject>\s*true\s*<\/IsTestProject>/u.test(text)
    if (executable || test || /<IsPackable>\s*true\s*<\/IsPackable>/u.test(text)) return []
    return [`${project} is a library in ${solution} that doesn't pack: set IsPackable, its Description and README as the others do`]
  })
}

/** Packs every packable project of the solution into `output`, and returns the packages' paths, sorted. */
export function pack(output) {
  if (!existsSync(path.join(publishDirectory, 'Projections.Dotnet.dll'))) {
    throw new Error(
      'Publish the .NET helper first, which three packages carry: node packages/extractors/dotnet-support/scripts/publish.mjs',
    )
  }
  rmSync(output, {recursive: true, force: true})
  mkdirSync(output, {recursive: true})
  run(
    [
      'dotnet',
      'pack',
      solution,
      '--configuration',
      'Release',
      '--output',
      output,
      '--nologo',
      '--disable-build-servers',
      '-p:RestoreLockedMode=true',
      // Paths in the assemblies are the repository's, not the machine's, and every entry has the commit's time.
      '-p:ContinuousIntegrationBuild=true',
      `-p:DeterministicTimestamp=${packTimestamp()}`,
      '-p:UseSharedCompilation=false',
    ],
    {cwd: sdkDirectory},
  )
  return packagesIn(output)
}

/** A package read back: its ID and version from its nuspec, the nuspec's text and every file, by path. */
export function readPackage(file) {
  const files = new Map(unzip(readFileSync(file), maxUnpackedBytes))
  const nuspecs = [...files.keys()].filter(name => !name.includes('/') && name.endsWith('.nuspec'))
  const [nuspecName] = nuspecs
  if (nuspecs.length !== 1 || nuspecName === undefined) throw new Error(`${path.basename(file)} has ${nuspecs.length} nuspecs, not one`)
  const nuspec = (files.get(nuspecName) ?? Buffer.alloc(0)).toString('utf8').replace(/^\uFEFF/u, '')
  const id = /<id>([^<]+)<\/id>/u.exec(nuspec)?.[1]
  const version = /<version>([^<]+)<\/version>/u.exec(nuspec)?.[1]
  if (!id || !version) throw new Error(`${path.basename(file)}'s nuspec has no id or version`)
  return {file, id, version, nuspec, files}
}

/**
 * What packages.json records of a package: its files and its nuspec's lines, with the release version and the commit
 * as placeholders, so a release's bump changes neither.
 */
export function describe(found, version) {
  const nuspec = found.nuspec
    .replace(/ commit="[0-9a-f]{40}"/u, ' commit="{commit}"')
    .replaceAll(`>${version}<`, '>{version}<')
    .replaceAll(`version="${version}"`, 'version="{version}"')
  return {files: [...found.files.keys()].toSorted(), nuspec: nuspec.trimEnd().split(/\r?\n/u)}
}

/** The first line where two nuspecs differ, as a problem, or none. */
function nuspecProblems(id, actual, wanted) {
  const lines = Math.max(actual.length, wanted.length)
  for (let line = 0; line < lines; line++) {
    if (actual[line] !== wanted[line]) {
      return [`${id}'s nuspec line ${line + 1} is ${JSON.stringify(actual[line] ?? '')}, not ${JSON.stringify(wanted[line] ?? '')}`]
    }
  }
  return []
}

/**
 * Everything about `packages` that differs from packages.json, the release version, the commit packed (HEAD by default)
 * and the published helper (`helper`, the helper's publish directory by default).
 */
export function contentProblems(packages, expected, version, {commit = headCommit(), helper = publishDirectory} = {}) {
  const problems = []
  const ids = new Set(packages.map(found => found.id))
  for (const id of Object.keys(expected)) if (!ids.has(id)) problems.push(`${id} wasn't packed`)
  for (const found of packages) {
    const name = path.basename(found.file)
    if (name !== `${found.id}.${found.version}.nupkg`) problems.push(`${name} isn't named ${found.id}.${found.version}.nupkg`)
    if (found.version !== version) problems.push(`${found.id} is ${found.version}, not the release version ${version}`)
    const recorded = / commit="([0-9a-f]{40})"/u.exec(found.nuspec)?.[1]
    if (!recorded) problems.push(`${found.id}'s repository metadata names no commit`)
    else if (commit && recorded !== commit) problems.push(`${found.id} was packed from ${recorded}, not HEAD (${commit})`)
    const wanted = expected[found.id]
    if (!wanted) {
      problems.push(`${found.id} is a package packages.json doesn't list: check what it holds, then run check-pack.mjs --update`)
      continue
    }
    const actual = describe(found, version)
    for (const file of actual.files) {
      if (!wanted.files.includes(file)) problems.push(`${found.id} holds ${file}, which packages.json doesn't list`)
    }
    for (const file of wanted.files) if (!actual.files.includes(file)) problems.push(`${found.id} lacks ${file}, which packages.json lists`)
    problems.push(...nuspecProblems(found.id, actual.nuspec, wanted.nuspec), ...helperProblems(found, helper))
  }
  return problems
}

/** A package that carries the helper carries exactly the published helper's files (in `helper`), byte for byte. */
function helperProblems(found, helper) {
  const carried = [...found.files.keys()].filter(file => file.startsWith(helperPath))
  if (!carried.length) return []
  const names = carried.map(file => file.slice(helperPath.length)).toSorted()
  if (JSON.stringify(names) !== JSON.stringify(helperFiles)) {
    return [`${found.id} carries ${names.join(', ')} as the helper, not ${helperFiles.join(', ')}`]
  }
  return carried.flatMap(file => {
    const published = path.join(helper, file.slice(helperPath.length))
    const bytes = found.files.get(file)
    return existsSync(published) && bytes?.equals(readFileSync(published)) ? [] : [`${found.id}'s ${file} isn't the published helper's`]
  })
}

/** The package source a consumer restores everything else from: the repository's nuget.config's (the package proxy). */
function proxySource() {
  const source = /<add key="[^"]+" value="(https:[^"]+)"/u.exec(readFileSync(path.join(root, 'nuget.config'), 'utf8'))?.[1]
  if (!source) throw new Error('nuget.config names no package source')
  return source
}

const escapeXml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** A consumer's nuget.config: the local folder `directory` serves `GitHubNext.Projections.*`, the proxy everything else. */
const consumerConfig = directory => `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="packagefeedproxy" value="${escapeXml(proxySource())}" />
    <add key="projections" value="${escapeXml(path.resolve(directory))}" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="projections">
      <package pattern="GitHubNext.Projections.*" />
    </packageSource>
    <packageSource key="packagefeedproxy">
      <package pattern="*" />
    </packageSource>
  </packageSourceMapping>
</configuration>
`

const consumerProject = (packages, version, library) => `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
  </PropertyGroup>
  <ItemGroup>
${packages.map(found => `    <PackageReference Include="${found.id}" Version="${version}" />`).join('\n')}
${library ? '    <ProjectReference Include="../Library/Library.csproj" />' : ''}
  </ItemGroup>
</Project>
`

/**
 * A library that takes a package carrying the helper privately, so the reference doesn't flow to a project that
 * references the library: that project gets the library's copy of the helper, from that package's folder, beside its
 * own copy from another package's.
 */
const consumerLibrary = (found, version) => `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="${found.id}" Version="${version}" PrivateAssets="all" />
  </ItemGroup>
</Project>
`

/** An extractor that loads each package's library and says whether the helper is beside it. */
const consumerProgram = packages => `using System.Reflection;
using GitHubNext.Projections.Extractor;

string[] packages = [${packages.map(found => JSON.stringify(found.id)).join(', ')}];
return Extractor.Run(request =>
{
    var helper = Path.Combine(AppContext.BaseDirectory, "projections-dotnet-helper", "Projections.Dotnet.dll");
    var entities = packages
        .Select(id => Assembly.Load(new AssemblyName(id)))
        .Select(assembly => new Entity
        {
            Id = $"package:{assembly.GetName().Name}",
            Kind = "package",
            Label = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "",
        })
        .Append(new Entity { Id = "helper", Kind = "helper", Label = File.Exists(helper) ? "beside" : "missing" })
        .ToList();
    return new Extraction { ProtocolVersion = 0, Schema = "graph/v0", Entities = entities, Relationships = [] };
});
`

/**
 * Publishes a program that references the first package carrying the helper and a library that takes the last one
 * privately (consumerLibrary): the program gets the helper from two packages' folders, which publish must take once.
 * Returns the problems found; none to prove with fewer than two packages that carry the helper.
 */
function proveAcrossProjects(scratch, carriers, version, installEnv) {
  const [first] = carriers
  const last = carriers.at(-1)
  if (!first || !last || first === last) return []
  mkdirSync(path.join(scratch, 'Library'))
  writeFileSync(path.join(scratch, 'Library', 'Library.csproj'), consumerLibrary(last, version))
  writeFileSync(path.join(scratch, 'Library', 'Library.cs'), 'namespace Library;\n\npublic static class Marker;\n')
  mkdirSync(path.join(scratch, 'Program'))
  writeFileSync(path.join(scratch, 'Program', 'Program.csproj'), consumerProject([first], version, 'Library'))
  writeFileSync(path.join(scratch, 'Program', 'Program.cs'), 'return 0;\n')
  const output = path.join(scratch, 'program-out')
  run(
    [
      'dotnet',
      'publish',
      'Program/Program.csproj',
      '--configuration',
      'Release',
      '--output',
      output,
      '--nologo',
      '--disable-build-servers',
    ],
    {
      cwd: scratch,
      env: installEnv,
    },
  )
  const helper = path.join(output, 'projections-dotnet-helper')
  const published = existsSync(helper) ? readdirSync(helper).toSorted() : []
  if (JSON.stringify(published) === JSON.stringify(helperFiles)) return []
  return [
    `A program referencing ${first.id}, and a library taking ${last.id} privately, published the helper files ${published.join(', ') || 'none'}, not ${helperFiles.join(', ')}`,
  ]
}

/**
 * Installs `packages` (in `directory`) as a team would before they publish: a project outside this repository adds
 * the directory as a local folder source for `GitHubNext.Projections.*`, references every package at `version`,
 * publishes (which dotnet publish refuses when two packages put a file at one path, NETSDK1152, though a build only
 * overwrites), and runs the published extractor, which loads each library and finds the helper beside it; then
 * publishes a program that gets the helper from two packages across a project reference (proveAcrossProjects).
 * Returns the problems found.
 */
export function proveInstall(directory, packages, version, {keep = false} = {}) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'projections-nuget-'))
  try {
    writeFileSync(path.join(scratch, 'global.json'), readFileSync(path.join(sdkDirectory, 'global.json')))
    writeFileSync(path.join(scratch, 'nuget.config'), consumerConfig(directory))
    mkdirSync(path.join(scratch, 'Proof'))
    writeFileSync(path.join(scratch, 'Proof', 'Proof.csproj'), consumerProject(packages, version))
    writeFileSync(path.join(scratch, 'Proof', 'Program.cs'), consumerProgram(packages))
    // Its own packages folder: one this machine already holds at the same version would hide what was just packed.
    const installEnv = {NUGET_PACKAGES: path.join(scratch, 'packages')}
    const output = path.join(scratch, 'out')
    run(
      ['dotnet', 'publish', 'Proof/Proof.csproj', '--configuration', 'Release', '--output', output, '--nologo', '--disable-build-servers'],
      {
        cwd: scratch,
        env: installEnv,
      },
    )
    const request = {
      protocolVersion: 0,
      projection: {id: 'proof', definition: {id: 'proof'}},
      repository: {
        mode: 'in-place',
        root: scratch,
        project: '',
        revision: {kind: 'commit', ref: 'HEAD', commit: '0'.repeat(40), dirty: false},
        checkout: scratch,
      },
      capabilities: {trusted: true, network: false},
      cache: {directory: path.join(scratch, 'cache')},
    }
    const result = spawnSync('dotnet', [path.join(output, 'Proof.dll')], {
      cwd: scratch,
      env: {...env, ...installEnv},
      input: JSON.stringify(request),
      encoding: 'utf8',
    })
    if (result.status !== 0) return [`The installed packages' extractor exited with ${result.status}: ${result.stderr.trim()}`]
    const labels = new Map(JSON.parse(result.stdout).entities.map(entity => [entity.id, entity.label]))
    const problems = packages.flatMap(found => {
      const installed = labels.get(`package:${found.id}`)
      return installed === version ? [] : [`The installed ${found.id} is ${installed}, not ${version}`]
    })
    const carriers = packages.filter(found => [...found.files.keys()].some(file => file.startsWith(helperPath)))
    if (carriers.length && labels.get('helper') !== 'beside') {
      problems.push("The installed packages' build didn't copy the .NET helper beside the program")
    }
    return [...problems, ...proveAcrossProjects(scratch, carriers, version, installEnv)]
  } finally {
    if (keep) console.log(`Kept ${scratch}`)
    else rmSync(scratch, {recursive: true, force: true})
  }
}

/** Writes `<package>.sha256` beside each package, in sha256sum's format, and returns the digests by file name. */
export function writeChecksums(files) {
  return files.map(file => {
    const name = path.basename(file)
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
    writeFileSync(`${file}.sha256`, `${digest}  ${name}\n`)
    return {name, digest}
  })
}
