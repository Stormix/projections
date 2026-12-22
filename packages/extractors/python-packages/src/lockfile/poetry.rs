//! `poetry.lock`, lock versions 1.x and 2.x: every locked package, its
//! dependencies (optional ones installed only for an extra) and its extras.
//! The project itself isn't locked: what it declares comes from `pyproject.toml`.

use super::{toml, unsupported};
use crate::model::{Dependency, Locked, Lockfile};
use crate::pyproject::poetry_dependency;
use crate::requirement::{self, normalize};
use anyhow::{Context as _, Result};
use projections_extractor_sdk::redaction::url_without_credentials;
use serde_json::Value;
use std::collections::BTreeMap;

pub fn parse(path: &str, text: &str) -> Result<Lockfile> {
    let document = toml(text, path)?;
    let version = &document["metadata"]["lock-version"];
    if !version.as_str().is_some_and(|v| v.starts_with("1.") || v.starts_with("2.")) {
        let problem = format!("unsupported poetry.lock lock-version {version}; expected 1.x or 2.x");
        return Err(unsupported("poetry", path, problem));
    }
    let mut lockfile = Lockfile {
        path: path.to_owned(),
        version: Some(version.clone()),
        ..Lockfile::default()
    };
    for package in document["package"].as_array().into_iter().flatten() {
        let label = package["name"].as_str().with_context(|| format!("{path}: a package has no name"))?;
        let version = package["version"]
            .as_str()
            .with_context(|| format!("{path}: package {label} has no version"))?;
        let mut dependencies = vec![];
        let mut optional: BTreeMap<String, Dependency> = BTreeMap::new();
        for (name, value) in package["dependencies"].as_object().into_iter().flatten() {
            let (dependency, is_optional) = poetry_dependency(name, value);
            if is_optional {
                optional.insert(dependency.name.clone(), dependency);
            } else {
                dependencies.push(dependency);
            }
        }
        let mut extras = BTreeMap::new();
        for (extra, requirements) in package["extras"].as_object().into_iter().flatten() {
            let mut list = vec![];
            for text in super::strings(requirements) {
                let Some(named) = requirement::parse(&text) else {
                    continue;
                };
                // The dependency table says what the extra's dependency requires; the extra only names it.
                list.push(optional.get(&named.name).cloned().unwrap_or(Dependency {
                    name: named.name,
                    version: None,
                    specifier: named.specifier,
                    extras: named.extras,
                    marker: named.marker,
                    source: None,
                    lockfile_source: None,
                }));
            }
            extras.insert(normalize(extra), list);
        }
        lockfile.packages.push(Locked {
            name: normalize(label),
            label: label.to_owned(),
            version: version.to_owned(),
            source: source(&package["source"]),
            lockfile_source: None,
            dependencies,
            extras,
            files: vec![],
        });
    }
    Ok(lockfile)
}

/// `[package.source]`: `git+<url>@<commit>` for Git, with the commit Poetry
/// locked so moving to another is a change, `<type> <url>` for a local
/// directory or file, else the URL of a legacy repository or archive. A URL
/// loses its credentials before the commit is added, so the commit is never
/// read as part of its authority.
fn source(source: &Value) -> Option<String> {
    let kind = source["type"].as_str()?;
    let url = url_without_credentials(source["url"].as_str().unwrap_or_default());
    Some(match (kind, source["resolved_reference"].as_str()) {
        ("git", Some(commit)) => format!("git+{url}@{commit}"),
        ("git", None) => format!("git+{url}"),
        ("directory" | "file", _) => format!("{kind} {url}"),
        _ => url.into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn a_git_source_loses_its_credentials_but_never_its_host() {
        let lock = |url: &str| {
            format!(
                "[[package]]\nname = \"tool\"\nversion = \"1.0.0\"\n\n[package.source]\ntype = \"git\"\nurl = \"{url}\"\nresolved_reference = \"0123abc\"\n\n[metadata]\nlock-version = \"2.0\"\n"
            )
        };
        for url in ["https://git.example.test", "https://canary-poetry@git.example.test"] {
            let lockfile = parse("poetry.lock", &lock(url)).unwrap();
            assert_eq!(
                lockfile.packages[0].source.as_deref(),
                Some("git+https://git.example.test@0123abc"),
                "{url}"
            );
        }
    }
}
