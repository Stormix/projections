// Files-only built-ins and their libraries must not acquire network or process capabilities.
import {execFileSync} from 'node:child_process'
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {codeOnly, withoutTests} from './check-network.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const forbiddenCrates = new Set([
  'reqwest',
  'ureq',
  'hyper',
  'hyper-util',
  'isahc',
  'curl',
  'curl-sys',
  'attohttpc',
  'surf',
  'minreq',
  'async-net',
  'async-std',
  'mio',
  'socket2',
  'async-process',
  'subprocess',
  'duct',
  'command-group',
  'process-wrap',
])

// Exceptions are keyed by "extractor:crate" or "extractor:path" and must explain why they are safe.
const exceptions = new Map([
  [
    'python-public-api:packages/extractors/python-support/src/lib.rs',
    "Its one tool run is the machine's Python, found outside the repository, running the built-in's program (projections_python.api), which ships with Projections: run isolated (-I -S -B) with only the granted environment, it reads the revision's files through the request and parses them with the standard library. The loopback canary skips it for the same reason.",
  ],
  [
    'php-public-api:packages/extractors/php-runtime/src/lib.rs',
    "Its one tool run is the machine's PHP, found on PATH outside the repository and run without php.ini (-n), running the built-in's program (githubnext/projections-php-api), which ships with Projections: with only the granted environment, it reads the revision's files as text through the PHP SDK and runs nothing else. The loopback canary skips it for the same reason.",
  ],
  [
    'php-public-api:packages/extractors/python-support/src/lib.rs',
    "php-runtime finds the machine's PHP with python-support's lookup (resolve, repositories), which reads PATH and the Git directory's metadata and runs nothing; python-support's own tool runs are the Python built-ins'.",
  ],
  [
    'laravel-routes:packages/extractors/php-runtime/src/lib.rs',
    "Its one tool run is the machine's PHP, found on PATH outside the repository and run without php.ini (-n), running the built-in's program (githubnext/projections-laravel), which ships with Projections: " +
      "with only the granted environment, it reads the revision's route files and routing registrations as text through the PHP SDK and runs nothing else. The loopback canary skips it for the same reason.",
  ],
  [
    'laravel-routes:packages/extractors/python-support/src/lib.rs',
    "php-runtime finds the machine's PHP with python-support's lookup (resolve, repositories), which reads PATH and the Git directory's metadata and runs nothing; python-support's own tool runs are the Python built-ins'.",
  ],
  [
    'laravel-schema:packages/extractors/php-runtime/src/lib.rs',
    "Its one tool run is the machine's PHP, found on PATH outside the repository and run without php.ini (-n), running the built-in's program (githubnext/projections-laravel), which ships with Projections: with only the granted environment, it reads the revision's migrations and schema dumps as text through the PHP SDK and runs nothing else. The loopback canary skips it for the same reason.",
  ],
  [
    'laravel-schema:packages/extractors/python-support/src/lib.rs',
    "php-runtime finds the machine's PHP with python-support's lookup (resolve, repositories), which reads PATH and the Git directory's metadata and runs nothing; python-support's own tool runs are the Python built-ins'.",
  ],
  [
    'go-orm-schema:packages/extractors/go-support/src/machine.rs',
    "Its one tool run is its program, the Go SDK's, which uses only Go's standard library and reads the revision's files through the Go SDK: " +
      "run with the machine's Go from PATH outside the repository, in the SDK module's directory, isolated from the user's Go settings " +
      '(GOWORK=off, GOTOOLCHAIN=local, GOENV=off, no GOFLAGS, GOPROXY=off, GOSUMDB=off, CGO_ENABLED=0). The loopback canary skips it for the same reason.',
  ],
  [
    'go-orm-schema:packages/extractors/go-support/src/lib.rs',
    "The trusted Go built-ins' runner (run_program, run_helper), which requires trust before it runs anything; go-orm-schema calls only run_machine_program (machine.rs) and the registrations reader.",
  ],
  [
    'nestjs-routes:packages/extractors/typescript-support/src/lib.rs',
    "Its one tool run is the machine's Node.js running the Node helper that ships with Projections (node_helper), with no checkout: " +
      "the helper runs the built-in's library, the TypeScript SDK's, which reads the revision's files through the request (from a directory, or from Git objects) and runs nothing else. " +
      "The helper's memory bound reads the machine's memory (sysctl on macOS). The loopback canary skips it for the same reason.",
  ],
  [
    'jpa-schema:packages/extractors/java-support/src/machine.rs',
    "Its one tool run is its program, a prebuilt jar of the Java SDK and the jpa library (first-party code, the JDK's standard library alone), which reads the revision's files through the Java SDK: " +
      "run with the machine's java from PATH outside the repository, in a directory of its own, with the base environment and none of the user's Java options, and a PATH without the repository's directories. The loopback canary skips it for the same reason.",
  ],
  [
    'jpa-schema:packages/extractors/java-support/src/lib.rs',
    "spring-di's runner (program), which runs only after spring-di requires trust; jpa-schema calls only run_machine_program (machine.rs).",
  ],
  [
    'django-migrations:packages/extractors/python-support/src/lib.rs',
    "Its one tool run is the host's Python running the built-in's program, which ships with Projections and imports only the Python SDK, its library and the standard library, run isolated (-I -S -B) outside the repository. " +
      'The program reads the migrations as text through the SDK, never importing them, and runs nothing else. The loopback canary skips it for the same reason.',
  ],
  [
    'ecto-schema:packages/extractors/elixir-support/src/program.rs',
    "Its one tool run is the machine's Elixir, found outside the repository, running the built-in's program, which ships with Projections: " +
      'in a directory of its own, without the variables that load code into the VM, it compiles the bundled SDK and library in memory and reads the sources as text through the SDK, never compiling or running the application, and runs nothing else. The loopback canary skips it for the same reason.',
  ],
  [
    'phoenix-routes:packages/extractors/elixir-support/src/program.rs',
    "Its one tool run is the machine's Elixir, found outside the repository, running the built-in's program, which ships with Projections: " +
      'in a directory of its own, without the variables that load code into the VM, it compiles the bundled SDK and library in memory and reads the router as text through the SDK, never compiling or running the application, and runs nothing else. The loopback canary skips it for the same reason.',
  ],
  [
    'aspire-app-model:packages/extractors/dotnet-support/src/lib.rs',
    "Its one tool run is its program, the .NET SDK's, which ships with Projections and reads the revision's files through the .NET SDK (reading_program): " +
      "run with the machine's dotnet, found outside the repository, from a scratch directory outside it, with only the granted environment and .NET's telemetry and first-run off, " +
      "without trust and without the helper. The trusted .NET built-ins' runner (run_program) requires trust before it runs anything. The loopback canary skips it for the same reason.",
  ],
  [
    'aspire-app-model:packages/extractors/dotnet-support/src/toolchain.rs',
    "The trusted .NET built-ins' toolchain (the repository's dotnet, its SDK and build), which only run_program uses, after it requires trust; aspire-app-model calls only reading_program.",
  ],
  [
    'aspire-app-model:packages/extractors/dotnet-support/src/testing.rs',
    "What the .NET built-ins' native suites read the helper's facts with; aspire-app-model never calls it.",
  ],
  [
    'aspire-app-model:packages/extractors/python-support/src/lib.rs',
    "machine_program, which finds the machine's dotnet on PATH outside the repository, its checkout and its Git directory, as the Python built-ins find their interpreter; aspire-app-model runs nothing else of it.",
  ],
])

export function filesOnly(source) {
  const code = codeOnly(source)
  const trust = [...code.matchAll(/^\s*trust:\s*(?:\w+::)*Trust::(None|WhenExecutingTools)\s*,/gmu)]
  const access = [...code.matchAll(/^\s*access:\s*(?:\w+::)*Access::(Files|Checkout)\s*,/gmu)]
  if (trust.length !== 1 || access.length !== 1) throw new Error('Cannot determine extractor trust and access from its descriptor')
  return trust[0][1] === 'None' && access[0][1] === 'Files'
}

export function forbiddenDependency(name, features) {
  return (
    forbiddenCrates.has(name) ||
    (name === 'tokio' && features.split(',').some(feature => ['net', 'process'].includes(feature.replace(/\s+\(\*\)$/u, '').trim())))
  )
}

function importsSdkRoot(code) {
  for (const match of code.matchAll(/\bprojections_extractor_sdk\s*::\s*\{/gu)) {
    let depth = 0
    let rootImports = ''
    for (const character of code.slice(match.index + match[0].length)) {
      if (character === '{') depth++
      else if (character === '}') {
        if (depth === 0) break
        depth--
      } else if (depth === 0) rootImports += character
    }
    if (/\bself\b|\*/u.test(rootImports)) return true
  }
  return false
}

// The SDK's `Context::run(&self, cwd, argv, stdin, environment, purpose)` skips the trust check and starts a process.
const contextRunArguments = 5

// The arguments of the call whose opening parenthesis is just before `start`, split at its top-level commas.
function callArguments(code, start) {
  const closing = {')': '(', ']': '[', '}': '{'}
  const stack = []
  const parts = ['']
  for (const character of code.slice(start)) {
    if ('([{'.includes(character)) stack.push(character)
    else if (character in closing) {
      if (stack.length === 0) break
      stack.pop()
    } else if (character === ',' && stack.length === 0) {
      parts.push('')
      continue
    }
    parts[parts.length - 1] += character
  }
  return parts.filter(part => part.trim() !== '')
}

// Whether the code calls `Context::run`: by path, as a method of a binding typed `Context`, or with its five arguments.
function runsContext(code) {
  if (/\bContext\s*::\s*run\b/u.test(code)) return true
  const contexts = new Set(['cx', 'ctx', 'context'])
  for (const match of code.matchAll(/\b(\w+)\s*:\s*(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?(?:\w+\s*::\s*)*Context\b/gu)) contexts.add(match[1])
  for (const match of code.matchAll(/(?:\b(\w+)\s*)?\.\s*run\s*\(/gu)) {
    if (contexts.has(match[1])) return true
    else if (callArguments(code, match.index + match[0].length).length === contextRunArguments) return true
  }
  return false
}

export function forbiddenSource(source) {
  const code = codeOnly(withoutTests(source))
  return (
    /(?:\.|::)\s*tool\s*\(/u.test(code) ||
    runsContext(code) ||
    /\b(?:execute|execute_reporting|spawn|spawn_bounded|ToolCommand)\b/u.test(code) ||
    /\bprojections_extractor_sdk\s*(?:as\b|::\s*\*)/u.test(code) ||
    importsSdkRoot(code) ||
    /\bextern\s+crate\s+projections_extractor_sdk\b/u.test(code) ||
    /\bstd\s*::\s*net\b/u.test(code) ||
    /\bstd\s*::\s*process\s*::\s*Command\b/u.test(code) ||
    /\bstd\s*::\s*process\s*::\s*(?:\*|\{[^;]*\b(?:Command|self)\b|\{[^;]*\*)/u.test(code) ||
    /\bstd\s*::\s*process\s*(?:[;,}]|as\b)/u.test(code) ||
    /\bstd\s*::\s*\*/u.test(code) ||
    /\buse\s[^;]*\bstd\s*::\s*\{[^;]*(?:\b(?:net|process)\b|\bself\s+as\b|\*)/u.test(code) ||
    /\bstd\s+as\b/u.test(code)
  )
}

function rustFiles(directory) {
  return readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return rustFiles(path)
    else if (entry.isFile() && entry.name.endsWith('.rs') && entry.name !== 'tests.rs') return [path]
    else return []
  })
}

export function check() {
  for (const [exception, reason] of exceptions) {
    if (typeof reason !== 'string' || reason.trim() === '') throw new Error(`Missing reason for isolation exception ${exception}`)
  }
  const catalog = readFileSync(join(root, 'packages/extractors/catalog/src/lib.rs'), 'utf8')
  const registry = /registry!\s*\(([\s\S]*?)\n\);/u.exec(catalog)
  if (!registry) throw new Error('Cannot find the built-in extractor registry')
  const modules = [...registry[1].matchAll(/^\s*(\w+)\s*=>/gmu)].map(match => match[1])
  if (modules.length === 0 || modules.some(name => !name.startsWith('projections_extractor_'))) {
    throw new Error('Cannot identify every extractor in the built-in registry')
  }
  const names = modules.map(name => name.slice('projections_extractor_'.length).replaceAll('_', '-'))
  const problems = []
  let checked = 0
  for (const name of names) {
    const source = readFileSync(join(root, `packages/extractors/${name}/src/lib.rs`), 'utf8')
    if (!filesOnly(source)) continue
    checked++
    const tree = execFileSync(
      'cargo',
      [
        'tree',
        '--locked',
        '-p',
        `projections-extractor-${name}`,
        '--all-features',
        '--target',
        'all',
        '-e',
        'normal,build',
        '--prefix',
        'none',
        '--format',
        '{p}\t{f}',
      ],
      {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
    )
    const directories = new Set()
    for (const line of tree.split('\n')) {
      const [pkg, features = ''] = line.split('\t')
      const crate = /^(\S+)\s+v\S+/u.exec(pkg)?.[1]
      if (!crate) continue
      if (forbiddenDependency(crate, features) && !exceptions.has(`${name}:${crate}`)) {
        problems.push(`${name}: forbidden dependency ${crate} (${features})`)
      }
      const path = /\(([^)]+)\)/u.exec(pkg)?.[1]
      if (path && path.startsWith(join(root, 'packages/extractors/')) && path !== join(root, 'packages/extractors/sdk')) {
        directories.add(path)
      }
    }
    for (const directory of directories) {
      const buildScript = join(directory, 'build.rs')
      const files = rustFiles(join(directory, 'src'))
      if (existsSync(buildScript)) files.push(buildScript)
      for (const file of files) {
        const path = relative(root, file)
        if (forbiddenSource(readFileSync(file, 'utf8')) && !exceptions.has(`${name}:${path}`)) {
          problems.push(`${name}: forbidden network or process API in ${path}`)
        }
      }
    }
  }
  if (problems.length) throw new Error(`Files-only extractor isolation:\n${problems.join('\n')}`)
  console.log(`Files-only extractor isolation: checked ${checked} built-ins and their dependencies`)
}

if (import.meta.main) check()
