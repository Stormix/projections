import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {finishedJob, pullRequestTools, startBackend} from './process.mjs'
import {helperFiles, programFiles} from '../../extractors/dotnet-support/scripts/publish.mjs'
import {programs as javaBuiltIns, sdkJar as javaSdkJar} from '../../extractors/sdk-java/scripts/publish.mjs'

/** The files of the Java built-ins' programs the executable embeds. */
const javaProgramFiles = javaBuiltIns.map(program => program.jar).toSorted()

const source = fileURLToPath(new URL('../../../', import.meta.url))
const windows = process.platform === 'win32'
const exe = windows ? '.exe' : ''
/** How many times, and how many milliseconds apart (growing linearly), fs.rm retries a file Windows still holds. */
const removeRetries = 10
const removeRetryMs = 200
const ghExtension = process.argv[2] === '--gh-extension'
if (process.argv.length > 3 || (process.argv[2] && !ghExtension)) throw new Error('Supported installed-proof option: --gh-extension')
const license = await readFile(path.join(source, 'LICENSE'), 'utf8')
const root = await mkdtemp(path.join(tmpdir(), 'projections-installed-proof-'))
// The CLI unpacks its embedded extractor helpers into this isolated per-user cache: under HOME, or LOCALAPPDATA on
// Windows, which also needs SystemRoot to start any process.
const home = path.join(root, 'home')
const localAppData = path.join(home, 'AppData', 'Local')
// Windows' machine-wide locations and settings, which the runner passes on to every extractor (WINDOWS_MACHINE in
// packages/cli/src/runtime/mod.rs): a machine's, never the user's, so the proof keeps them as they are.
const windowsMachine = [
  'SystemDrive',
  'windir',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'CommonProgramW6432',
  'ProgramData',
  'ALLUSERSPROFILE',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_ARCHITEW6432',
  'PATHEXT',
  'ComSpec',
  'NUMBER_OF_PROCESSORS',
  'OS',
]
const machine = windows ? Object.fromEntries(windowsMachine.flatMap(name => (process.env[name] ? [[name, process.env[name]]] : []))) : {}
const isolated = {
  HOME: home,
  XDG_CACHE_HOME: path.join(home, '.cache'),
  ...(windows ? {USERPROFILE: home, LOCALAPPDATA: localAppData, APPDATA: path.join(home, 'AppData', 'Roaming')} : {}),
  ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {}),
  ...machine,
}
// npm is a .cmd shim on Windows, which can't run without a shell: run the npm running this proof, as node and its script.
const npm = (args, options) =>
  process.env.npm_execpath
    ? execFileSync(process.execPath, [process.env.npm_execpath, ...args], options)
    : execFileSync('npm', args, {...options, shell: windows})
// Installs outside the workspace use its registry (the committed .npmrc, or CI's npm_config_registry), not npm's default.
const registry = npm(['config', 'get', 'registry'], {cwd: source, encoding: 'utf8'}).trim()
const environment = {
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
  GIT_CONFIG_GLOBAL: '/dev/null',
  npm_config_registry: registry,
  ...(windows ? {TEMP: process.env.TEMP, TMP: process.env.TMP} : {}),
  ...isolated,
}
const invoke = (command, args, cwd) => {
  const options = {cwd, encoding: 'utf8', env: environment, maxBuffer: 8 * 1024 * 1024}
  return command === 'npm' ? npm(args, options) : execFileSync(command, args, options)
}
/** The first executable named `name` on PATH. */
function find(name) {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const suffix of windows ? ['.exe', '.cmd', ''] : ['']) {
      if (existsSync(path.join(directory, name + suffix))) return path.join(directory, name + suffix)
    }
  }
  throw new Error(`${name} is not on PATH`)
}
try {
  const packs = path.join(root, 'packs')
  const install = path.join(root, ghExtension ? 'gh-projections' : 'install')
  await mkdir(packs)
  await mkdir(install)
  await mkdir(home)
  // The CLI is one self-contained executable, never an npm package: copy it alone.
  const bin = path.join(root, 'bin')
  await mkdir(bin)
  const binary = path.join(bin, `projections${exe}`)
  await cp(path.join(source, 'packages/cli/dist', `projections${exe}`), binary)
  const names = ['schemas', 'machine', 'engine', 'comparator-runtime', 'renderer-sdk', 'renderer-testing', 'host', 'inspector']
  const packed = JSON.parse(
    invoke(
      'npm',
      [
        'pack',
        '--ignore-scripts',
        '--json',
        '--silent',
        '--pack-destination',
        packs,
        ...names.flatMap(name => ['--workspace', `@githubnext/projections-${name}`]),
      ],
      source,
    ),
  )
  const dependencies = Object.fromEntries(packed.map(pkg => [pkg.name, `file:${path.join(packs, pkg.filename)}`]))
  for (const name of ['react', 'react-dom']) {
    dependencies[name] = JSON.parse(await readFile(path.join(source, 'node_modules', name, 'package.json'), 'utf8')).version
  }
  await writeFile(
    path.join(install, 'package.json'),
    JSON.stringify({name: 'installed-cli-proof', private: true, type: 'module', dependencies}),
  )
  invoke(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--cache',
      path.join(root, 'npm-cache'),
      '--package-lock=false',
      '--no-audit',
      '--no-fund',
      '--omit=dev',
    ],
    install,
  )
  for (const name of names) {
    const location = path.join(install, 'node_modules/@githubnext', `projections-${name}`)
    assert.equal((await lstat(location)).isSymbolicLink(), false)
    assert.ok((await realpath(location)).startsWith(await realpath(install)))
    assert.equal(await readFile(path.join(location, 'LICENSE'), 'utf8'), license, `${name} must retain the first-party MIT license`)
  }
  const repo = path.join(root, 'repo')
  await cp(path.join(source, 'examples/polyglot'), repo, {recursive: true})
  const git = (...args) => invoke('git', ['-c', 'core.hooksPath=/dev/null', ...args], repo).trim()
  git('init', '--template=', '-q')
  git('config', 'user.name', 'Installed CLI proof')
  git('config', 'user.email', 'installed@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  const commit = () => {
    git('add', '--all')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  const before = commit()
  const cli = (...args) => invoke(binary, args, repo).trim()
  const first = JSON.parse(cli('show', before, '-p', 'services-node', '--trust', '--json'))
  const python = JSON.parse(cli('show', before, '-p', 'services-python', '--trust', '--json'))
  assert.equal(first.digest, python.digest)
  const services = JSON.parse(await readFile(path.join(repo, 'services.json'), 'utf8'))
  services.services.push({name: 'queue', language: 'Go', dependencies: []})
  await writeFile(path.join(repo, 'services.json'), JSON.stringify(services))
  const after = commit()
  const comparison = JSON.parse(cli('compare', `${before}..${after}`, '-p', 'services-node', '--trust', '--json'))
  assert.match(cli('compare', `${before}..${after}`, '-p', 'services-node', '--trust'), /Added entity/u)
  assert.ok(comparison.comparison.changes.length > 0)
  const collected = JSON.parse(cli('show', '--all', before, '--trust', '--json'))
  assert.equal(collected.results.length, 2)
  assert.equal(collected.failed, 0)
  assert.equal(JSON.parse(cli('compare', `${before}..${after}`, '--all', '--trust', '--json')).results[0].status, 'changed')
  await writeFile(
    path.join(repo, '.projections-bookmarks.json'),
    JSON.stringify({
      format: 'projections.bookmarks',
      version: 0,
      bookmarks: [{id: 'working', title: 'Installed working scenario', projectionId: 'services-node', before}],
    }),
  )
  assert.equal(JSON.parse(cli('bookmark', 'list', '--json')).bookmarks[0].after, 'working-tree')
  assert.equal(JSON.parse(cli('bookmark', 'run', '--trust', '--json')).results[0].status, 'changed')
  const snapshot = path.join(root, 'after.json')
  await writeFile(snapshot, JSON.stringify(comparison.after))
  assert.deepEqual(JSON.parse(cli('validate', snapshot, '--json')), {valid: true, format: 'projections.extraction'})
  assert.equal(
    JSON.parse(cli('compare', '--before-extraction', snapshot, '--after-extraction', snapshot, '--json')).comparison.changes.length,
    0,
  )
  cli('init', 'files', '--extractor', 'repository-map')
  const prBase = commit()
  // Git alone on PATH. Git for Windows finds its installation from its own path, so there PATH is the directory of its
  // git.exe launcher (cmd), which has no Node, rather than a link to it.
  const gitPath = await realpath(find('git'))
  let noNode = path.dirname(gitPath)
  if (!windows) {
    noNode = path.join(root, 'no-node-tools')
    await mkdir(noNode)
    await symlink(gitPath, path.join(noNode, 'git'))
  }
  for (const name of ['node', 'node.exe']) assert.ok(!existsSync(path.join(noNode, name)), `${noNode} must not contain Node`)
  const noNodeCli = (...args) =>
    execFileSync(binary, args, {cwd: repo, encoding: 'utf8', env: {PATH: noNode, ...isolated}, maxBuffer: 8 * 1024 * 1024})
  assert.match(noNodeCli('--help'), /how a change reshapes them/u)
  assert.equal(
    JSON.parse(noNodeCli('show', prBase, '-p', 'files', '--json')).digest,
    JSON.parse(cli('show', prBase, '-p', 'files', '--json')).digest,
  )
  await writeFile(path.join(repo, 'pr-change.txt'), 'actual exact PR object')
  const prHead = commit()
  // A pull request from a fork, with stand-ins for gh and git, which are /bin/sh scripts: the CLI runs gh.exe and git.exe
  // on Windows, which a script can't stand in for. The Rust suites' pull request tests have the same limit.
  const controlledPr = !windows
  if (controlledPr) {
    const prTools = path.join(root, 'pr-tools')
    await mkdir(prTools)
    await pullRequestTools(prTools, {
      gitPath,
      repository: repo,
      base: prBase,
      head: prHead,
      metadata: {
        html_url: 'https://github.com/example/tiny/pull/11',
        base: {sha: prBase, repo: {id: 1, full_name: 'example/tiny'}},
        head: {sha: prHead, repo: {id: 2, full_name: 'example/fork'}},
      },
    })
    const prCache = path.join(root, 'pr-cache')
    await mkdir(prCache)
    const pr = spawnSync(
      binary,
      ['pr', '11', '-R', 'example/tiny', '--cache', prCache, '--id', 'files', '--id', 'services-node', '--json'],
      {
        cwd: repo,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        env: {
          PATH: `${prTools}${path.delimiter}${process.env.PATH}`,
          LANG: 'C.UTF-8',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GITHUB_TOKEN: 'must-not-be-forwarded',
          ...isolated,
        },
      },
    )
    assert.equal(pr.status, 1, pr.stderr)
    assert.match(pr.stderr, /1 of the pull request's comparisons failed/u)
    const prReview = JSON.parse(pr.stdout)
    assert.equal(prReview.mergeBase, prBase)
    assert.equal(prReview.execution, 'untrusted')
    assert.deepEqual(
      prReview.comparisons.results.map(item => item.status),
      ['changed', 'error'],
    )
    assert.equal(prReview.site, undefined)
  }
  cli('init', 'native-ts', '--extractor', 'typescript-public-api')
  const typescriptDefinition = path.join(repo, '.github/projections/native-ts/projection.json')
  const authored = JSON.parse(await readFile(typescriptDefinition, 'utf8'))
  await writeFile(typescriptDefinition, JSON.stringify({...authored, inputs: {...authored.inputs, entrypoints: ['index.ts']}}))
  await writeFile(path.join(repo, 'index.ts'), 'export function nativeExport(value: string): string { return value }\n')
  // TypeScript extractors use the repository's own compiler, which Projections never ships.
  assert.match(
    spawnSync(binary, ['show', '-p', 'native-ts', '--json'], {
      cwd: repo,
      encoding: 'utf8',
      env: {PATH: process.env.PATH, LANG: 'C.UTF-8', ...isolated},
    }).stderr,
    /No \x60typescript\x60 package is installed there/u,
  )
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n')
  await cp(path.join(source, 'node_modules/typescript'), path.join(repo, 'node_modules/typescript'), {recursive: true})
  const typed = JSON.parse(cli('show', '-p', 'native-ts', '--json'))
  assert.equal(typed.extraction.schema, 'api/v0')
  assert.ok(
    typed.extraction.entities.some(node => node.id.includes('nativeExport')),
    'Packed native CLI invokes the explicitly selected TypeScript compiler adapter',
  )
  // The slim .NET helper: first-party code only, embedded in the executable and run with
  // the repository's own SDK, whose Roslyn compiles the project's public API.
  const helperSets = windows
    ? path.join(localAppData, 'projections', 'helpers')
    : path.join(home, process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'projections/helpers')
  // The Python module unpacks beside the helper set, in an order readdir doesn't fix.
  const dotnetHelper = (await readdir(helperSets))
    .filter(name => !name.startsWith('.'))
    .map(name => path.join(helperSets, name, 'helpers/dotnet'))
    .find(existsSync)
  const dotnetPackaged = dotnetHelper !== undefined
  if (process.env.PROJECTIONS_REQUIRE_HELPERS === '1') assert.ok(dotnetPackaged, 'The executable must embed the .NET helper')
  // The Java built-ins' programs (spring-di's): first-party code only, run with the repository's own JDK.
  const javaPrograms = (await readdir(helperSets))
    .filter(name => !name.startsWith('.'))
    .map(name => path.join(helperSets, name, 'helpers/java-programs'))
    .find(existsSync)
  if (process.env.PROJECTIONS_REQUIRE_HELPERS === '1') assert.ok(javaPrograms, "The executable must embed the Java built-ins' programs")
  if (javaPrograms) assert.deepEqual((await readdir(javaPrograms)).toSorted(), javaProgramFiles)
  // The Java extractor SDK's jar, which the runner puts on a custom Java extractor's class path (interim,
  // .decisions/0091-sdks-bundled-until-their-registry-publishes.md).
  const javaSdk = (await readdir(helperSets))
    .filter(name => !name.startsWith('.'))
    .map(name => path.join(helperSets, name, 'helpers/java-sdk'))
    .find(existsSync)
  if (process.env.PROJECTIONS_REQUIRE_HELPERS === '1') assert.ok(javaSdk, "The executable must embed the Java extractor SDK's jar")
  if (javaSdk) assert.deepEqual(await readdir(javaSdk), [javaSdkJar])
  // On Windows too: extractors get the machine's locations that dotnet and NuGet read (ProgramFiles, ProgramData and
  // the like) and empty APPDATA and LOCALAPPDATA stand-ins (.decisions/0032-extractors-get-the-machine.md).
  const dotnetRuns = dotnetPackaged
  let programsShipped = false
  if (dotnetPackaged) {
    assert.deepEqual((await readdir(dotnetHelper)).toSorted(), helperFiles)
    let bytes = 0
    for (const file of helperFiles) bytes += (await stat(path.join(dotnetHelper, file))).size
    assert.ok(bytes < 512 * 1024, `The .NET helper ships ${bytes} bytes; it must borrow Roslyn, DI and EF Core rather than bundle them`)
    // Beside it, the .NET built-ins' programs: the SDK, the libraries and each program, first-party code only.
    // A build without the SDK sdk-dotnet pins leaves them out, unless every helper is required.
    const programs = path.join(dotnetHelper, '..', 'dotnet-programs')
    programsShipped = await readdir(programs).then(
      () => true,
      () => false,
    )
    if (process.env.PROJECTIONS_REQUIRE_HELPERS === '1') assert.ok(programsShipped, `${programs} is missing, and every helper is required`)
    if (programsShipped) {
      assert.deepEqual((await readdir(programs)).toSorted(), programFiles)
      let programBytes = 0
      for (const file of programFiles) programBytes += (await stat(path.join(programs, file))).size
      // About 1.5 MB in all: the SDK, four libraries and their programs. A third-party dependency would add megabytes.
      assert.ok(
        programBytes < 2 * 1024 * 1024,
        `The .NET built-ins' programs ship ${programBytes} bytes; they must hold only first-party code`,
      )
    }
  }
  if (dotnetRuns) {
    const sdk = invoke('dotnet', ['--version'], repo).trim()
    // The .NET built-ins are drawn by their bundled C# programs, which run on the .NET 10 runtime or later, with the
    // helper beside them.
    const runtimes = invoke('dotnet', ['--list-runtimes'], repo)
    const programRuntime = [...runtimes.matchAll(/^Microsoft\.NETCore\.App (\d+)\./gmu)].some(([, major]) => Number(major) >= 10)
    // Where every helper is required, the programs are too, and the runtime they run on: their extraction isn't skipped.
    if (programsShipped && process.env.PROJECTIONS_REQUIRE_HELPERS === '1') {
      assert.ok(programRuntime, `The .NET built-ins' programs ship, but dotnet has no .NET 10 runtime to run them on:\n${runtimes}`)
    }
    // dotnet-public-api over a library that needs no package.
    if (programsShipped && programRuntime) {
      await mkdir(path.join(repo, 'dotnet'))
      await writeFile(
        path.join(repo, 'dotnet/Lib.csproj'),
        `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${Number.parseInt(sdk, 10)}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>\n`,
      )
      await writeFile(
        path.join(repo, 'dotnet/Api.cs'),
        'namespace Installed;\npublic sealed class Greeter { public string Greet(string? name = null) => name ?? "hi"; internal void Hidden() { } }\n',
      )
      await writeFile(
        path.join(repo, 'dotnet/nuget.config'),
        '<configuration><packageSources><clear /></packageSources><auditSources><clear /></auditSources></configuration>\n',
      )
      cli('init', 'native-dotnet', '--extractor', 'dotnet-public-api')
      const dotnetDefinition = path.join(repo, '.github/projections/native-dotnet/projection.json')
      const dotnetAuthored = JSON.parse(await readFile(dotnetDefinition, 'utf8'))
      await writeFile(
        dotnetDefinition,
        JSON.stringify({...dotnetAuthored, inputs: {project: 'dotnet/Lib.csproj'}, execution: {timeoutMs: 300000}}),
      )
      const api = JSON.parse(cli('show', '-p', 'native-dotnet', '--trust', '--json')).extraction
      assert.equal(api.schema, 'api/v0')
      const signatures = api.entities.map(entity => entity.data.signature).join('\n')
      assert.match(signatures, /Installed\.Greeter\.Greet\(System\.String\? name = null\)/u)
      assert.doesNotMatch(signatures, /Hidden/u)
      assert.ok(!existsSync(path.join(repo, 'dotnet/obj')), 'application build outputs stay outside the checkout')
      // dotnet-di over a service collection from the ASP.NET Core shared framework, which downloads no package.
      await mkdir(path.join(repo, 'dotnet-di'))
      await writeFile(
        path.join(repo, 'dotnet-di/App.csproj'),
        `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net${Number.parseInt(sdk, 10)}.0</TargetFramework></PropertyGroup></Project>\n`,
      )
      // A program, so its runtime configuration names the shared framework the helper loads it with.
      await writeFile(path.join(repo, 'dotnet-di/Program.cs'), 'return;\n')
      await writeFile(
        path.join(repo, 'dotnet-di/Composition.cs'),
        'using Microsoft.Extensions.DependencyInjection;\nnamespace Installed;\npublic interface IClock { }\npublic sealed class Clock : IClock { }\npublic sealed class Greeter(IClock clock) { public IClock Clock { get; } = clock; }\npublic static class Composition\n{\n    public static IServiceCollection Services() => new ServiceCollection().AddSingleton<IClock, Clock>().AddScoped<Greeter>();\n}\n',
      )
      await writeFile(
        path.join(repo, 'dotnet-di/nuget.config'),
        '<configuration><packageSources><clear /></packageSources><auditSources><clear /></auditSources></configuration>\n',
      )
      cli('init', 'native-dotnet-di', '--extractor', 'dotnet-di')
      const diDefinition = path.join(repo, '.github/projections/native-dotnet-di/projection.json')
      const diAuthored = JSON.parse(await readFile(diDefinition, 'utf8'))
      const inputs = {project: 'dotnet-di/App.csproj', factoryType: 'Installed.Composition', factoryMethod: 'Services'}
      await writeFile(diDefinition, JSON.stringify({...diAuthored, inputs, execution: {...diAuthored.execution, timeoutMs: 300000}}))
      const registered = JSON.parse(cli('show', '-p', 'native-dotnet-di', '--trust', '--json')).extraction
      assert.equal(registered.schema, 'architecture/v0')
      const ids = registered.entities.map(entity => entity.id)
      assert.ok(ids.includes('service:App:Installed.IClock:unkeyed'), ids.join('\n'))
      assert.ok(
        registered.relationships.some(
          relationship => relationship.kind === 'dependsOn' && relationship.from === 'implementation:App:Installed.Greeter',
        ),
        JSON.stringify(registered.relationships),
      )
      // aspire-app-model's program reads an AppHost's C# as text, so it runs without --trust, on the runtime alone.
      await mkdir(path.join(repo, 'aspire/Shop.AppHost'), {recursive: true})
      await writeFile(path.join(repo, 'aspire/Shop.AppHost/Shop.AppHost.csproj'), '<Project Sdk="Aspire.AppHost.Sdk/13.0.0" />\n')
      await writeFile(
        path.join(repo, 'aspire/Shop.AppHost/AppHost.cs'),
        'var builder = DistributedApplication.CreateBuilder(args);\nvar cache = builder.AddRedis("cache");\nbuilder.AddContainer("api", "shop/api").WithReference(cache);\nbuilder.Build().Run();\n',
      )
      cli('init', 'native-aspire', '--extractor', 'aspire-app-model')
      const appModel = JSON.parse(cli('show', '-p', 'native-aspire', '--json')).extraction
      assert.equal(appModel.schema, 'architecture/v0')
      assert.ok(
        appModel.relationships.some(
          relationship =>
            relationship.kind === 'references' &&
            relationship.from === 'aspire/Shop.AppHost:api' &&
            relationship.to === 'aspire/Shop.AppHost:cache',
        ),
        JSON.stringify(appModel.relationships),
      )
    }
  }
  // The packed executable's editor backend, without Node on PATH, runs a comparison job.
  const native = await startBackend(binary, ['-C', repo, '--trust'], {env: {PATH: noNode, ...isolated}})
  try {
    const created = await native.request('POST', '/api/jobs', {projectionId: 'files', before: prBase, after: prHead})
    assert.equal(created.status, 202)
    const job = await finishedJob(native, created.body)
    assert.equal(job.status, 'completed', JSON.stringify(job.diagnostics))
    assert.ok(job.comparison.comparison.changes.length > 0)
  } finally {
    assert.deepEqual(await native.close(), {code: 0, signal: null}, native.diagnostics())
  }
  const server = await startBackend(binary, ['-C', repo, '--trust'], {
    cwd: repo,
    env: {PATH: process.env.PATH, LANG: 'C.UTF-8', ...isolated},
  })
  try {
    // The embedded assets were validated at startup; the built-in renderer catalog comes from them.
    const catalog = await server.request('GET', '/renderers/index.json')
    assert.equal(catalog.status, 200)
    assert.equal(catalog.body.format, 'projections.renderers')
    // Over a megabyte of notices, past execFileSync's default buffer.
    const licenses = execFileSync(binary, ['licenses'], {
      encoding: 'utf8',
      env: {PATH: process.env.PATH, LANG: 'C.UTF-8', ...isolated},
      maxBuffer: 64 * 1024 * 1024,
    })
    assert.match(licenses, /Copyright \(c\) GitHub, Inc\./u)
    assert.match(licenses, /Permission is hereby granted, free of charge/u)
    for (const dependency of ['react', 'react-dom', 'scheduler', 'elkjs']) assert.ok(licenses.includes(`===== ${dependency} `))
    assert.ok(licenses.includes('LICENSE.schemasafe.txt'))
    assert.ok(licenses.includes('Third-party licenses for the bundled native and Wasm engines.'))
    assert.ok(!licenses.includes('.NET extractor helper'), 'The slim .NET helper redistributes no NuGet packages')
    const response = await server.request('POST', '/api/jobs', {projectionId: 'services-node', before, after})
    assert.equal(response.status, 202)
    const job = await finishedJob(server, response.body)
    assert.equal(job.status, 'completed', JSON.stringify(job.diagnostics))
    assert.ok(job.comparison.comparison.changes.length > 0)
  } finally {
    assert.deepEqual(await server.close(), {code: 0, signal: null}, server.diagnostics())
  }
  const review = await startBackend(binary, ['--document', snapshot], {
    cwd: root,
    env: {PATH: process.env.PATH, LANG: 'C.UTF-8', ...isolated},
  })
  try {
    const document = (await review.request('GET', '/api/document')).body
    assert.equal(document.document.digest, comparison.after.digest)
  } finally {
    assert.deepEqual(await review.close(), {code: 0, signal: null}, review.diagnostics())
  }
  if (ghExtension) {
    const {verifyGhExtension} = await import('./gh-extension-proof.mjs')
    await verifyGhExtension({source, fixture: install, binary, repo, revision: before, snapshot: first})
  }
  console.log(
    JSON.stringify({
      packages: names.length,
      standaloneCli: true,
      freshDependencyCache: true,
      ghExtension,
      workspaceLinks: false,
      firstPartyLicenses: true,
      bundledNotices: true,
      noNodeNativeCli: true,
      noNodeNativeInspector: true,
      repositoryTypeScript: true,
      repositoryDotnet: dotnetRuns,
      nodeAndPython: true,
      nativeComparison: true,
      batches: true,
      workingTreeBookmarks: true,
      controlledUntrustedPr: controlledPr,
      savedDocuments: true,
      installedInspectorAssetsAndJobs: true,
      offlineReview: true,
    }),
  )
} finally {
  await removeProof(root)
}

/**
 * Removes the proof's directory. On Windows a file can stay locked for a moment after the process that ran it has exited
 * (Defender's real-time scan or the indexer opening the freshly run projections.exe), and deleting it then fails with
 * EBUSY or EPERM after every assertion has passed: it failed windows-node so in December 2026. fs.rm retries just those
 * errors (maxRetries), which deletes this temporary directory again and runs no test twice. If it still can't, a
 * process may really be running an executable from here, a leak the proof must not hide, so it fails naming them.
 */
async function removeProof(directory) {
  const long = await realpath(directory).catch(() => directory)
  try {
    await rm(directory, {recursive: true, force: true, ...(windows ? {maxRetries: removeRetries, retryDelay: removeRetryMs} : {})})
  } catch (error) {
    if (!windows) throw error
    throw new Error(`${error.message}\nProcesses still running an executable from ${long}:\n${runningFrom(long)}`, {cause: error})
  }
}

/** The processes running an executable under `directory` (Windows): each one's ID and path, or `(none)`. */
function runningFrom(directory) {
  const quoted = `'${directory.replaceAll("'", "''")}'`
  const script = `Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith(${quoted}, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { "$($_.Id) $($_.Path)" }`
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8'}).trim() || '(none)'
  } catch (error) {
    return `(couldn't list them: ${error.message})`
  }
}
