//! Bounded Prisma discovery reads and schema file selection.

use serde_json::Value;
use std::path::Path;

/// The schema paths `package.json` files name (`"prisma": {"schema": "…"}`), project-relative: relative to the
/// manifest, which may lead up out of its folder, though not out of the project.
pub(super) fn named(project: &Path, files: &[String]) -> Vec<String> {
    files
        .iter()
        .filter(|file| *file == "package.json" || file.ends_with("/package.json"))
        .filter_map(|manifest| {
            let text = crate::explore::files::whole(project, manifest, crate::explore::constants::MAX_PRISMA_DISCOVERY_FILE_BYTES)?;
            let value: Value = serde_json::from_str(projections_extractor_sdk::without_bom(&text)).ok()?;
            let schema = value["prisma"]["schema"].as_str()?;
            let directory = manifest.strip_suffix("package.json")?.trim_end_matches('/');
            projections_extractor_sdk::project_path(directory, schema)
                .ok()
                .filter(|path| !path.is_empty())
        })
        .collect()
}

/// The `.prisma` files in `folder` (project-relative) and below, as the working tree has them; dependencies'
/// `node_modules` aside.
pub(super) fn prisma_files(project: &Path, folder: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut pending = vec![folder.to_owned()];
    while let Some(directory) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(project.join(&directory)) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = format!("{directory}/{name}");
            match entry.file_type() {
                Ok(kind) if kind.is_dir() && name != "node_modules" && name != ".git" => pending.push(path),
                Ok(_) if name.ends_with(".prisma") => found.push(path),
                _ => (),
            }
        }
    }
    found
}

/// Whether Prisma schema source declares a `datasource` block (`datasource db {`), outside comments: not a model's
/// field named `datasource`.
pub(super) fn declares_datasource(source: &str) -> bool {
    source.trim_start_matches('\u{feff}').lines().any(|line| {
        let line = line.split("//").next().unwrap_or_default().trim();
        let mut words = line.split_whitespace();
        words.next() == Some("datasource")
            && words.next().is_some_and(|name| {
                let name = name.trim_end_matches('{');
                !name.is_empty() && name.chars().all(|character| character.is_ascii_alphanumeric() || character == '_')
            })
            && line.ends_with('{')
    })
}
