//! How `typescript-public-api` reads a package's public API from its `package.json`: the rules the Node helper
//! applies (`src/typescript/{manifest,conditions,versions,patterns,outputs}.ts`), stated in Rust for callers that
//! propose definitions without running the helper, such as `projections explore`.
//!
//! These are the extractor's own rules, not a description of them: a caller that needs one calls it here rather than
//! restating it. Both statements run the shared cases in `conformance/` (`cargo test` here and
//! `node --test` for the helper), so changing a rule on one side without the other fails a test.
//!
//! - [`exports`]: the public subpaths `exports` (else `types` or `typings`) declares, and the code targets each set of
//!   environment conditions reaches, in the order TypeScript resolves them.
//! - [`labels`]: which of a subpath's condition branches are entries of their own, and their labels.
//! - [`types_versions`]: what `typesVersions` maps a subpath to for a compiler version.
//! - [`patterns`]: the files a pattern export (`./*` to `./src/*.ts`) exposes, and the key Node resolves a subpath
//!   through ([`patterns::subpath_key`]), so a more specific key, or a `null` that excludes it, owns it
//!   ([`subpath_keys`]).
//! - [`alternatives`]: the files an export target may name, in the order the extractor tries them.
//!
//! The names and tables these read (conditions, extensions, tooling directories, the target rewrites) are written once,
//! in `manifest/rules.json`, which the helper reads too ([`rules`]).

mod alternatives;
mod constants;
mod exports;
mod module;
pub mod patterns;
mod rules;
pub mod types_versions;

pub use alternatives::alternatives;
pub use exports::{Branch, Ordered, Subpath, code_target, exports, label, labels, subpath_keys};
pub use module::{certainly_not_module, has_types_condition};
pub use rules::{Rules, rules};

#[cfg(test)]
mod conformance;
