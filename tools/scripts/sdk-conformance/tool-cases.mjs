// How the conformance runner (../sdk-conformance.mjs) judges a failures case that runs tools: what the report keeps out
// of its summary, and whether it names the tool's program.
import {existsSync} from 'node:fs'
import {basename} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {RAN_SUFFIX} from './prepare.mjs'

/**
 * Why a failures case whose tools were given and wrote `secrets` fails: its report repeats one, or isn't a failure with
 * the exit status expected. What the SDK says instead is its own.
 */
/** Whether `given` can't run here: its tools or child process are sh scripts, which Windows can't run. */
export const unrunnable = given => Boolean(given.tools || given.child) && process.platform === 'win32'

/** What a summary line adds for `unrun` cases left out for want of a POSIX shell. */
export const unrunNote = unrun => (unrun > 0 ? ` (${unrun} more need a POSIX shell, which Windows hasn't)` : '')

/** What follows the shared words in a summary that names an error's type: ` with ` and a name, without spaces or colons. */
const TYPE_NAMED = /^ with [^\s:]{1,256}$/u

/**
 * A failures case's verdict on `answer`: the extractor wrote to stderr, the run's log a shared summary points to
 * (.decisions/0034-failure-summaries-are-the-sdks-words.md), and, that aside, its report keeps the case's secrets out
 * ([keptSecrets]) or is what `matched` expects.
 */
export function failuresVerdict(testCase, answer, matched) {
  const {stderr, ...value} = answer.value ?? {}
  if (typeof stderr !== 'string' || stderr.trim() === '') {
    return `expected the extractor to write its error to stderr, the run's log its summary points to, got ${JSON.stringify(stderr)}`
  }
  // The whole error: each message a raised error has.
  const unlogged = (testCase.raise ?? []).filter(message => message && !stderr.includes(message))
  if (unlogged.length > 0) return `expected stderr to hold the whole error, ${unlogged.join(', ')} among it, got ${JSON.stringify(stderr)}`
  const logged = {...answer, value}
  return testCase.secrets || testCase.summaryStartsWith || testCase.summaryOfType || testCase.summaryIncludes
    ? keptSecrets(testCase, logged)
    : matched(logged)
}

export function keptSecrets(testCase, answer) {
  // A tool that never ran (no sh, a driver that raised another error) would leave nothing to keep out.
  const unrun = (testCase.tools ?? []).filter(tool => !existsSync(tool.ran))
  if (unrun.length > 0) return `the case's tools didn't all run: ${unrun.map(tool => tool.command?.[0] ?? tool.shell).join(', ')}`
  const written = JSON.stringify(answer.value)
  // The first error's message may hold a tool's text: the runner never shows it where others read the failure.
  const shared = structuredClone(answer.value)
  if (shared?.report?.failure?.first) delete shared.report.failure.first.message
  const repeated = (testCase.secrets ?? []).filter(secret => JSON.stringify(shared).includes(secret))
  if (repeated.length > 0) return `the report repeats ${repeated.join(', ')}: ${written}`
  const {exit, report} = answer.value ?? {}
  // A report the runner would refuse (no protocol version, an empty summary) keeps nothing out of anything.
  const summary = report?.failure?.summary
  const readable = report?.protocolVersion === testCase.stdin.protocolVersion && typeof summary === 'string' && summary.trim() !== ''
  if (exit !== testCase.expected.exit || !readable) {
    return `expected a failure report with protocol version ${testCase.stdin.protocolVersion} and a summary, and exit status ${testCase.expected.exit}, got ${written}`
  }
  // The shared words, alone or with the error's type: a name, never a word of a message.
  const typed =
    testCase.summaryOfType === undefined ||
    summary === testCase.summaryOfType ||
    TYPE_NAMED.test(summary.slice(testCase.summaryOfType.length))
  if (!typed || (testCase.summaryOfType !== undefined && !summary.startsWith(testCase.summaryOfType))) {
    return `expected the summary to be ${JSON.stringify(testCase.summaryOfType)}, alone or with ' with ' and a type, got ${JSON.stringify(summary)}`
  }
  if (testCase.summaryStartsWith !== undefined && !summary.startsWith(testCase.summaryStartsWith)) {
    return `expected the summary to start ${JSON.stringify(testCase.summaryStartsWith)}, got ${JSON.stringify(summary)}`
  }
  const missing = (testCase.summaryIncludes ?? []).filter(words => !summary.includes(words))
  if (missing.length > 0) return `expected the summary to say ${JSON.stringify(missing)}, got ${JSON.stringify(summary)}`
  const said = (testCase.summaryExcludes ?? []).filter(words => summary.includes(words))
  if (said.length > 0) return `expected the summary not to say ${JSON.stringify(said)}, got ${JSON.stringify(summary)}`
  const {summary: _summary, ...failure} = report.failure
  const rest = {...report, failure}
  if (testCase.expected.report && !isDeepStrictEqual(rest, testCase.expected.report)) {
    return `expected ${JSON.stringify(testCase.expected.report)} besides its summary, got ${written}`
  }
  if (!testCase.tools) return undefined
  // The first tool's program, by its file name: its runner knows it; a command line is never parsed for it.
  const program = basename(testCase.tools[0].ran, RAN_SUFFIX)
  if (testCase.named && !summary.includes(program)) return `expected the summary to name ${program}, got ${JSON.stringify(summary)}`
  if (testCase.unnamed && summary.includes(program)) return `expected the summary not to name ${program}, got ${JSON.stringify(summary)}`
  // How the tool ended, in the words every SDK uses.
  if (testCase.ended !== undefined && !summary.includes(` ${testCase.ended}`)) {
    return `expected the summary to say the tool ${testCase.ended}, got ${JSON.stringify(summary)}`
  }
  // The SDK's words for the tool come last: nothing a wrapper said of it follows where they name its program.
  const named = testCase.tools[0].command?.[0] ?? program
  const before = summary.slice(0, summary.lastIndexOf(named))
  if (testCase.endsWithTool && (!summary.includes(named) || (before !== '' && !before.endsWith(': ')))) {
    return `expected the summary to end with the SDK's words for ${named}, got ${JSON.stringify(summary)}`
  }
  return undefined
}
