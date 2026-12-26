//! The rules `projections explore` and `doctor` find a Python project's public API with, before anything runs: where it
//! keeps the packages it publishes ([`layout`]), their modules ([`modules`](mod@modules)), the Python it requires
//! ([`requires`]) and which interpreter may parse it ([`interpreter`]).
//!
//! The `python-public-api` built-in extracts with the same rules, in Python: its library, `projections_python.api`
//! (`packages/extractors/sdk-python/python`), has its own copy, and a test runs both over the same layouts so they
//! never drift (`tests/agreement.rs`).

pub mod constants;
pub mod interpreter;
pub mod layout;
pub mod modules;
pub mod requires;

pub use layout::Package;
