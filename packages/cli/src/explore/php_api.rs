//! `php-public-api` proposals: one for each PHP library the repository holds. A `composer.json` describes a library
//! when its `autoload` ships PHP files and it isn't an application, by the extractor's own rules
//! ([`composer::classify`]): `type: project`, or a Laravel application's `artisan` beside an untyped manifest, is an
//! application, listed as not proposed with the reason, since nothing installs its classes to call them. A manifest
//! with no `autoload` (one that only configures tools, or a metapackage) is passed over.
//!
//! The root package's proposal is the extractor's own (`php-public-api`, reading the root); each library below the
//! root gets one with `inputs.root`, at most
//! [`LIBRARIES_PROPOSED_AT_MOST`](super::constants::LIBRARIES_PROPOSED_AT_MOST), those most likely published first
//! ([`rank`]), the rest listed as not proposed with where they ranked. A package whose sources an outer library already
//! reads (a framework's split packages, `src/Illuminate/Support/composer.json`) is already part of its API, so it isn't
//! proposed again; the library's reason counts them. Each proposal says why it is a library in `basis.reason`.

use projections_extractor_catalog::candidacy::php_public_api as composer;
use serde_json::{Value, json};
use std::path::Path;

use super::policies::{Outcome, Policy};
use super::{candidate, rank, slug};

pub(super) const EXTRACTOR: &str = "php-public-api";

/// Proposed per published library ([`candidates`]).
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).propose(|scan, matched| {
    let found = candidates(scan.root, scan.descriptor, &matched, scan.listing.files, scan.authored);
    Outcome::or_template(found, matched)
})];

const MANIFEST: &str = "composer.json";

/// A library `candidates` found: the pattern that matched its `composer.json`, the file, its directory and manifest,
/// the sources its extraction reads (in path order) and how many packages inside them it covers.
struct Found<'a> {
    pattern: &'a str,
    file: &'a String,
    directory: &'a str,
    manifest: Value,
    sources: Vec<String>,
    covered: usize,
}

impl Found<'_> {
    /// Its proposal, adopted by the authored definition with its ID or reading its directory.
    fn propose(&self, descriptor: &Value, authored: &[&Value]) -> Value {
        let Self {
            pattern,
            file,
            directory,
            manifest,
            sources,
            covered,
        } = self;
        let id = id_for(directory);
        let roots = composer::source_roots(manifest, directory);
        let mut definition = descriptor["template"].clone();
        definition["id"] = json!(id);
        if !directory.is_empty() {
            definition["title"] = json!(format!("{}: {directory}", descriptor["title"].as_str().unwrap_or(EXTRACTOR)));
            definition["inputs"] = json!({"root": directory});
        }
        let adopted = authored
            .iter()
            .find(|item| {
                item["id"] == id.as_str()
                    || (item["extractor"] == EXTRACTOR && item["inputs"]["root"].as_str().unwrap_or_default() == *directory)
            })
            .and_then(|item| item["id"].as_str());
        let mut reason = library_reason(file, manifest, &roots, sources.len());
        if *covered > 0 {
            let packages = if *covered == 1 { "package" } else { "packages" };
            reason = format!("{reason}, including the {covered} {packages} inside them");
        }
        let basis = json!({
            "pattern": pattern, "count": 1, "examples": [file], "file": file, "project": directory, "reason": reason,
        });
        candidate(descriptor, &id, basis, adopted, definition)
    }
}

/// The proposals for the detected `composer.json` files `matched` (pattern, file) of the project at `root`, whose
/// `files` hold its sources; `None` for another extractor.
pub(super) fn candidates(
    root: &Path,
    descriptor: &Value,
    matched: &[(&str, &String)],
    files: &[String],
    authored: &[&Value],
) -> Option<Vec<Value>> {
    if descriptor["id"] != EXTRACTOR {
        return None;
    }
    let project = crate::project::directory(root);
    let mut manifests: Vec<(&str, &String)> = matched
        .iter()
        .filter(|(_, file)| file.as_str() == MANIFEST || file.ends_with(&format!("/{MANIFEST}")))
        .copied()
        .collect();
    // The root first, then outer packages before the packages inside them, then by path.
    manifests.sort_by_key(|(_, file)| (file.matches('/').count(), file.to_string()));
    let mut found = Vec::new();
    let mut libraries: Vec<Found> = Vec::new();
    for (pattern, file) in manifests {
        let directory = file.strip_suffix(MANIFEST).unwrap_or_default().trim_end_matches('/');
        let text = std::fs::read_to_string(project.join(file)).ok();
        let sources = match composer::classify(text.as_deref(), directory, files) {
            composer::Package::Nothing => continue,
            composer::Package::Application(why) => {
                found.push(not_proposed(&id_for(directory), directory, &application_reason(file, &why)));
                continue;
            }
            composer::Package::Library(sources) => sources,
        };
        // A library inside another is covered when the outer one's extraction reads every source it ships, not merely
        // when it is under one of its autoload roots: an outer library may exclude it (`exclude-from-classmap`).
        let covered = |outer: &&mut Found| {
            !directory.is_empty() && !sources.is_empty() && sources.iter().all(|source| outer.sources.binary_search(&source.path).is_ok())
        };
        if let Some(outer) = libraries.iter_mut().find(covered) {
            outer.covered += 1;
            continue;
        }
        let manifest = text.as_deref().and_then(|text| composer::manifest(text).ok()).unwrap_or_default();
        let sources = sources.into_iter().map(|source| source.path).collect();
        libraries.push(Found {
            pattern,
            file,
            directory,
            manifest,
            sources,
            covered: 0,
        });
    }
    let (root, nested): (Vec<Found>, Vec<Found>) = libraries.into_iter().partition(|library| library.directory.is_empty());
    found.splice(0..0, root.iter().map(|library| library.propose(descriptor, authored)));
    let ranked: Vec<rank::Project> = nested
        .iter()
        .map(|library| rank::Project {
            directory: library.directory,
            name: name(&library.manifest),
            size: rank::Size::SourceFiles(library.sources.len()),
            input: library.directory,
        })
        .collect();
    for (index, past_the_cap) in rank::capped(&ranked, &rank::LIBRARIES) {
        let library = &nested[index];
        match past_the_cap {
            None => found.push(library.propose(descriptor, authored)),
            Some(reason) => found.push(not_proposed(&id_for(library.directory), library.directory, &reason)),
        }
    }
    Some(found)
}

/// The package name a Composer `manifest` declares (`vendor/package`), if any.
fn name(manifest: &Value) -> Option<String> {
    let name = manifest["name"].as_str()?.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

fn id_for(directory: &str) -> String {
    if directory.is_empty() {
        EXTRACTOR.to_owned()
    } else {
        format!("{EXTRACTOR}-{}", slug(directory))
    }
}

/// Why a package is proposed: what makes it a library.
fn library_reason(file: &str, manifest: &Value, roots: &[String], count: usize) -> String {
    let declared = if manifest["type"] == "library" {
        " declares \"type\": \"library\" and"
    } else {
        ""
    };
    let roots: Vec<&str> = roots.iter().map(|root| if root.is_empty() { "." } else { root.as_str() }).collect();
    let files = if count == 1 { "file" } else { "files" };
    format!(
        "a library: {file}{declared} autoloads {count} PHP {files} from {}",
        roots.join(", ")
    )
}

/// Why a package with an `autoload` isn't proposed.
fn application_reason(file: &str, why: &str) -> String {
    format!(
        "an application, not a library: {file} {why}, so nothing installs its classes to call; define php-public-api with inputs.root to read it anyway"
    )
}

/// A package found but not proposed, marked for explore to list apart ([`super::not_proposed::MARK`]).
fn not_proposed(id: &str, directory: &str, reason: &str) -> Value {
    json!({super::not_proposed::MARK: true, "projection": id, "extractor": EXTRACTOR, "project": directory, "reason": reason})
}

#[cfg(test)]
mod tests {
    use super::super::constants::LIBRARIES_PROPOSED_AT_MOST;
    use super::*;

    fn descriptor() -> Value {
        crate::extractors::catalog()["extractors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == EXTRACTOR)
            .unwrap()
            .clone()
    }

    fn explored(files: &[(&str, &str)], authored: &[&Value]) -> Vec<Value> {
        let root = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let mut listed: Vec<String> = files.iter().map(|(path, _)| (*path).to_owned()).collect();
        listed.sort();
        let matched: Vec<(&str, &String)> = listed
            .iter()
            .filter(|file| file.ends_with(MANIFEST))
            .map(|file| ("**/composer.json", file))
            .collect();
        candidates(root.path(), &descriptor(), &matched, &listed, authored).unwrap()
    }

    const LIBRARY: &str = r#"{"name": "acme/ledger", "type": "library", "autoload": {"psr-4": {"Acme\\Ledger\\": "src/"}}}"#;

    #[test]
    fn a_library_is_proposed_saying_why_and_an_application_is_not() {
        let found = explored(
            &[
                ("composer.json", LIBRARY),
                ("src/Ledger.php", "<?php"),
                (
                    "apps/shop/composer.json",
                    r#"{"type": "project", "autoload": {"psr-4": {"App\\": "app/"}}}"#,
                ),
                ("apps/shop/app/Models/User.php", "<?php"),
                ("apps/admin/composer.json", r#"{"autoload": {"psr-4": {"App\\": "app/"}}}"#),
                ("apps/admin/artisan", ""),
                ("apps/admin/app/Http/Kernel.php", "<?php"),
                ("tools/composer.json", r#"{"require-dev": {"phpstan/phpstan": "^2"}}"#),
            ],
            &[],
        );
        assert_eq!(found.len(), 3, "{found:?}");
        assert_eq!(found[0]["id"], EXTRACTOR);
        assert_eq!(found[0]["definition"].get("inputs"), None);
        assert_eq!(found[0]["requiresTrust"], false);
        assert_eq!(
            found[0]["basis"]["reason"],
            "a library: composer.json declares \"type\": \"library\" and autoloads 1 PHP file from src"
        );
        let not_proposed: Vec<(&Value, &str)> = found[1..]
            .iter()
            .map(|item| (&item["project"], item["reason"].as_str().unwrap()))
            .collect();
        assert_eq!(not_proposed[0].0, "apps/admin");
        assert!(
            not_proposed[0].1.contains("has a Laravel application's apps/admin/artisan"),
            "{}",
            not_proposed[0].1
        );
        assert_eq!(not_proposed[1].0, "apps/shop");
        assert!(
            not_proposed[1].1.contains("declares \"type\": \"project\""),
            "{}",
            not_proposed[1].1
        );
    }

    #[test]
    fn a_monorepos_packages_are_proposed_with_their_root_and_split_packages_are_not() {
        let adopted = json!({"id": "billing-api", "extractor": EXTRACTOR, "inputs": {"root": "packages/billing"}});
        let found = explored(
            &[
                ("composer.json", r#"{"require-dev": {"phpunit/phpunit": "^11"}}"#),
                ("packages/billing/composer.json", LIBRARY),
                ("packages/billing/src/Invoice.php", "<?php"),
                (
                    "packages/framework/composer.json",
                    r#"{"autoload": {"psr-4": {"Acme\\": "src/Acme/"}}}"#,
                ),
                (
                    "packages/framework/src/Acme/Support/composer.json",
                    r#"{"autoload": {"psr-4": {"Acme\\Support\\": ""}}}"#,
                ),
                ("packages/framework/src/Acme/Support/Str.php", "<?php"),
            ],
            &[&adopted],
        );
        let summary: Vec<(&str, &Value, &Value)> = found
            .iter()
            .map(|c| (c["id"].as_str().unwrap(), &c["definition"]["inputs"]["root"], &c["adopted"]))
            .collect();
        assert_eq!(
            summary,
            [
                ("php-public-api-packages-billing", &json!("packages/billing"), &json!("billing-api")),
                ("php-public-api-packages-framework", &json!("packages/framework"), &Value::Null),
            ]
        );
        assert_eq!(found[0]["definition"]["title"], "PHP public API: packages/billing");
        assert_eq!(
            found[1]["basis"]["reason"],
            "a library: packages/framework/composer.json autoloads 1 PHP file from packages/framework/src/Acme, including the 1 package inside them"
        );
    }

    #[test]
    fn a_library_inside_another_that_excludes_it_is_proposed() {
        let found = explored(
            &[
                (
                    "composer.json",
                    r#"{"autoload": {"classmap": ["src/"], "exclude-from-classmap": ["src/Separate/"]}}"#,
                ),
                ("src/Core.php", "<?php"),
                ("src/Separate/composer.json", r#"{"autoload": {"psr-4": {"Acme\\Separate\\": ""}}}"#),
                ("src/Separate/Tool.php", "<?php"),
            ],
            &[],
        );
        let ids: Vec<&str> = found.iter().map(|c| c["id"].as_str().unwrap()).collect();
        assert_eq!(ids, [EXTRACTOR, "php-public-api-src-separate"]);
        assert!(!found[0]["basis"]["reason"].as_str().unwrap().contains("inside them"), "{found:?}");
    }

    #[test]
    fn libraries_past_the_cap_are_listed_as_not_proposed() {
        let names: Vec<String> = (0..=LIBRARIES_PROPOSED_AT_MOST).map(|index| format!("plugin{index}")).collect();
        let manifests: Vec<String> = names.iter().map(|name| format!("packages/{name}/composer.json")).collect();
        let sources: Vec<String> = names.iter().map(|name| format!("packages/{name}/src/Plugin.php")).collect();
        let mut files: Vec<(&str, &str)> = manifests.iter().map(|path| (path.as_str(), LIBRARY)).collect();
        files.extend(sources.iter().map(|path| (path.as_str(), "<?php")));
        let found = explored(&files, &[]);
        let proposed = found.iter().filter(|c| c[super::super::not_proposed::MARK] != true).count();
        assert_eq!(proposed, LIBRARIES_PROPOSED_AT_MOST);
        assert!(found.last().unwrap()["reason"].as_str().unwrap().contains("inputs.root"));
    }

    #[test]
    fn the_published_library_is_proposed_before_docs_snippets() {
        // A docs site's snippet packages, unnamed and as deep, sort before the published SDK, and fill the cap.
        const SNIPPET: &str = r#"{"autoload": {"psr-4": {"Snippet\\": "src/"}}}"#;
        let mut owned: Vec<(String, &str)> = (0..LIBRARIES_PROPOSED_AT_MOST)
            .flat_map(|index| {
                [
                    (format!("docs/s{index}/composer.json"), SNIPPET),
                    (format!("docs/s{index}/src/Snippet.php"), "<?php"),
                ]
            })
            .collect();
        owned.push(("sdk/php/composer.json".to_owned(), LIBRARY));
        owned.push(("sdk/php/src/Client.php".to_owned(), "<?php"));
        let files: Vec<(&str, &str)> = owned.iter().map(|(path, text)| (path.as_str(), *text)).collect();
        let found = explored(&files, &[]);
        assert_eq!(found[0]["definition"]["inputs"]["root"], "sdk/php", "{found:?}");
        let left: Vec<&Value> = found.iter().filter(|c| c[super::super::not_proposed::MARK] == true).collect();
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(left[0]["project"], "docs/s7");
        assert!(
            left[0]["reason"]
                .as_str()
                .unwrap()
                .contains("ranked 9 of 9 (under docs/, its manifest names no package, 2 directories deep, 1 source file)"),
            "{left:?}"
        );
    }
}
