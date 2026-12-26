//! The library's limits, and the words it reads.

/// How many characters of an unresolved declaration's first line its label shows: enough to tell which call it is,
/// while a long object literal written on one line doesn't fill the row.
pub const MAX_LABEL_CHARS: usize = 80;

/// How deep brackets and template literal substitutions may nest in a file. Reading them recurses, so deeper nesting
/// (generated or hostile source, never a controller) makes the file unread, with a warning, rather than overflow the
/// stack.
pub const MAX_NESTING: usize = 256;

/// How many tokens type arguments (`create<NestExpressApplication>(…)`) may span before a `<` is taken for a
/// comparison: a `<` that nothing closes is then never searched past this many tokens.
pub const MAX_TYPE_ARGUMENT_TOKENS: usize = 256;

/// The methods of an application that configure its routes: a call to one counts unless it is proven to be on none.
pub const CONFIGURES: [&str; 2] = ["setGlobalPrefix", "enableVersioning"];

/// Words before `(` that begin a statement or expression rather than name a function or method.
pub const HEADS: [&str; 15] = [
    "if", "for", "while", "switch", "catch", "with", "function", "return", "await", "typeof", "new", "yield", "void", "in", "of",
];

/// How many references a path is followed through to the strings it is built from: each import, re-export and
/// substitution, and each `const` or enum member whose value names another. A path deeper than this stays computed.
pub const MAX_REFERENCES: usize = 16;

/// How many `extends` a tsconfig's `compilerOptions.paths` and `baseUrl` are inherited through.
pub const MAX_TSCONFIG_EXTENDS: usize = 8;

/// What a module specifier without an extension names first, after its path: TypeScript source. As in TypeScript, an
/// `.mts` or `.cts` file is only ever named with its extension (or `.mjs`, `.cjs`).
pub const MODULE_FILE: &str = ".ts";

/// The folder's index a module specifier without an extension may name, after its path.
pub const INDEX_FILE: &str = "/index.ts";

/// What else a module specifier without an extension may name before a folder's index, which isn't TypeScript source
/// read here (a folder's `package.json` names an entry of its own): a specifier that may name one is left unread, so a
/// path built from it stays computed.
pub const UNREAD_MODULE_FILES: [&str; 5] = [".tsx", ".d.ts", ".js", ".jsx", "/package.json"];

/// The JavaScript extensions an ECMAScript module's specifier names its TypeScript source by (`./paths.js`), and that
/// source's.
pub const SCRIPT_EXTENSIONS: [(&str, &str); 3] = [(".js", ".ts"), (".mjs", ".mts"), (".cjs", ".cts")];

/// The tsconfig whose `compilerOptions.paths` and `baseUrl` resolve a file's module specifiers: the nearest one in its
/// directory or a directory above it.
pub const TSCONFIG: &str = "tsconfig.json";

/// How many characters a value built from static values may have: far more than any route's path, so a template that
/// repeats another (`${A}${A}…`, nested) stays computed rather than grows without bound.
pub const MAX_VALUE_CHARS: usize = 2048;

/// The largest TypeScript file read, in bytes, as the SDK's `read_source` reads one: a larger one fails the extraction.
pub const MAX_SOURCE_BYTES: usize = 32 * 1024 * 1024;

/// The size of an MPEG transport stream packet, in bytes: a video segment (HLS's `seg_000.ts`) shares TypeScript's
/// extension, and is a run of them.
pub const MPEG_TS_PACKET_BYTES: usize = 188;

/// The byte every MPEG transport stream packet starts with.
pub const MPEG_TS_SYNC_BYTE: u8 = 0x47;

/// How many leading packets must start with the sync byte for a file to be taken for a video segment: enough that
/// text matching by chance is implausible, and a segment of fewer packets still counts.
pub const MPEG_TS_PACKETS_CHECKED: usize = 4;
