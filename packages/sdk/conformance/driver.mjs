// The TypeScript SDK's conformance driver (docs/contracts/extractors.md#conformance): reads one case,
// `{"family", "case"}`, on stdin and writes `{"value"}` or `{"error"}` on stdout. It runs the SDK's source as an
// extractor imports it. A protocol case runs as an extractor does, in a process of its own with the request on stdin,
// so `result()` and `fail()` write and exit as they do for the runner.
import {execFileSync, execSync, spawnSync} from 'node:child_process'
import {closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import * as contract from '../src/extractor/constants/contract.generated.ts'
import {Context, Pipeline} from '../src/extractor/pipeline.ts'
import {compose} from '../src/extractor/testing.ts'
import {estimateTokens, tokenPieces} from '../src/extractor/tokens.ts'
import {fail, generations, readRequest, request, result, setSummaries, warn} from '../src/extractor.ts'
import {native} from './native.mjs'

/** How many characters of what a failed tool wrote a failures case's `quote` keeps. */
const QUOTED_CHARS = 60

/** A contract constant's name as this SDK spells it: `maxWarnings` is `MAX_WARNINGS`. */
const screaming = name => name.replaceAll(/[A-Z]/gu, letter => `_${letter}`).toUpperCase()

/** A request read from `text` as `readRequest` reads stdin. */
function requestFrom(text) {
  const directory = mkdtempSync(join(tmpdir(), 'projections-conformance-'))
  const file = join(directory, 'request.json')
  writeFileSync(file, text)
  const descriptor = openSync(file, 'r')
  try {
    return readRequest(descriptor)
  } finally {
    closeSync(descriptor)
    rmSync(directory, {recursive: true, force: true})
  }
}

/** A protocol case, run in this process as an extractor: what it writes, or `error: <message>` on stderr. */
async function extract(testCase) {
  if (testCase.accessors) {
    process.stdout.write(JSON.stringify(Object.fromEntries(testCase.accessors.map(name => [name, request[name] ?? null]))))
    return
  }
  const checked = (testCase.checks ?? []).map(([name, argument]) => request[name](argument))
  for (const warning of testCase.warnings ?? []) warn(warning)
  if (testCase.fail) fail(...testCase.fail)
  const store = testCase.generations ? await generations(request) : undefined
  if (testCase.result) result(native(testCase.result, store))
  else process.stdout.write(JSON.stringify(checked))
}

/** A protocol case, run as an extractor runs: its stdout's value, its failure report, or its message. */
function protocol(testCase) {
  const input = testCase.stdinText ?? JSON.stringify(testCase.stdin)
  const run = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--extract'], {
    input,
    encoding: 'utf8',
    env: {...process.env, PROJECTIONS_CONFORMANCE_CASE: JSON.stringify(testCase)},
  })
  // fail() writes its report on stdout and exits with status 1; anything else that writes exits with 0.
  if (run.status === (testCase.fail ? 1 : 0) && run.stdout) return {value: JSON.parse(run.stdout)}
  // An error is its message only from an extractor that failed and wrote nothing: one that also wrote, or exited 0,
  // broke the protocol, and the case says so.
  const error = run.status !== 0 && !run.stdout ? /^error: (.*)$/mu.exec(run.stderr) : null
  if (error) return {error: error[1]}
  else return {error: `the extractor exited with ${run.status}, stdout ${JSON.stringify(run.stdout)}: ${run.stderr}`}
}

/** A composition case: its stages, each recording its name in the context's analysis (one named `fails` fails), composed. */
async function composition(testCase) {
  const stage = name => ({
    name,
    run: context => {
      if (name === 'fails') throw new Error('the stage `fails` ran')
      context.analysis.push(name)
    },
  })
  let pipeline = new Pipeline(testCase.stages.map(stage))
  for (const [operation, name, argument] of testCase.operations) {
    if (operation === 'replace') pipeline = pipeline.replace(name, stage(argument))
    else if (operation === 'without') pipeline = pipeline.without(name)
    else pipeline = pipeline[operation](name, ...argument.map(stage))
  }
  if (!testCase.run) return {value: pipeline.stages.map(each => each.name)}
  const context = new Context([], [])
  await pipeline.run(context)
  return {value: context.analysis}
}

/** A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time). */
async function preservation(testCase) {
  let runs = 0
  const extend = () => (++runs > 1 && testCase.again ? testCase.again : testCase.extended)
  const {added} = await compose({builtIn: () => structuredClone(testCase.builtIn), extend: () => structuredClone(extend())})
  return {value: {added}}
}

/** A well-formed case: the harness over one extraction, as the built-in's and the extension's alike. */
async function wellFormed(testCase) {
  const extraction = () => structuredClone(testCase.extraction)
  await compose({builtIn: extraction, extend: extraction})
  return {value: {wellFormed: true}}
}

/** A failures case, run as an extractor runs: its failure report, exit status and stderr. */
function failures(testCase) {
  const run = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--failure'], {
    input: JSON.stringify(testCase.stdin),
    encoding: 'utf8',
    env: {...process.env, PROJECTIONS_CONFORMANCE_CASE: JSON.stringify(testCase)},
  })
  return {value: {exit: run.status, report: JSON.parse(run.stdout), stderr: run.stderr}}
}

/**
 * The error a failures case's tool ends with: as the SDK's runner raises it, given its purpose, with `runner`; else as
 * Node raises a failed child process's.
 */
function toolError(tool) {
  try {
    // JavaScript has no argument list a shell runs: a `list` command line runs as any other.
    if (tool.runner) request.run(tool.command[0], tool.command.slice(1), {purpose: tool.purpose, maxStdout: tool.maxStdout})
    else if (tool.command) execFileSync(tool.command[0], tool.command.slice(1), {stdio: 'pipe'})
    else execSync(tool.shell, {stdio: 'pipe'})
  } catch (error) {
    return error
  }
  throw new Error(`the tool ${JSON.stringify(tool)} succeeded`)
}

/** A failures case's tools' errors, through each of its `wrap` in turn. */
async function wrapped(testCase) {
  const errors = testCase.tools.map(toolError)
  let error = errors[0]
  for (const wrap of testCase.wrap ?? []) {
    if (wrap.aggregate) {
      // The case's padding is errors that say nothing.
      // eslint-disable-next-line unicorn/error-message
      const padding = Array.from({length: wrap.aggregate.padding}, () => new Error(''))
      const held = [...padding, ...errors]
      error = new AggregateError(held, held.map(each => each.message).join('\n'))
    } else if (wrap.cause !== undefined) {
      error = new Error(wrap.cause, {cause: error})
    } else if (wrap.dashed !== undefined) {
      error = new Error(`${wrap.dashed} - ${error.message}`, {cause: error})
    } else if (wrap.same) {
      error = new Error(error.message, {cause: error})
    } else if (wrap.repeat !== undefined) {
      error = new Error(`${wrap.repeat}: ${error.message}`, {cause: error})
    } else if (wrap.embed !== undefined) {
      error = new Error(`${wrap.embed} (${error.message})`, {cause: error})
    } else if (wrap.quote !== undefined) {
      // What the first tool wrote, wherever its error now is.
      error = new Error(`${wrap.quote}: ${`${errors[0].stderr}`.slice(0, QUOTED_CHARS)}`, {cause: error})
    } else {
      const raised = error
      try {
        await new Pipeline([
          {
            name: wrap.stage,
            run: () => {
              throw raised
            },
          },
        ]).run(new Context([], []))
      } catch (failed) {
        error = failed
      }
    }
  }
  return error
}

/** A result case, run as an extractor runs: its exit status and what it wrote to stdout. The runner reads its result. */
function published(testCase) {
  const run = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--result'], {
    input: JSON.stringify(testCase.stdin),
    encoding: 'utf8',
    env: {...process.env, PROJECTIONS_CONFORMANCE_CASE: JSON.stringify(testCase)},
  })
  return {value: {exit: run.status, stdout: run.stdout}}
}

/** A result case's extractor: it reads the request, prints around publishing its extraction or failing, and runs its child. */
function publishing(testCase) {
  void request.root
  if (testCase.print?.before) console.log(testCase.print.before)
  if (testCase.child) execFileSync(testCase.child.command[0], testCase.child.command.slice(1), {stdio: ['ignore', 'inherit', 'inherit']})
  if (testCase.fail) fail(testCase.fail)
  result({entities: testCase.entities})
  if (testCase.print?.after) console.log(testCase.print.after)
}

/** A failures case's extractor: it reads the request, warns, then fails as it says or throws its error, uncaught. */
async function failing(testCase) {
  if (testCase.summaries) setSummaries(testCase.summaries)
  void request.root
  for (const warning of testCase.warnings ?? []) warn(warning)
  if (testCase.fail) fail(...testCase.fail)
  if (testCase.tools) throw await wrapped(testCase)
  // Each message caused by the next, as JavaScript chains errors.
  throw testCase.raise.toReversed().reduce((cause, message) => new Error(message, cause ? {cause} : undefined), undefined)
}

const families = {
  protocol,
  'scope-globs': protocol,
  'round-trip': testCase =>
    testCase.message === 'request'
      ? {value: requestFrom(JSON.stringify(testCase.value)).toJSON()}
      : {value: structuredClone(testCase.value)},
  composition,
  preservation,
  'well-formed': wellFormed,
  failures,
  result: published,
  contract: testCase => ({value: contract[screaming(testCase.name)] ?? null}),
  tokens: testCase => {
    const settings = {estimator: testCase.estimator, ...(testCase.family ? {family: testCase.family} : {})}
    return {value: {expected: estimateTokens(testCase.text, settings), pieces: tokenPieces(testCase.text, testCase.estimator)}}
  },
}

if (process.argv.includes('--result')) {
  publishing(JSON.parse(process.env.PROJECTIONS_CONFORMANCE_CASE))
} else if (process.argv.includes('--failure')) {
  // Uncaught, its rejection is the extractor's failure.
  void failing(JSON.parse(process.env.PROJECTIONS_CONFORMANCE_CASE))
} else if (process.argv.includes('--extract')) {
  try {
    await extract(JSON.parse(process.env.PROJECTIONS_CONFORMANCE_CASE))
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`)
    process.exitCode = 1
  }
} else {
  const {family, case: testCase} = JSON.parse(readFileSync(0, 'utf8'))
  let answer
  try {
    answer = families[family] ? await families[family](testCase) : {error: `this driver has no family ${family}`}
  } catch (error) {
    answer = {error: error.message}
  }
  process.stdout.write(JSON.stringify(answer))
}
