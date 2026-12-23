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
