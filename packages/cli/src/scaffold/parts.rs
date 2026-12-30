//! The parts `init` adds to a projection's definition, each with the files it
//! scaffolds: an extractor, a renderer and a comparator.

use super::{
    COMPARATOR, COMPARATOR_TESTS, Extractor, RENDERER, Renderer, Report, detect_language, fill,
    package::{VENDOR_DIRECTORY, renderer_manifest},
    sources::command_sources,
};
use crate::extractors;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The projection one `init` run is building: its definition so far and the
/// files its parts need.
pub(super) struct Draft<'a> {
    pub root: &'a Path,
    pub id: &'a str,
    /// The projection's own directory, `<definition directory>/<id>`, repository-relative.
    pub component: String,
    /// The definition's project, relative to the repository's root: the paths
    /// the definition declares are relative to it.
    pub project: &'a str,
    /// Whether the definition exists already.
    pub existing: bool,
    /// The values templates are filled with.
    pub values: &'a [(&'a str, &'a str)],
    pub definition: Value,
    /// Files to create, relative to the repository root.
    pub files: Vec<(String, String)>,
    /// Files to copy, from the path given to one relative to the repository root.
    pub copies: Vec<(String, PathBuf)>,
}

impl Draft<'_> {
    /// A repository-relative path under the project, as the definition declares it.
    fn declared(&self, path: &str) -> String {
        match self.project {
            "" => path.to_owned(),
            project => path.strip_prefix(&format!("{project}/")).unwrap_or(path).to_owned(),
        }
    }

    pub fn extractor(&mut self, extractor: Extractor) -> Result<()> {
        self.drop_builtin_comparator();
        match extractor {
            Extractor::Builtin(builtin) => self.builtin_extractor(&builtin)?,
            Extractor::BuiltinWith(builtin, inputs) => {
                self.builtin_extractor(&builtin)?;
                if !self.definition["inputs"].is_object() {
                    self.definition["inputs"] = json!({});
                }
                for (name, value) in inputs {
                    self.definition["inputs"][name] = value;
                }
            }
            Extractor::Command(command) => {
                let own = self.declared(&self.component);
                let git = crate::runtime::Runner::new(self.root.to_path_buf(), false);
                // One of the revision's files or folders: what Git lists there, tracked or untracked and not ignored.
                let listed = |path: &str| {
                    git.git_text(
                        self.root,
                        &[
                            "--literal-pathspecs",
                            "ls-files",
                            "--cached",
                            "--others",
                            "--exclude-standard",
                            "--",
                            path,
                        ],
                    )
                    .is_ok_and(|listing| !listing.is_empty())
                };
                let sources = command_sources(&command, &crate::project::directory(self.root), &own, listed);
                self.definition["extractor"] = json!({"command": command});
                if !sources.is_empty() {
                    self.definition["extractor"]["sources"] = json!(sources);
                }
                replace_version_attributes(&mut self.definition, &Value::Null);
            }
            Extractor::Starter(language) => {
                let language = language.or_else(|| detect_language(&crate::project::directory(self.root))).context(
                    "Choose the extractor's language with --language node, python, java, go or swift. \
                     No package.json, pyproject.toml, requirements.txt, setup.py, Pipfile, pom.xml, build.gradle, build.gradle.kts, go.mod or Package.swift at the project's root says which toolchain this project uses; \
                     for another language, write the program and pass --command",
                )?;
                let program = format!("{}/{}", self.component, language.file());
                self.files.push((program.clone(), fill(language.template(), self.values)));
                for (companion, template) in language.companions() {
                    self.files
                        .push((format!("{}/{companion}", self.component), fill(template, self.values)));
                }
                let declared = self.declared(&program);
                // The starter only reads the revision's files, so it needs nothing the environment prepares.
                self.definition["extractor"] =
                    json!({"command": language.command(&declared), "access": "files", "sources": language.sources(&declared)});
                replace_version_attributes(&mut self.definition, &Value::Null);
                if let Some(execution) = language.execution() {
                    merge_execution(&mut self.definition["execution"], &execution);
                }
            }
        }
        Ok(())
    }

    /// A built-in extractor's template fields; an existing definition keeps its renderer.
    fn builtin_extractor(&mut self, builtin: &str) -> Result<()> {
        let template = extractors::catalog()["extractors"]
            .as_array()
            .context("Invalid extractor catalog")?
            .iter()
            .find(|descriptor| descriptor["id"] == builtin)
            .map(|descriptor| descriptor["template"].clone())
            .with_context(|| format!("Unknown extractor {builtin}; projections extractor list shows them"))?;
        for (key, value) in template.as_object().context("Invalid extractor template")? {
            if key == "execution" {
                merge_execution(&mut self.definition["execution"], value);
            } else if key != "id" && key != "title" && key != "presentation" && !self.keeps_own(key) {
                self.definition[key] = value.clone();
            }
        }
        replace_version_attributes(&mut self.definition, &template);
        Ok(())
    }

    /// A built-in comparator follows the extractor it was proposed with, since it reads one kind of data (the
    /// `api-compatibility` rules read `api/v0` contract facts): replacing the extractor drops it, and a built-in
    /// extractor's template names its own again. A comparator file or default comparator options are the
    /// repository's own, and stay.
    fn drop_builtin_comparator(&mut self) {
        if crate::artifact::definition_builtin(&self.definition).is_some()
            && let Some(fields) = self.definition.as_object_mut()
        {
            fields.remove("comparator");
        }
    }

    /// Whether an existing definition keeps its own `key` over a built-in extractor's template: its renderer, and the
    /// comparator it names (none is built-in by now: [`Self::drop_builtin_comparator`]).
    fn keeps_own(&self, key: &str) -> bool {
        self.existing && (key == "renderer" || (key == "comparator" && self.definition.get("comparator").is_some()))
    }

    /// A built-in renderer's name, or a custom renderer package named `name`.
    pub fn renderer(&mut self, renderer: Renderer, name: &str, checkout: Option<&Path>, report: &mut Report) -> Result<()> {
        match renderer {
            Renderer::Builtin(builtin) => {
                self.definition["renderer"] = json!(builtin);
                Ok(())
            }
            Renderer::Custom => self.custom_renderer(name, checkout, report),
        }
    }

    fn custom_renderer(&mut self, name: &str, checkout: Option<&Path>, report: &mut Report) -> Result<()> {
        let id = self.id;
        ensure!(!name.is_empty(), "Projection ID {id} has no letters or digits for a renderer name");
        let package = format!("{}/renderer", self.component);
        for (relative, template) in RENDERER {
            let contents = fill(template, self.values);
            let contents = if *relative == "package.json" {
                let root = self.root.canonicalize()?;
                let (manifest, vendor) = renderer_manifest(&contents, checkout, &root, &root.join(&package), report)?;
                if let Some(tarball) = vendor {
                    let file = tarball
                        .file_name()
                        .context("A tarball has a file name")?
                        .to_string_lossy()
                        .into_owned();
                    self.copies.push((format!("{package}/{VENDOR_DIRECTORY}/{file}"), tarball));
                }
                manifest
            } else {
                contents
            };
            self.files.push((format!("{package}/{relative}"), contents));
        }
        let declared = self.declared(&package);
        let sources = ["src", "package.json", "renderer.json", "vite.config.ts", "tsconfig.json"].map(|file| format!("{declared}/{file}"));
        self.definition["renderer"] = json!({"source": declared, "sources": sources});
        report.renderer = Some(package);
        Ok(())
    }

    /// A starter comparator file and the tests beside it.
    pub fn comparator(&mut self) {
        let component = &self.component;
        let file = format!("{component}/{}", crate::layout::COMPARATOR);
        self.files.push((file.clone(), fill(COMPARATOR, self.values)));
        self.files.push((
            format!("{component}/{}", crate::layout::COMPARATOR_TESTS),
            fill(COMPARATOR_TESTS, self.values),
        ));
        self.definition["comparator"] = json!(self.declared(&file));
    }
}

/// A new extractor's `presentation.versionAttributes` (from a built-in's template, or none for a command or starter)
/// in place of the definition's, which described another extractor's data; the definition's other presentation
/// settings stay.
fn replace_version_attributes(definition: &mut Value, template: &Value) {
    if let Some(presentation) = definition.get_mut("presentation").and_then(Value::as_object_mut) {
        presentation.remove("versionAttributes");
        if presentation.is_empty()
            && let Some(fields) = definition.as_object_mut()
        {
            fields.remove("presentation");
        }
    }
    if let Some(attributes) = template["presentation"].get("versionAttributes") {
        definition["presentation"]["versionAttributes"] = attributes.clone();
    }
}

/// A template's `execution` settings added to a definition's own: settings it
/// already has are kept, and the environment variables it grants are added to.
fn merge_execution(execution: &mut Value, template: &Value) {
    if !execution.is_object() {
        *execution = json!({});
    }
    for (key, value) in template.as_object().into_iter().flatten() {
        if execution.get(key).is_none() {
            execution[key] = value.clone();
        } else if let (Some(granted), "environment") = (execution[key].as_array_mut(), key.as_str()) {
            for name in value.as_array().into_iter().flatten() {
                if !granted.contains(name) {
                    granted.push(name.clone());
                }
            }
        }
    }
}
