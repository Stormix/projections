// Publishes the slim, prebuilt, framework-dependent .NET helper that ships with the CLI, and the .NET built-ins'
// programs (packages/extractors/sdk-dotnet/cmd), which compose their libraries' Defaults and run the helper.
// It contains only first-party code: Roslyn is referenced for compilation only and is
// loaded at extraction time from the SDK that built the examined project.
//
//   node packages/extractors/dotnet-support/scripts/publish.mjs
//
// Restoring and compiling happen here, at Projections build time, with the
// developer's .NET 8+ SDK and NuGet access. Extraction later runs the published
// `Projections.Dotnet.dll` with the inspected repository's own `dotnet` and never
// restores or builds the helper.
import {spawnSync} from 'node:child_process'
import {cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

export const helperDirectory = fileURLToPath(new URL('../helper/', import.meta.url))
/** The gitignored output that a source checkout's extractors resolve. */
export const publishDirectory = path.join(helperDirectory, 'publish')
const project = 'Projections.Dotnet.csproj'
/** The public API reader, the helper's only Roslyn code, which the helper loads for dotnet-public-api alone. */
const publicApiProject = path.join('PublicApi', 'Projections.Dotnet.PublicApi.csproj')
const publicApiAssembly = 'Projections.Dotnet.PublicApi.dll'
const minimumSdk = 8

class Unavailable extends Error {}

function sdkVersion(dotnet, env) {
  const probe = spawnSync(dotnet, ['--version'], {cwd: helperDirectory, env, encoding: 'utf8'})
  if (probe.error) throw new Unavailable(`\`${dotnet}\` could not be run (${probe.error.code ?? probe.error.message})`)
  const version = probe.stdout.trim()
  if (probe.status !== 0) throw new Unavailable(`\`${dotnet} --version\` failed: ${probe.stderr.trim() || version}`)
  if (!(Number.parseInt(version, 10) >= minimumSdk)) {
    throw new Unavailable(`\`${dotnet}\` selects SDK ${version}; ${minimumSdk}.0 or newer is required`)
  }
  return version
}

/**
 * Publishes the helper into `publishDirectory` and returns that directory.
 *
 * Returns `null` when no usable .NET SDK is available and `strict` is false, so a
 * build can omit the helper; the CLI then reports that the distribution lacks it.
 * A failure of an available SDK (restore, compile) always throws.
 */
export function publishHelper({
  dotnet = process.env.PROJECTIONS_DOTNET_EXECUTABLE || 'dotnet',
  strict = process.env.PROJECTIONS_REQUIRE_HELPERS === '1',
  log = message => console.error(message),
} = {}) {
  const env = {...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1'}
  let version
  try {
    version = sdkVersion(dotnet, env)
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error
    const message = `The prebuilt .NET helper requires the .NET ${minimumSdk} SDK or newer at build time: ${error.message}.`
    if (strict) {
      throw new Error(`${message} Every extractor helper is required (PROJECTIONS_REQUIRE_HELPERS=1 or an explicit publish).`, {
        cause: error,
      })
    }
    log(
      `\n${'*'.repeat(78)}\nWARNING: ${message}\nOmitting the .NET helper: dotnet-public-api, dotnet-di and efcore-schema will report\nthat this distribution was built without it. Set PROJECTIONS_REQUIRE_HELPERS=1 to fail instead.\n${'*'.repeat(78)}\n`,
    )
    return null
  }
  // Published beside, then moved in only when it changed: the CLI's build embeds the helper and rebuilds (with
  // whole-program optimization, for minutes) whenever its files are rewritten, even with the same bytes.
  const staging = mkdtempSync(path.join(tmpdir(), 'projections-dotnet-helper-'))
  try {
    publishInto(dotnet, env, version, staging)
    if (!sameFiles(staging, publishDirectory)) {
      rmSync(publishDirectory, {recursive: true, force: true})
      cpSync(staging, publishDirectory, {recursive: true})
    }
  } finally {
    rmSync(staging, {recursive: true, force: true})
  }
  log(`Published the prebuilt .NET helper with SDK ${version} to ${publishDirectory}`)
  return publishDirectory
}

/** Whether two directories hold the same files with the same bytes (the helper's are flat). */
function sameFiles(left, right) {
  if (!existsSync(right)) return false
  const names = readdirSync(left).toSorted()
  if (JSON.stringify(names) !== JSON.stringify(readdirSync(right).toSorted())) return false
  return names.every(name => readFileSync(path.join(left, name)).equals(readFileSync(path.join(right, name))))
}

function publishInto(dotnet, env, version, output) {
  const settings = [
    '--configuration',
    'Release',
    '--nologo',
    '--disable-build-servers',
    '--verbosity',
    'quiet',
    // The committed packages.lock.json pins every (transitive) package and its content hash.
    '-p:RestoreLockedMode=true',
    '-p:ContinuousIntegrationBuild=true',
    '-p:UseSharedCompilation=false',
  ]
  const run = (args, what) => {
    const result = spawnSync(dotnet, [...args, ...settings], {cwd: helperDirectory, env, stdio: 'inherit'})
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`${what} failed with ${result.status} (SDK ${version})`)
  }
  run(['publish', project, '--output', output], 'dotnet publish of the .NET helper')
  if (!existsSync(path.join(output, 'Projections.Dotnet.dll'))) {
    throw new Error('dotnet publish did not produce Projections.Dotnet.dll')
  }
  // The public API reader ships as its one assembly beside the helper's: the helper and Roslyn, which it references,
  // are already there or come from the SDK.
  const reader = mkdtempSync(path.join(tmpdir(), 'projections-dotnet-public-api-'))
  try {
    run(['build', publicApiProject, '--output', reader], 'dotnet build of the .NET public API reader')
    cpSync(path.join(reader, publicApiAssembly), path.join(output, publicApiAssembly))
  } finally {
    rmSync(reader, {recursive: true, force: true})
  }
  verifyHelper(output)
}

/** The only files the published helper may contain: first-party code and host metadata. */
export const helperFiles = [
  'Projections.Dotnet.PublicApi.dll',
  'Projections.Dotnet.deps.json',
  'Projections.Dotnet.dll',
  'Projections.Dotnet.runtimeconfig.json',
]

/**
 * Verifies that the published helper ships no third-party code, so it needs no
 * third-party notices: Roslyn comes from the SDK that builds the examined project,
 * and dependency injection and EF Core from the examined application.
 */
export function verifyHelper(directory = publishDirectory) {
  const files = readdirSync(directory).toSorted()
  if (JSON.stringify(files) !== JSON.stringify(helperFiles)) {
    throw new Error(`The .NET helper must ship only ${helperFiles.join(', ')}; found ${files.join(', ')}`)
  }
  const deps = JSON.parse(readFileSync(path.join(directory, 'Projections.Dotnet.deps.json'), 'utf8'))
  for (const target of Object.values(deps.targets)) {
    for (const [id, entry] of Object.entries(target)) {
      if (deps.libraries[id]?.type === 'package' && (entry.runtime || entry.runtimeTargets || entry.native || entry.resources)) {
        throw new Error(`The .NET helper must not redistribute NuGet package ${id}; reference it with ExcludeAssets="runtime"`)
      }
    }
  }
  return directory
}

/** The .NET SDK directory whose global.json pins the SDK the built-ins' programs build with. */
export const sdkDirectory = fileURLToPath(new URL('../../sdk-dotnet/', import.meta.url))

/** The gitignored output that a source checkout's .NET built-ins run their programs from. */
export const programsDirectory = path.join(sdkDirectory, 'cmd', 'publish')

/**
 * Each .NET built-in's program, `cmd/<built-in>/<project>`, published into `programsDirectory` together. Interim: the CLI
 * embeds them until the .NET extractors publish to NuGet (.decisions/0102-built-ins-bundled-until-their-package-publishes.md).
 */
export const programs = [
  {builtIn: 'aspire-app-model', project: 'cmd/aspire-app-model/Projections.AspireAppModel.csproj'},
  {builtIn: 'dotnet-di', project: 'cmd/dotnet-di/Projections.DotnetDi.csproj'},
  {builtIn: 'dotnet-public-api', project: 'cmd/dotnet-public-api/Projections.DotnetPublicApi.csproj'},
  {builtIn: 'efcore-schema', project: 'cmd/efcore-schema/Projections.EfCoreSchema.csproj'},
]

/** The .NET major version the programs target, which their SDK must be and their runtime at least. */
const programsMajor = 10

/**
 * The only files the published programs may contain: each program's assembly and host metadata, and the SDK's and the
 * libraries' assemblies, all first-party.
 */
export const programFiles = [
  'GitHubNext.Projections.Extractor.dll',
  'GitHubNext.Projections.Extractors.Aspire.dll',
  'GitHubNext.Projections.Extractors.DotnetServices.dll',
  'GitHubNext.Projections.Extractors.EfCore.dll',
  'GitHubNext.Projections.Extractors.PublicApi.dll',
  ...programs.flatMap(program => {
    const name = path.basename(program.project, '.csproj')
    return [`${name}.deps.json`, `${name}.dll`, `${name}.runtimeconfig.json`]
  }),
].toSorted()

/**
 * Publishes the .NET built-ins' programs into `programsDirectory` with the SDK `sdk-dotnet/global.json` pins, and
 * returns that directory; `null` without a .NET 10 SDK unless `strict`, as for the helper.
 */
export function publishPrograms({
  dotnet = process.env.PROJECTIONS_DOTNET_EXECUTABLE || 'dotnet',
  strict = process.env.PROJECTIONS_REQUIRE_HELPERS === '1',
  log = message => console.error(message),
} = {}) {
  const env = {...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1'}
  const probe = spawnSync(dotnet, ['--version'], {cwd: sdkDirectory, env, encoding: 'utf8'})
  const version = probe.status === 0 ? probe.stdout.trim() : undefined
  if (!(Number.parseInt(version ?? '', 10) >= programsMajor)) {
    const said = probe.error ? `\`${dotnet}\` could not be run` : (probe.stderr || probe.stdout).trim().split('\n')[0]
    const message = `The .NET built-ins' programs require the SDK packages/extractors/sdk-dotnet/global.json pins at build time: ${said}.`
    if (strict) throw new Error(`${message} Every extractor helper is required (PROJECTIONS_REQUIRE_HELPERS=1 or an explicit publish).`)
    log(
      `\n${'*'.repeat(78)}\nWARNING: ${message}\nOmitting them: ${programs.map(program => program.builtIn).join(' and ')} will report that this distribution was built without them.\n${'*'.repeat(78)}\n`,
    )
    // An earlier publish's programs would otherwise be embedded as if they were this checkout's.
    rmSync(programsDirectory, {recursive: true, force: true})
    return null
  }
  const staging = mkdtempSync(path.join(tmpdir(), 'projections-dotnet-programs-'))
  try {
    for (const program of programs) {
      const result = spawnSync(
        dotnet,
        [
          'publish',
          program.project,
          '--configuration',
          'Release',
          '--output',
          staging,
          '--nologo',
          '--disable-build-servers',
          '--verbosity',
          'quiet',
          '-p:RestoreLockedMode=true',
          '-p:ContinuousIntegrationBuild=true',
          '-p:UseSharedCompilation=false',
          '-p:DebugType=embedded',
          '-p:PublishDocumentationFiles=false',
          // The CLI runs its programs with the helper it ships beside them, not a copy of their own.
          '-p:ProjectionsHelperBeside=false',
        ],
        {cwd: sdkDirectory, env, stdio: 'inherit'},
      )
      if (result.error) throw result.error
      if (result.status !== 0) throw new Error(`dotnet publish of ${program.project} failed with ${result.status} (SDK ${version})`)
    }
    verifyPrograms(staging)
    if (!sameFiles(staging, programsDirectory)) {
      rmSync(programsDirectory, {recursive: true, force: true})
      cpSync(staging, programsDirectory, {recursive: true})
    }
  } finally {
    rmSync(staging, {recursive: true, force: true})
  }
  log(`Published the .NET built-ins' programs with SDK ${version} to ${programsDirectory}`)
  return programsDirectory
}

/** Verifies that the published programs hold only `programFiles`: first-party code, no NuGet package. */
export function verifyPrograms(directory = programsDirectory) {
  const files = readdirSync(directory).toSorted()
  if (JSON.stringify(files) !== JSON.stringify(programFiles)) {
    throw new Error(`The .NET built-ins' programs must ship only ${programFiles.join(', ')}; found ${files.join(', ')}`)
  }
  return directory
}

if (import.meta.main) {
  try {
    publishHelper({strict: true})
    publishPrograms({strict: true})
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
