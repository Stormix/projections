//! A PHP package's public API, read statically.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public PHP
//! library `githubnext/projections-php-api` (`packages/extractors/sdk-php/php-api`), and its extraction is that library's
//! default composition, run by its program (`packages/extractors/sdk-php/cmd/php-public-api`) as a custom extractor that
//! composes its own conventions on top runs it. This crate describes it, and runs the program with the machine's PHP; a
//! revision without the package's manifest has no API, which needs no PHP. The library reads the source itself, never
//! running it, so it needs no `--trust`.

use anyhow::Result;
use projections_extractor_php_runtime::{PHP, Program};
use projections_extractor_sdk::{Context, Descriptor, Trust, extraction, repository_path, text};
use serde_json::{Value, json};

pub const ID: &str = "php-public-api";

/// The extraction schema.
const SCHEMA: &str = "api/v0";

/// The ecosystem the extraction declares, which selects compatibility rules.
const ECOSYSTEM: &str = "php";

/// The package's manifest, the subject: a revision without it has no API.
const COMPOSER_JSON: &str = "composer.json";

/// The built-in's program, which composes `GitHubNext\Projections\PhpApi\PublicApi::defaults`. Interim, as the bridge
/// that runs it is (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["php-api"],
    schema: SCHEMA,
    validate,
};

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "PHP public API",
        description: "A Composer package's public namespaces, classes, interfaces, traits, enums, functions and constants, parsed without running its code",
        schema: SCHEMA,
        renderer: "api",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "root": "The package's directory, holding composer.json, relative to the repository; default the root",
            "namespaces": "Namespaces to read (`Acme\\\\Ledger`), each with the namespaces inside it; default every namespace the package autoloads"
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["composer.json", "**/composer.json"],
    }
}

/// Parsing runs nothing of the repository's: PHP runs only the built-in's own program, which reads the source as text.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;
    under_input(inputs, "root", &[COMPOSER_JSON, "**/*.php"])
}

/// The programs this extractor runs, which `projections doctor` and `explore` check are installed: the machine's PHP,
/// which runs its program.
pub fn programs(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    vec![projections_extractor_sdk::Program::fixed(
        PHP,
        "install PHP 8.3 or newer (https://www.php.net/downloads) on PATH, outside the repository, which runs the built-in's program; only its built-in extensions are used",
    )]
}

/// The default composition of the `githubnext/projections-php-api` library's stages, run by its program; a revision
/// without the package's manifest is absent here, as the library finds it, so it needs no PHP.
pub fn collect(cx: &Context) -> Result<Value> {
    if without_manifest(cx)? {
        return Ok(extraction(SCHEMA, vec![], vec![], Some(json!({"ecosystem": ECOSYSTEM}))));
    }
    projections_extractor_php_runtime::run(cx, &PROGRAM)
}

/// Whether the revision lacks the manifest the library reads, given valid inputs. Any input the library refuses is the
/// program's to say, as the library checks every input before it reads the manifest.
fn without_manifest(cx: &Context) -> Result<bool> {
    let inputs = &cx.definition()["inputs"];
    let valid = |name: &str| inputs.get(name).is_none_or(|value| text(value, name).is_ok());
    let namespaces = match inputs.get("namespaces") {
        None => true,
        Some(Value::Array(namespaces)) => namespaces
            .iter()
            .all(|namespace| text(namespace, "namespaces").is_ok_and(is_namespace)),
        Some(_) => false,
    };
    if !namespaces || !valid("root") {
        return Ok(false);
    }
    let root = inputs.get("root").and_then(Value::as_str).unwrap_or(".");
    let Ok(root) = repository_path(root) else {
        return Ok(false);
    };
    let manifest = if root.is_empty() {
        COMPOSER_JSON.to_owned()
    } else {
        format!("{root}/{COMPOSER_JSON}")
    };
    // The subject, as the library checks it. When it exists, the program reads it and says the extraction is present.
    Ok(!cx.subject_exists(&manifest)?)
}

/// Whether `namespace` names a PHP namespace (`Acme\Ledger`), as the library's `Options::checkNamespaces` requires:
/// once its outer backslashes are trimmed, nonempty, and each part a PHP identifier.
fn is_namespace(namespace: &str) -> bool {
    let trimmed = namespace.trim_matches('\\');
    !trimmed.is_empty() && trimmed.split('\\').all(is_identifier)
}

/// Whether `name` is a PHP identifier, as the library's `Options::isIdentifier` reads one: a letter or underscore, then
/// letters, digits and underscores, by Unicode's `Alphabetic` and numeric classes.
fn is_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|first| first.is_alphabetic() || first == '_')
        && chars.all(|next| next.is_alphabetic() || next.is_numeric() || next == '_')
}

/// That every declaration has its signature, as `api/v0` requires.
fn validate(value: &Value) -> Result<()> {
    let entities = value["entities"].as_array().into_iter().flatten();
    anyhow::ensure!(
        entities.into_iter().all(|entity| entity["data"]["signature"].is_string()),
        "Every PHP API declaration must have `data.signature`"
    );
    Ok(())
}
