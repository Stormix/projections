//! Discovering and validating the projection definitions a revision holds.

use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{Runner, definition_directories, revision::Revision};
use crate::{artifact, extractors, layout};

impl Runner {
    pub(super) fn definitions(&self, revision: &Revision) -> Result<Vec<Value>> {
        Ok(self.scan(revision)?.0)
    }

    /// The valid definitions in a revision's definition directories (or the
    /// built-in defaults when it has no definition files), and each definition
    /// file that isn't valid, with its diagnostics: one invalid file never hides
    /// the others.
    fn scan(&self, revision: &Revision) -> Result<(Vec<Value>, Vec<Value>)> {
        let mut definitions = BTreeMap::new();
        let mut invalid = Vec::new();
        // Where each valid definition came from, to tell a projection defined in both layouts.
        let mut sources: BTreeMap<String, layout::DefinitionFile> = BTreeMap::new();
        let mut flat = Vec::new();
        let mut files = Vec::new();
        for relative in definition_directories() {
            // A symlinked definition directory, or parent of one, is refused.
            let mut parent = String::new();
            for component in relative.split('/') {
                if !parent.is_empty() {
                    parent.push('/');
                }
                parent.push_str(component);
                ensure!(
                    !revision.entries.contains_key(&parent),
                    "Definition path must be a regular directory"
                );
            }
            files.extend(
                layout::definition_files(&relative, &revision.files)
                    .into_iter()
                    .map(|file| (relative.clone(), file)),
            );
        }
        // Folders first, so a flat file that repeats a folder's projection is the one reported.
        files.sort_by_key(|(_, file)| file.layout);
        let names: Vec<String> = files.iter().map(|(_, file)| file.path.clone()).collect();
        let contents = self.read_files(revision, &names, 1024 * 1024)?;
        for ((relative, file), raw) in files.into_iter().zip(contents) {
            let path = PathBuf::from(&file.path);
            let text = String::from_utf8_lossy(&raw).into_owned();
            let parsed = artifact::parse(&text);
            let checked = parsed
                .as_ref()
                .map_err(|error| anyhow!("{error:#}"))
                // A newer Projections' definition says so, rather than failing on what this one doesn't know.
                .and_then(|value| crate::newer::readable_definition(&file.path, value))
                .and_then(|value| match package_file(&path, value) {
                    Some(what) => bail!(
                        "This looks like {what}, not a projection definition: every .json file directly in a definition directory is a definition. Move it, with the extractor's code it belongs to, into a subfolder such as {relative}/<projection>/"
                    ),
                    None => artifact::validate_definition(value),
                })
                .and_then(|definition| {
                    crate::project::check(&definition)?;
                    let id = definition["id"].as_str().context("Missing projection ID")?.to_owned();
                    if let Some(folder) = &file.folder {
                        ensure!(
                            &id == folder,
                            "{} defines projection {id}, but a projection's folder is named after its ID: rename the folder to {id}, or the ID to {folder}",
                            file.path
                        );
                    }
                    if let Some(other) = sources.get(&id)
                        && other.layout != file.layout
                    {
                        bail!(
                            "Projection {id} is defined in both layouts: {} and the deprecated flat {}. Keep {}, and delete {} or move what it holds into the folder",
                            other.path,
                            file.path,
                            other.path,
                            file.path
                        );
                    }
                    ensure!(
                        !definitions.contains_key(&id),
                        "Duplicate projection {id}: another definition file defines it"
                    );
                    Ok((id, definition))
                });
            match checked {
                Ok((id, definition)) => {
                    if file.layout == layout::Layout::Flat {
                        flat.push((file.path.clone(), layout::folder_definition(&relative, &id)));
                    }
                    sources.insert(id.clone(), file);
                    definitions.insert(id, definition);
                }
                Err(error) => {
                    let id = file
                        .folder
                        .clone()
                        .or_else(|| parsed.ok().and_then(|value| value["id"].as_str().map(str::to_owned)))
                        .or_else(|| path.file_stem().map(|stem| stem.to_string_lossy().into_owned()));
                    // A projection defined in both layouts is defined by neither.
                    if let Some(id) = &id
                        && sources.get(id).is_some_and(|other| other.layout != file.layout)
                    {
                        definitions.remove(id);
                    }
                    invalid.push(invalid_definition(&file.path, &text, id, &error));
                }
            }
        }
        // A later layout's definitions are listed as ones this CLI can't read, so a repository that uses a newer
        // Projections says to upgrade rather than defining nothing. One with the same ID in a layout this CLI reads
        // (a flat file, another definition directory) doesn't stand in for it: the projection is defined by neither.
        let newer = crate::newer::layout_definitions(&revision.files);
        definitions.retain(|id, _| !crate::newer::defines(&newer, id));
        invalid.extend(
            newer
                .into_iter()
                .map(|(path, folder, message)| invalid_definition(&path, "", Some(folder), &anyhow!(message))),
        );
        layout::warn_flat(&self.repo, &flat);
        // A trial never stands in for a definition file, valid or not (see `require_definition_file_valid`).
        for trial in self.trials.iter() {
            let id = trial["id"].as_str().unwrap_or_default().to_owned();
            if invalid.iter().any(|failure| failure["id"] == id.as_str()) {
                continue;
            }
            definitions.entry(id).or_insert_with(|| trial.clone());
        }
        // A repository whose definition files are all invalid defines projections
        // (broken ones), so the defaults don't stand in for them.
        Ok(if definitions.is_empty() && !invalid.is_empty() {
            (Vec::new(), invalid)
        } else if definitions.is_empty() {
            crate::newer::warn_unrecognized(&self.repo, &revision.files);
            // The workspace-dependencies default fails without a root package.json,
            // so it only applies to revisions that have one.
            let manifest = revision.is_regular(&crate::project::path("package.json"));
            let defaults = extractors::default_definitions()
                .into_iter()
                .filter(|definition| manifest || definition["extractor"] != "workspace-dependencies")
                .collect();
            (defaults, invalid)
        } else {
            (definitions.into_values().collect(), invalid)
        })
    }

    /// The valid definitions at a revision and its invalid definition files
    /// (see `scan`).
    pub fn discover_all(&self, reference: &str) -> Result<(Vec<Value>, Vec<Value>)> {
        let revision = self.capture_paths(reference, Some(&definition_paths()))?;
        self.scan(&revision)
    }

    /// The definitions at a revision, reading only the definition directories.
    pub fn discover(&self, reference: &str) -> Result<Vec<Value>> {
        let revision = self.capture_paths(reference, Some(&definition_paths()))?;
        self.definitions(&revision)
    }

    /// The validated definitions at a revision, with their execution policy,
    /// without running anything.
    pub fn list(&self, reference: &str) -> Result<Value> {
        let revision = self.capture_paths(reference, Some(&definition_paths()))?;
        let (definitions, invalid) = self.scan(&revision)?;
        // Without a definition file (or a trial) in the revision, what it lists are the built-in defaults.
        let defined = !self.trials.is_empty()
            || definition_directories()
                .iter()
                .any(|directory| !layout::definition_files(directory, &revision.files).is_empty());
        let source = if defined { "defined" } else { "default" };
        let projections = definitions
            .into_iter()
            .map(|definition| {
                let mut item = json!({"id": definition["id"],
                    "title": definition.get("title").unwrap_or(&definition["id"]),
                    "renderer": definition["renderer"], "source": source});
                for (key, value) in Self::policy(&definition).as_object().context("Invalid policy")? {
                    item[key] = value.clone();
                }
                item["definition"] = definition;
                Ok(item)
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(json!({"format": "projections.list", "version": 0,
            "revision": revision.repository, "projections": projections, "invalid": invalid}))
    }

    /// **A definition file in the working tree is what `-p ID` names.** When the
    /// working tree has a definition file for projection `id`, no built-in
    /// default, `projections explore` candidate or other revision's definition
    /// stands in for it, and when that file isn't valid, naming `id` is an
    /// [`InvalidDefinition`] error, reported before anything is extracted.
    /// Commands that take `-p` check this first, so a definition being edited
    /// never silently falls back to a built-in extractor's default inputs (which
    /// may read far more than the definition does). A bare repository has no
    /// working tree, so nothing to check.
    pub fn require_definition_file_valid(&self, id: &str) -> Result<()> {
        if self.git_text(&self.repository_root()?, &["rev-parse", "--is-bare-repository"])? == "true" {
            return Ok(());
        }
        let (_, invalid) = self.discover_all(super::compare::WORKING_TREE)?;
        match invalid.into_iter().find(|failure| failure["id"] == id) {
            Some(failure) => Err(InvalidDefinition(failure).into()),
            None => Ok(()),
        }
    }

    pub(super) fn definition(&self, revision: &Revision, id: &str) -> Result<Value> {
        let (definitions, invalid) = self.scan(revision)?;
        if let Some(failure) = invalid.into_iter().find(|failure| failure["id"] == id) {
            return Err(InvalidDefinition(failure).into());
        }
        definitions
            .into_iter()
            .find(|definition| definition["id"] == id)
            .or_else(|| builtin_default(id))
            .ok_or_else(|| {
                let message = format!("Projection {id} is not defined in {}", revision.repository["ref"]);
                anyhow::Error::new(super::fallback::Undefined(message))
            })
    }

    /// Whether a revision defines projection `id`, validly or not; a built-in
    /// default always counts.
    pub(super) fn has_definition(&self, revision: &Revision, id: &str) -> bool {
        self.definition(revision, id).is_ok()
            || self
                .scan(revision)
                .is_ok_and(|(_, invalid)| invalid.iter().any(|failure| failure["id"] == id))
    }

    /// Whether a revision defines projection `id`, validly or not, as
    /// [`Self::has_definition`] says, but failing when its definitions can't
    /// be read rather than taking that for no definition.
    pub(super) fn defines(&self, revision: &Revision, id: &str) -> Result<bool> {
        let (definitions, invalid) = self.scan(revision)?;
        Ok(definitions.iter().chain(&invalid).any(|item| item["id"] == id) || builtin_default(id).is_some())
    }

    /// `sha256:` digest of the canonical definition, its project when it isn't
    /// the repository's root (its paths are relative to it, so a definition
    /// means something else in another project), and, in sorted order, the
    /// repository path and bytes of every file under its extractor's and
    /// comparator's declared sources (not its renderer's: see
    /// [`artifact::extraction_sources`]).
    pub(super) fn definition_digest(&self, definition: &Value, revision: &Revision) -> Result<String> {
        let mut files = BTreeSet::new();
        for source in artifact::extraction_sources(definition) {
            revision.require_materialized(&source, "Declared source")?;
            let before = files.len();
            for filename in &revision.files {
                if filename == &source || filename.starts_with(&format!("{source}/")) {
                    files.insert(filename.clone());
                }
            }
            ensure!(
                files.len() > before || revision.files.iter().any(|name| name == &source),
                "Declared source {source} does not exist in {}",
                revision.repository["ref"]
            );
        }
        let files: Vec<String> = files.into_iter().collect();
        let contents = self.read_entries(revision, &files)?;
        Self::digest_sources(
            definition,
            crate::project::prefix(),
            files.iter().map(String::as_str).zip(contents.iter().map(Vec::as_slice)),
        )
    }

    pub(super) fn digest_sources<'a>(
        definition: &Value,
        project: &str,
        sources: impl IntoIterator<Item = (&'a str, &'a [u8])>,
    ) -> Result<String> {
        let mut hasher = Sha256::new();
        hasher.update(
            projections_engine::canonical(&projections_engine::extraction_definition(definition))
                .map_err(|failure| anyhow!("Cannot canonicalize the definition: {}", failure[0]))?,
        );
        if !project.is_empty() {
            hasher.update(b"\0project\0");
            hasher.update(project.as_bytes());
        }
        for (filename, bytes) in sources {
            hasher.update(b"\0");
            hasher.update(filename.as_bytes());
            hasher.update(b"\0");
            hasher.update((bytes.len() as u64).to_be_bytes());
            hasher.update(bytes);
        }
        Ok(format!("sha256:{:x}", hasher.finalize()))
    }

    /// What using a definition requires, shared by `list` and the Inspector:
    /// `requiresTrust` when its extractor runs repository code,
    /// `rendererRequiresTrust` when it has a custom renderer, which is
    /// repository code too. Both read only the definition, so listing runs no
    /// Git per definition.
    pub fn policy(definition: &Value) -> Value {
        json!({
            "requiresTrust": extractors::requires_trust(definition),
            "rendererRequiresTrust": Self::renderer_requires_trust(definition),
        })
    }
}

/// The built-in default definition `id` (`workspace-dependencies`). A
/// repository that defines its own projections no longer lists it, but it
/// stays addressable by ID until a definition of its own uses that ID.
fn builtin_default(id: &str) -> Option<Value> {
    extractors::default_definitions()
        .into_iter()
        .find(|definition| definition["id"] == id)
}

/// The definition directories, plus the project's `package.json` that decides
/// whether the `workspace-dependencies` default applies.
pub(super) fn definition_paths() -> Vec<String> {
    definition_directories()
        .into_iter()
        .chain([crate::project::path("package.json")])
        .collect()
}

/// An invalid definition file: `{id, path, diagnostics}`, each diagnostic with
/// the offending field's pointer and location when it is known.
/// What a definition directory's file is when it is an npm package manifest or lockfile rather than a definition: by
/// its name, or, having no projection `id` or `extractor`, by a manifest's or lockfile's own fields.
fn package_file(path: &std::path::Path, value: &Value) -> Option<&'static str> {
    let name = path.file_name()?.to_str()?;
    // By its name always; by its fields only when it has none of a definition's.
    let definition = value.get("id").is_some() || value.get("extractor").is_some();
    if matches!(name, "package-lock.json" | "npm-shrinkwrap.json") || (!definition && value.get("lockfileVersion").is_some()) {
        return Some("an npm lockfile");
    }
    let fields = [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "scripts",
        "workspaces",
        "main",
        "exports",
    ];
    (name == "package.json" || (!definition && fields.iter().any(|field| value.get(*field).is_some()))).then_some("an npm package manifest")
}

fn invalid_definition(file: &str, text: &str, id: Option<String>, error: &anyhow::Error) -> Value {
    let pointer = artifact::error_pointer(error);
    let (line, column) = pointer
        .as_deref()
        .and_then(|pointer| artifact::locate(text, pointer))
        .unwrap_or((1, 1));
    let mut diagnostic = json!({"code": "INVALID_DEFINITION", "severity": "error",
        "message": format!("{error:#}"), "path": file,
        "location": {"path": file, "line": line, "column": column}});
    if let Some(pointer) = pointer {
        diagnostic["pointer"] = json!(pointer);
    }
    json!({"id": id, "path": file, "diagnostics": [diagnostic]})
}

/// A projection's definition file that isn't valid, as an error: its
/// `{id, path, diagnostics}` failure (see `invalid_definition`), which
/// [`crate::diagnostics::report`] reports as `INVALID_DEFINITION` with each
/// diagnostic's file, location and JSON pointer, as `projections check` does.
#[derive(Debug)]
pub struct InvalidDefinition(pub Value);

impl InvalidDefinition {
    pub fn id(&self) -> &str {
        self.0["id"].as_str().unwrap_or_default()
    }

    pub fn path(&self) -> &str {
        self.0["path"].as_str().unwrap_or_default()
    }

    pub fn diagnostics(&self) -> &Value {
        &self.0["diagnostics"]
    }
}

impl std::fmt::Display for InvalidDefinition {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&invalid_summary(&self.0))
    }
}

impl std::error::Error for InvalidDefinition {}

/// An invalid definition file as one line: `path:line:column: message`.
pub fn invalid_summary(failure: &Value) -> String {
    failure["diagnostics"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|diagnostic| {
            let location = &diagnostic["location"];
            format!(
                "{}:{}:{}: {}",
                location["path"].as_str().unwrap_or_default(),
                location["line"],
                location["column"],
                diagnostic["message"].as_str().unwrap_or_default()
            )
        })
        .collect::<Vec<_>>()
        .join("; ")
}
