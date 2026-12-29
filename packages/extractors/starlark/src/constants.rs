//! The limits a script runs under, and the names it loads modules by.

/// How much work a script may do, across its whole run: building its pipeline and every stage it adds. A tick is one
/// function call or loop iteration, so a script over it fails the same way on every machine. The proposal's
/// 5,000-operation convention took about 76,000; this leaves two orders of magnitude.
pub const MAX_TICKS: u64 = 10_000_000;

/// How deep a script's calls may nest, recursion included, before it fails rather than exhaust the stack.
pub const MAX_CALL_DEPTH: usize = 100;

/// How deeply the lists and dicts a script writes may nest. The Engine reads JSON 64 levels deep, and a script's data
/// sits a few levels down in an extraction (and deeper again in a saved artifact or a comparison, or as an exact
/// number), so this leaves room for those.
pub const MAX_NESTING: usize = 48;

/// The module a script loads `stage` from: the SDK's, the counterpart of `@githubnext/projections-sdk/extractor`.
pub const SDK_MODULE: &str = "@projections/sdk/extractor";

/// What a module name starts with: every module a script may load is bundled with the CLI.
pub const MODULE_PREFIX: &str = "@projections/";

/// What separates a module from the major version of its script surface a script names: `@projections/openapi@0`.
pub const VERSION_SEPARATOR: char = '@';

/// The function a script defines, which returns its pipeline.
pub const ENTRY: &str = "pipeline";

/// Where a script's pipeline is kept between building it and running it, beside the script's own names.
pub const COMPOSITION: &str = "__projections_composition__";

/// The global a bundled module is built from, which its module source binds to the name it exports.
pub const BINDING: &str = "__projections_binding__";

/// The evidence `kind` of the script line that added an item.
pub const EVIDENCE_KIND: &str = "script";

/// The confidence of an item a script adds, unless it says otherwise.
pub const DERIVED: &str = "derived";
