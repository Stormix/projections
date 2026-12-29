//! The names, paths and markers a Composer package's manifest is read with.

/// The package's manifest, whose `autoload` names the package's sources.
pub const COMPOSER_JSON: &str = "composer.json";

/// The extension of the PHP sources read from an autoloaded directory.
pub const PHP_EXTENSION: &str = ".php";

/// Directories under a source root that hold no shipped code: installed dependencies and test suites.
pub const IGNORED_DIRECTORIES: [&str; 5] = ["vendor", "tests", "Tests", "test", "node_modules"];

/// The files beside `composer.json` that make a package a Laravel application rather than a library: the console
/// entry point and the application's bootstrap.
pub const APPLICATION_MARKERS: [&str; 2] = ["artisan", "bootstrap/app.php"];

/// The Composer package types that hold no code to read (`metapackage`) or an application rather than a library
/// (`project`).
pub const METAPACKAGE: &str = "metapackage";
pub const PROJECT: &str = "project";
