//! `jpa-schema` proposals need entities: its detection patterns match every Java
//! and Kotlin file, so a candidate keeps only the files the extractor discovers
//! (outside test source sets) that declare a JPA `@Entity` class (of
//! `javax.persistence` or `jakarta.persistence`), as the extractor reads them. A
//! Spring Boot project, by its build or a `@SpringBootApplication` class, is
//! proposed with Spring Boot's physical names (`inputs.naming: "spring-boot"`)
//! unless its configuration sets a physical naming strategy other than Spring
//! Boot's snake_case one.

mod settings;

use super::policies::{Policy, configuration};
use super::steps::Toolchain;
use serde_json::{Value, json};
use settings::Physical;
use std::path::Path;

const EXTRACTOR: &str = "jpa-schema";

/// Proposed only where a source declares an entity, naming the project's naming strategy.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .detect(|scan, matched| entities(scan.id, scan.root, matched))
    .prepare(|definition, scan, _, _| configuration(prepare(definition, scan.id, scan.root, scan.listing.files)))
    .toolchain(Toolchain::Java)];

/// The largest source read, as the extractor reads at most.
const MAX_SOURCE: u64 = 32 * 1024 * 1024;

/// A whole source file, as the extractor parses it: a regular file (never a
/// symbolic link, FIFO or device, which could block, nor reached through a
/// link) of at most [`MAX_SOURCE`] bytes. A prefix of a larger one wouldn't
/// parse.
fn source(project: &Path, file: &str) -> Option<String> {
    let bytes = super::files::bytes(project, file, MAX_SOURCE)?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The files of `matched` that declare a JPA entity when `extractor` is
/// `jpa-schema`, else `matched` unchanged.
pub(super) fn entities<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    if extractor != EXTRACTOR {
        return matched;
    }
    let project = crate::project::directory(root);
    matched
        .into_iter()
        .filter(|(_, file)| projections_extractor_catalog::jpa_discovers(file))
        .filter(|(_, file)| source(&project, file).is_some_and(|text| projections_extractor_catalog::declares_jpa_entity(file, &text)))
        .collect()
}

/// The physical naming strategy the project's Spring configuration files
/// (`application.properties`, `application-dev.yml`) set, any one that isn't
/// snake_case winning.
fn configured(project: &Path, files: &[String]) -> Physical {
    files
        .iter()
        .filter(|file| {
            let name = file.rsplit('/').next().unwrap_or(file);
            name.starts_with("application") && [".properties", ".yml", ".yaml"].iter().any(|extension| name.ends_with(extension))
        })
        .filter_map(|file| Some(settings::physical(file, &super::files::read(project, file)?)))
        .max()
        .unwrap_or(Physical::Unset)
}

/// Whether the project uses Spring Boot: by its build files, or else by a `@SpringBootApplication` class.
fn spring_boot(root: &Path, files: &[String]) -> bool {
    super::spring::uses_spring_boot(root, files, &[]) || {
        let applications = super::spring::applications("spring-di", root, files, Vec::new());
        super::spring::uses_spring_boot(root, files, &applications)
    }
}

/// Prepares a `jpa-schema` proposal: Spring Boot's physical names for a Spring Boot project.
pub(super) fn prepare(definition: &mut Value, extractor: &str, root: &Path, files: &[String]) -> Vec<Value> {
    if extractor == EXTRACTOR && configured(&crate::project::directory(root), files) != Physical::Other && spring_boot(root, files) {
        definition["inputs"]["naming"] = json!("spring-boot");
    }
    Vec::new()
}

#[cfg(test)]
mod tests;
