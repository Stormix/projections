// nestjs-routes' limits, and the words it reads: each named once.

/**
 * How many characters of an unresolved declaration's first line its label shows: enough to tell which call it is, while
 * a long object literal written on one line doesn't fill the row.
 */
export const MAX_LABEL_CHARS = 80

/**
 * How deep brackets and template literal substitutions may nest in a file. Reading them recurses, so deeper nesting
 * (generated or hostile source, never a controller) makes the file unread, with a warning, rather than overflow the
 * stack.
 */
export const MAX_NESTING = 256

/**
 * How many tokens type arguments (`create<NestExpressApplication>(…)`) may span before a `<` is taken for a comparison:
 * a `<` that nothing closes is then never searched past this many tokens.
 */
export const MAX_TYPE_ARGUMENT_TOKENS = 256

/** The methods of an application that configure its routes: a call to one counts unless it is proven to be on none. */
export const CONFIGURES: readonly string[] = ['setGlobalPrefix', 'enableVersioning']

/** Words before `(` that begin a statement or expression rather than name a function or method. */
export const HEADS: readonly string[] = [
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'with',
  'function',
  'return',
  'await',
  'typeof',
  'new',
  'yield',
  'void',
  'in',
  'of',
]

/**
 * How many references a path is followed through to the strings it is built from: each import, re-export and
 * substitution, and each `const` or enum member whose value names another. A path deeper than this stays computed.
 */
export const MAX_REFERENCES = 16

/** How many `extends` a tsconfig's `compilerOptions.paths` and `baseUrl` are inherited through. */
export const MAX_TSCONFIG_EXTENDS = 8

/**
 * What a module specifier without an extension names first, after its path: TypeScript source. As in TypeScript, an
 * `.mts` or `.cts` file is only ever named with its extension (or `.mjs`, `.cjs`).
 */
export const MODULE_FILE = '.ts'

/** The folder's index a module specifier without an extension may name, after its path. */
export const INDEX_FILE = '/index.ts'

/**
 * What else a module specifier without an extension may name before a folder's index, which isn't TypeScript source read
 * here (a folder's `package.json` names an entry of its own): a specifier that may name one is left unread, so a path
 * built from it stays computed.
 */
export const UNREAD_MODULE_FILES: readonly string[] = ['.tsx', '.d.ts', '.js', '.jsx', '/package.json']

/** The JavaScript extensions an ECMAScript module's specifier names its TypeScript source by (`./paths.js`), and that source's. */
export const SCRIPT_EXTENSIONS: readonly (readonly [string, string])[] = [
  ['.js', '.ts'],
  ['.mjs', '.mts'],
  ['.cjs', '.cts'],
]

/**
 * The tsconfig whose `compilerOptions.paths` and `baseUrl` resolve a file's module specifiers: the nearest one in its
 * directory or a directory above it.
 */
export const TSCONFIG = 'tsconfig.json'

/**
 * How many bytes a value built from static values may have: far more than any route's path, so a template that repeats
 * another (`${A}${A}…`, nested) stays computed rather than grows without bound.
 */
export const MAX_VALUE_CHARS = 2048

/** The largest TypeScript file read, in bytes: a larger one fails the extraction. */
export const MAX_SOURCE_BYTES = 32 * 1024 * 1024

/** The size of an MPEG transport stream packet, in bytes: a video segment (HLS's `seg_000.ts`) shares TypeScript's extension. */
export const MPEG_TS_PACKET_BYTES = 188

/** The byte every MPEG transport stream packet starts with. */
export const MPEG_TS_SYNC_BYTE = 0x47

/**
 * How many leading packets must start with the sync byte for a file to be taken for a video segment: enough that text
 * matching by chance is implausible, and a segment of fewer packets still counts.
 */
export const MPEG_TS_PACKETS_CHECKED = 4

/** The radix of a `\x`, `\u` or `\u{…}` escape's digits. */
export const HEX_RADIX = 16

/** How many digits a `\x` escape has. */
export const HEX_ESCAPE_DIGITS = 2

/** How many digits a `\u` escape without braces has. */
export const UNICODE_ESCAPE_DIGITS = 4

/** The most characters an operator token has (`...`, `===`). */
export const LONGEST_OPERATOR = 3

/** The largest code point. */
export const MAX_CODE_POINT = 0x10ffff

/** The first UTF-16 surrogate, which no character is. */
export const FIRST_SURROGATE = 0xd800

/** The last UTF-16 surrogate, which no character is. */
export const LAST_SURROGATE = 0xdfff

/** The largest status code a JSON number holds exactly; a larger one is written as an exact number. */
export const MAX_EXACT_STATUS = Number.MAX_SAFE_INTEGER

/** The largest 64-bit unsigned integer, the largest status code read as a number. */
export const MAX_STATUS_CODE = 2n ** 64n - 1n

/** A position whose regular expression body doesn't close on its line, as the tokenizer records it. */
export const REGEX_UNCLOSED = -2

/** How many tokens an aliased name in an import or export list takes: `name as alias`, or `* as name`. */
export const ALIASED_NAME_TOKENS = 3

/** How many tokens `export * as name` takes before its `from`. */
export const EXPORT_STAR_AS_TOKENS = 4

/** How many tokens a `from '…'` clause takes. */
export const FROM_CLAUSE_TOKENS = 2

/** How many tokens a last `as` type assertion takes: `as` and the type's name (`as const`). */
export const ASSERTION_TOKENS = 2
