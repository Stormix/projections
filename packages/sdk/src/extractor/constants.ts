// The extractor helpers' numbers, each named once.

export {MAX_WARNINGS} from './constants/contract.generated.ts'
/** Token estimates' costs are thousandths of a token, and their ranges per mille of the estimate. */
export const MILLI_PER_TOKEN = 1000
/** The radix of the code points in a token weight table's `classes` ranges. */
export const HEX_RADIX = 16
/** The values a byte takes, which a scope glob's class picks among. */
export const BYTE_VALUES = 256
/**
 * The deepest that a scope glob's alternatives which write something may nest: the runner's matcher writes each as two
 * nested levels of a regular expression, whose parser takes 250 at most, so it compiles none nested 125 deep.
 */
export const MAX_ALTERNATES_DEPTH = 124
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

/** The most bytes `request.readText()` reads, and `request.readBytes()` by default: 32 MiB, as every SDK reads. */
export const MAX_READ_BYTES = 32 * MEBIBYTE
/** How much of a file a read takes at a time past what its size said, when it grew since. */
export const READ_CHUNK_BYTES = 64 * KIBIBYTE
/** Milliseconds in a second, to say a wait in seconds. */
export const MILLISECONDS_PER_SECOND = 1000
/** How long a read from Git objects waits for the reader's answer before it gives up on the reader. */
export const READER_WAIT_MS = 60_000
/** macOS's `O_NOFOLLOW_ANY` (macOS 11 and later): `open` refuses a symbolic link at any component of the path. */
export const O_NOFOLLOW_ANY = 0x2000_0000
/** The most bytes Git's listing of a revision may write: a tree of every file a repository can hold. */
export const MAX_GIT_LISTING_BYTES = 1024 * MEBIBYTE
/** The fewest hexadecimal digits a full Git object ID has (SHA-1's; SHA-256's has more). */
export const MIN_OBJECT_ID_DIGITS = 40
/** The first code point that isn't a control character, which Windows allows in a file's name. */
export const FIRST_PRINTABLE = 0x20
/** The length of a numbered Windows device's name (`COM`, `LPT`) without its port. */
export const DEVICE_STEM = 3
/** The fields of a Git tree entry's record, before its name: its mode, its kind and its object. */
export const TREE_FIELDS = 3

/**
 * The mode of the result file an extractor publishes ([publish.ts](./publish.ts)): readable by anyone who reaches it,
 * which the private directory the runner puts it in limits to the runner, whose user a container engine may map the
 * extractor's away from (rootless Podman's does).
 */
export const RESULT_FILE_MODE = 0o644
