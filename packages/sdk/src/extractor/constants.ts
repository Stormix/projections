// The extractor helpers' numbers, each named once.

export {MAX_WARNINGS} from './constants/contract.generated.ts'
/** Token estimates' costs are thousandths of a token, and their ranges per mille of the estimate. */
export const MILLI_PER_TOKEN = 1000
/** The radix of the code points in a token weight table's `classes` ranges. */
export const HEX_RADIX = 16
/** The values a byte takes, which a scope glob's class picks among. */
export const BYTE_VALUES = 256
/** The first code point past ASCII. */
export const FIRST_NON_ASCII = 0x80
/** How many errors deep a failure's summary follows an error's `cause`: a cycle ends there. */
export const MAX_FAILURE_CAUSES = 16
/** How long a write to a full pipe first waits before it tries again, in milliseconds; it doubles each time. */
export const FULL_PIPE_FIRST_WAIT_MS = 1
/** The longest a write to a full pipe waits before it tries again, in milliseconds. */
export const FULL_PIPE_LONGEST_WAIT_MS = 64
/**
 * A UTF-16 surrogate that isn't half of a pair: in a `u` pattern a pair is one character outside this range. JSON writes
 * one as an escape the runner's reader refuses.
 */
export const LONE_SURROGATE = /[\uD800-\uDFFF]/gu
/** What a failure's summary calls a failed child process: Projections names a program only from its own tool runner. */
export const A_COMMAND = 'A command'

/** The most characters a summary of an uncaught error keeps, as the Rust SDK's: a reason is one line someone reads. */
export const MAX_SUMMARY_CHARS = 1000
/**
 * Unicode's White_Space characters, where a summary may be cut: what ends a URL in running text for the runner's
 * credential redaction (Rust's `char::is_whitespace`). JavaScript's `\s` also takes U+FEFF, which can be inside a URL's
 * password.
 */
export const WHITE_SPACE = /\p{White_Space}/u
/** Maximum extraction JSON depth, counted from the document root as depth zero. */
export const MAX_EXTRACTION_DEPTH = 50
/** A kibibyte, for sizes said to people. */
export const KIBIBYTE = 1024
/** A mebibyte, for sizes said to people. */
export const MEBIBYTE = KIBIBYTE * KIBIBYTE
/**
 * How much of a failed tool's output its message keeps, in bytes: with the extractor's context around it, it stays
 * inside the 4,096 characters of an extractor's stderr that the runner shows.
 */
export const SHOWN_TOOL_BYTES = 3 * KIBIBYTE

/**
 * The mode of the result file an extractor publishes ([publish.ts](./publish.ts)): readable by anyone who reaches it,
 * which the private directory the runner puts it in limits to the runner, whose user a container engine may map the
 * extractor's away from (rootless Podman's does).
 */
export const RESULT_FILE_MODE = 0o644
