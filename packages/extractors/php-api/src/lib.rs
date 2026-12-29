//! The rules `projections explore` reads a Composer package's manifest with: which PHP files its `autoload` ships
//! ([`composer::sources`]), whether it is a library at all ([`composer::classify`]) and the directories it reads
//! ([`composer::source_roots`]).
//!
//! The `php-public-api` built-in itself is the PHP library `githubnext/projections-php-api`
//! (`packages/extractors/sdk-php/php-api`), which has its own copy of these rules; `tests/agreement.rs` runs both over
//! the same layouts so the two never drift.

pub mod composer;
pub mod constants;
