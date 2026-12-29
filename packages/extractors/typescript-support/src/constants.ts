/**
 * Where the checkout is in `process.argv`, after Node.js, the helper and the extractor: when it is given, the helper's
 * options (`--only`) follow it, else they start there.
 */
export const HELPER_CHECKOUT_ARGUMENT = 3

/** TypeScript's "Cannot find module '{0}' or its corresponding type declarations." */
export const TS_CANNOT_FIND_MODULE = 2307
/** TypeScript's "Cannot find module '{0}'. Did you mean to set the 'moduleResolution' option to 'nodenext'…?" */
export const TS_CANNOT_FIND_MODULE_RESOLUTION = 2792
/** TypeScript's "Could not find a declaration file for module '{0}'." */
export const TS_NO_DECLARATION_FILE = 7016
/** TypeScript's "Module '{0}' has no exported member '{1}'." */
export const TS_NO_EXPORTED_MEMBER = 2305
/** TypeScript's "Module '{0}' has no exported member '{1}'. Did you mean to use 'import {1} from {0}' instead?" */
export const TS_NO_EXPORTED_MEMBER_DEFAULT = 2614
/** TypeScript's "Module '{0}' has no exported member named '{1}'. Did you mean '{2}'?" */
export const TS_NO_EXPORTED_MEMBER_NAMED = 2724

/** The most warnings a helper reports beside an extraction, as the extractor protocol keeps (docs/contracts/extractors.md). */
export const MAX_WARNINGS = 20

/** The Rust SDK reader's text budget (report::MAX_TEXT_CHARS); keep full failure details on stderr, not in the report. */
export const MAX_FAILURE_SUMMARY_CHARS = 1000
/** The most files the helper lists in a revision before it gives up, so a stray build directory fails clearly rather than slowly. */
export const MAX_INPUT_FILES = 50_000
/** The most bytes `git ls-files` may write when the helper lists a checkout's files. */
export const MAX_LISTING_BYTES = 64 * 1024 * 1024

/** The base version numbers are written in, as `Number.parseInt` reads them. */
export const DECIMAL = 10
/** The oldest Node.js release the helper supports: the oldest Node.js release still maintained upstream. */
export const MINIMUM_NODE = 20
/** The most bytes an extractor request on stdin may hold: far more than any request's inputs need. */
export const MAX_REQUEST_BYTES = 2 * 1024 * 1024
/** The largest input file the helper reads; a larger one is a generated or vendored file, not one to extract. */
export const MAX_INPUT_FILE_BYTES = 32 * 1024 * 1024
/** How deeply the helper's JSON parser lets a document nest before it refuses it, so none can exhaust the stack. */
export const MAX_JSON_DEPTH = 64

/** The oldest `@nestjs/core` the nestjs-di extractor reads, `[major, minor]`: the first with preview mode and the serialized graph. */
export const MINIMUM_NEST: [number, number] = [9, 3]
/** How many of the bootstrap files calling NestFactory an error names when there is more than one. */
export const MAX_BOOTSTRAP_FILES_NAMED = 5

/** The oldest TypeScript major whose JavaScript compiler API the helper drives. */
export const OLDEST_TYPESCRIPT_MAJOR = 5
/** The newest TypeScript major with the JavaScript compiler API; the next is the native compiler without it. */
export const NEWEST_TYPESCRIPT_API_MAJOR = 6
/** The first TypeScript major that is the native compiler, which takes the TypeScript 6 API package beside it. */
export const NATIVE_TYPESCRIPT_MAJOR = 7

/**
 * The compiler options that make TypeScript report on its own work (module resolution traces, timings and file lists),
 * which it writes to stdout. The helper's stdout carries only the extraction, so every program it builds has them off,
 * whatever the tsconfig says.
 */
export const QUIET_COMPILER_OPTIONS = {
  traceResolution: false,
  diagnostics: false,
  extendedDiagnostics: false,
  explainFiles: false,
  listFiles: false,
  listEmittedFiles: false,
} as const

/** TypeScript's "No inputs were found in config file." */
export const TS_NO_INPUTS = 18003
/** The most diagnostics a failure lists, the first of them: enough to recognise the cause without flooding the report. */
export const MAX_DIAGNOSTICS_LISTED = 20
/** The most errors outside the public API's declarations a tolerated limitation lists. */
export const MAX_TOLERATED_ERRORS_LISTED = 5
/** The most resolution passes the helper makes while adopting configurations, each of which may add files: far more than any repository needs, so a cycle fails rather than loops. */
export const MAX_RESOLUTION_PASSES = 64

/** Nested types rendered at most: deeper than this a type is spelled by name, or the checker's own text. */
export const MAX_TYPE_DEPTH = 24
/** Characters a declared type that has no public name may expand to; a longer one is spelled by name. */
export const EXPANSION_BUDGET = 320
/** The largest code point one UTF-16 code unit holds; a larger one takes two, a surrogate pair. */
export const MAX_SINGLE_UNIT_CODE_POINT = 0xffff
