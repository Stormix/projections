//! `prisma-schema` proposals name the schema they read. Without `inputs.schema` the extractor merges every `.prisma`
//! file in the repository into one schema, so a monorepo with another, independent schema (an example app's, its own
//! `datasource`) fails on every revision. Each proposal reads one schema: a path a `package.json` names
//! (`"prisma": {"schema": …}`), else each file that declares a `datasource` with the `.prisma` files nearest it (in its
//! folder or below, unless another datasource is nearer). Several independent schemas are each proposed on their own.

use serde_json::{Value, json};
use std::path::Path;

use super::policies::{Outcome, Policy};
use super::{candidate, slug};
use files::{declares_datasource, named, prisma_files};

mod files;

pub(super) const EXTRACTOR: &str = "prisma-schema";

/// Proposed per independent schema ([`candidates`]).
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).propose(|scan, matched| {
    let found = candidates(scan.descriptor, scan.root, scan.listing.files, &matched, scan.authored);
    Outcome::or_template(found, matched)
})];

/// One schema: the detected `.prisma` files it holds, and its own folder when it is all of that folder's files.
#[derive(Debug, PartialEq)]
struct Schema {
    /// What the proposal names: a file, a folder, or (`None`) its files one by one.
    path: Option<String>,
    files: Vec<String>,
}

impl Schema {
    /// The `inputs` that read it, and only it.
    fn inputs(&self) -> Value {
        match &self.path {
            Some(path) => json!({"schema": path}),
            None => json!({"schemas": self.files}),
        }
    }

    /// The path naming it: its own, else its first file's folder.
    fn shown(&self) -> &str {
        self.path.as_deref().unwrap_or_else(|| directory(&self.files[0]))
    }
}

/// The proposals for the detected `.prisma` files `matched` (pattern, file; project-relative, as `files` are), one per
/// schema; `None` for another extractor, or to use the unscoped template when no schema or unsupported file is found.
pub(super) fn candidates(
    descriptor: &Value,
    root: &Path,
    files: &[String],
    matched: &[(&str, &String)],
    authored: &[&Value],
) -> Option<Vec<Value>> {
    if descriptor["id"] != EXTRACTOR {
        return None;
    }
    let project = crate::project::directory(root);
    let sources: std::collections::BTreeMap<&str, String> = matched
        .iter()
        .filter_map(|(_, file)| {
            super::files::whole(&project, file, super::constants::MAX_PRISMA_DISCOVERY_FILE_BYTES).map(|source| (file.as_str(), source))
        })
        .collect();
    let detected: Vec<&String> = matched
        .iter()
        .map(|(_, file)| *file)
        .filter(|file| sources.contains_key(file.as_str()))
        .collect();
    if detected.is_empty() {
        return Some(Vec::new());
    }
    let omitted = detected.len() != matched.len();
    let mut schemas = schemas(
        &detected,
        &named(&project, files),
        |file| sources.get(file).is_some_and(|source| declares_datasource(source)),
        |folder| prisma_files(&project, folder),
    );
    let is_prisma_8 = |file: &str| {
        sources
            .get(file)
            .is_some_and(|source| projections_extractor_catalog::candidacy::is_prisma_8(source))
    };
    if schemas.is_empty() {
        if !omitted && !detected.iter().any(|file| is_prisma_8(file)) {
            return None;
        }
        schemas.push(Schema {
            path: (detected.len() == 1).then(|| detected[0].clone()),
            files: detected.iter().map(|file| (*file).clone()).collect(),
        });
    }
    let pattern = matched.first().map_or("**/*.prisma", |(pattern, _)| *pattern);
    let several = schemas.len() > 1;
    let mut seen = std::collections::BTreeSet::new();
    let names: Vec<&str> = schemas.iter().map(|schema| name(directory(schema.shown()))).collect();
    Some(
        schemas
            .iter()
            .map(|schema| {
                // A folder name two schemas share is no name for either: those take their parent's too.
                let shared = names.iter().filter(|other| **other == name(directory(schema.shown()))).count() > 1;
                let id = if several {
                    id(schema.shown(), shared, &mut seen)
                } else {
                    EXTRACTOR.to_owned()
                };
                let supported: Vec<String> = schema.files.iter().filter(|file| !is_prisma_8(file)).cloned().collect();
                if supported.is_empty() {
                    return json!({
                        super::not_proposed::MARK: true,
                        "projection": id,
                        "extractor": EXTRACTOR,
                        "project": schema.shown(),
                        "reason": "Prisma 8 schemas are read from the contract.json the project commits, which explore doesn't propose yet: name the schema with inputs.schema",
                    });
                }
                let filtered;
                let schema = if omitted || supported.len() != schema.files.len() {
                    filtered = Schema {
                        path: (supported.len() == 1).then(|| supported[0].clone()),
                        files: supported,
                    };
                    &filtered
                } else {
                    schema
                };
                let mut definition = descriptor["template"].clone();
                definition["id"] = json!(id);
                if several {
                    definition["title"] = json!(format!("{}: {}", descriptor["title"].as_str().unwrap_or(EXTRACTOR), schema.shown()));
                }
                definition["inputs"] = schema.inputs();
                let adopted = super::named::adopted_among(authored, &id, EXTRACTOR, &definition["inputs"]);
                let basis = json!({
                    "pattern": pattern,
                    "count": schema.files.len(),
                    "examples": schema.files.iter().take(super::EXAMPLES).collect::<Vec<_>>(),
                    "file": schema.files[0],
                });
                candidate(descriptor, &id, basis, adopted.as_str(), definition)
            })
            .collect(),
    )
}

/// What a definition reads, as `prisma-schema` selects it: `inputs.schemas`, else `inputs.schema`, as sorted paths;
/// null when it reads every `.prisma` file.
pub(super) fn target(inputs: &Value) -> Value {
    let selected = match (inputs.get("schemas"), inputs.get("schema")) {
        (Some(Value::Array(several)), _) => several.iter().filter_map(Value::as_str).collect::<Vec<_>>(),
        (Some(Value::String(one)), _) | (None, Some(Value::String(one))) => vec![one.as_str()],
        _ => return Value::Null,
    };
    let mut selected: Vec<String> = selected
        .iter()
        .map(|path| path.trim_start_matches("./").trim_end_matches('/').to_owned())
        .collect();
    selected.sort();
    json!(selected)
}

/// The folder a schema path is: itself, or a schema file's.
fn directory(path: &str) -> &str {
    if path.ends_with(".prisma") {
        path.rsplit_once('/').map_or("", |(directory, _)| directory)
    } else {
        path
    }
}

/// A folder's own name.
fn name(directory: &str) -> &str {
    directory.rsplit('/').next().unwrap_or(directory)
}

/// `prisma-schema-<folder>`: the schema's folder, or its file's, by name (with its parent's when `shared`), else by
/// path, else numbered.
fn id(path: &str, shared: bool, seen: &mut std::collections::BTreeSet<String>) -> String {
    let directory = directory(path);
    let parent = directory
        .rsplit('/')
        .nth(1)
        .map(|parent| slug(&format!("{parent}-{}", name(directory))));
    let own = (!shared).then(|| slug(name(directory)));
    [own, parent, Some(slug(directory))]
        .into_iter()
        .flatten()
        .chain((2..).map(|number| format!("{}-{number}", slug(directory))))
        .map(|suffix| format!("{EXTRACTOR}-{suffix}"))
        .find(|id| seen.insert(id.clone()))
        .unwrap_or_default()
}

/// The schemas among `detected` `.prisma` files: each path a manifest names, then each file declaring a datasource
/// with the files nearest it: those in its folder or below whose nearest datasource it is. A repository with one
/// datasource keeps every other file with it, as the extractor read them all before. A schema of every file of its
/// folder (with no other schema's file inside) is named by the folder; one of a single file by the file; any other by
/// its files.
///
/// `in_folder` lists a folder's `.prisma` files as the extractor reads it, those explore leaves out (an example's,
/// a fixture's) too: a folder that holds one of those isn't this schema's alone.
fn schemas(
    detected: &[&String],
    named: &[String],
    declares: impl Fn(&str) -> bool,
    in_folder: impl Fn(&str) -> Vec<String>,
) -> Vec<Schema> {
    let under = |file: &str, folder: &str| folder.is_empty() || file.starts_with(&format!("{folder}/"));
    let mut found: Vec<Schema> = Vec::new();
    let mut claimed: std::collections::BTreeSet<&str> = std::collections::BTreeSet::new();
    for path in named {
        let files: Vec<&String> = detected
            .iter()
            .copied()
            .filter(|file| file.as_str() == path || under(file, path))
            .collect();
        if files.is_empty() || files.iter().any(|file| claimed.contains(file.as_str())) {
            continue;
        }
        claimed.extend(files.iter().map(|file| file.as_str()));
        let mut files: Vec<String> = files.into_iter().cloned().collect();
        files.sort();
        let whole = files.len() == 1 && files[0] == *path || {
            let mut all = in_folder(path);
            all.sort();
            all == files
        };
        found.push(Schema {
            path: if whole {
                Some(path.clone())
            } else {
                (files.len() == 1).then(|| files[0].clone())
            },
            files,
        });
    }
    let rest: Vec<&String> = detected.iter().copied().filter(|file| !claimed.contains(file.as_str())).collect();
    let datasources: Vec<&String> = rest.iter().copied().filter(|file| declares(file)).collect();
    // A file's datasource: the one whose folder holds it most nearly; the only one, when the repository has one.
    let owner = |file: &str| -> Option<&String> {
        if datasources.len() == 1 {
            return datasources.first().copied();
        }
        datasources
            .iter()
            .copied()
            .filter(|datasource| under(file, directory(datasource)))
            .max_by_key(|datasource| directory(datasource).len())
    };
    for datasource in &datasources {
        let mut files: Vec<String> = rest
            .iter()
            .filter(|file| *file == datasource || (!datasources.contains(file) && owner(file) == Some(*datasource)))
            .map(|file| (*file).clone())
            .collect();
        files.sort();
        let folder = directory(datasource);
        // Its folder names it only when the folder holds just its files: no other schema's, which reading the folder
        // would merge in again.
        let whole = !folder.is_empty() && files.iter().all(|file| under(file, folder)) && {
            let mut all = in_folder(folder);
            all.sort();
            all == files
        };
        let path = match files.len() {
            1 => Some((*datasource).clone()),
            _ if whole => Some(folder.to_owned()),
            _ => None,
        };
        found.push(Schema { path, files });
    }
    found.sort_by(|a, b| a.shown().cmp(b.shown()));
    found
}

#[cfg(test)]
mod tests;
