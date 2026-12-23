//! A projection's custom renderer, as the CI producer packages it in its batch (`show --all`, artifact version 3):
//! the renderer's output, read from the job's checkout when the batch projects it (where the job's own build wrote
//! it, it was committed, or, with trust, its package's `build.command` builds it now), or from another revision's
//! commit, where only committed output is there; or why there is none. Only a self-contained output travels for now:
//! a bundle's or a directory output's `index.html`, or a single-document output.

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{Runner, compare::WORKING_TREE};
use crate::{
    artifact,
    renderer_source::{self, Location, Output, SOURCE_FILE},
};

/// The largest self-contained renderer document an artifact carries, in bytes: `maxArtifactRendererDocumentBytes`.
const MAX_DOCUMENT_BYTES: usize = 8 * 1024 * 1024;
/// The largest notices beside it, in bytes: `maxArtifactNoticesBytes`.
const MAX_NOTICES_BYTES: usize = 2 * 1024 * 1024;
/// The diagnostic code of a renderer whose output the run has none of.
const UNAVAILABLE: &str = "RENDERER_OUTPUT_UNAVAILABLE";
/// The diagnostic code of a renderer whose output is invalid, or whose build failed.
const INVALID: &str = "RENDERER_INVALID";
/// The license notices a renderer's build writes beside its `index.html`.
const NOTICES_FILE: &str = "THIRD_PARTY_NOTICES.txt";

fn diagnostic(code: &str, message: String) -> Value {
    json!({"severity": "error", "code": code, "path": "", "message": message})
}

/// Where a renderer's output and sources are read: the job's checkout, when the batch projects it (`working-tree`, or
/// the commit it has checked out), or another revision's commit, never the checkout's files.
enum Tree {
    Checkout,
    Commit(String),
}

/// What the run has of a renderer: its files, or why it has none.
enum Packaged {
    Built {
        html: Vec<u8>,
        notices: Option<Vec<u8>>,
        manifest: Value,
    },
    Missing(Value),
}

impl Runner {
    /// The batch's `renderer` for `definition` (a projection's, normalized) at the commit `reference` the job checked
    /// out, or `None` for a built-in renderer.
    pub(super) fn batch_renderer(&self, definition: &Value, reference: &str) -> Option<Value> {
        let location = renderer_source::location(definition).ok()??;
        let path = if location.path().is_empty() { "." } else { location.path() };
        let mut entry = json!({"path": path});
        let tree = self.renderer_tree(reference);
        let inputs = tree
            .as_ref()
            .map_err(|error| anyhow::anyhow!("{error:#}"))
            .and_then(|tree| self.renderer_inputs(definition, &location, reference, tree));
        if let Ok(inputs) = &inputs {
            entry["inputs"] = json!(inputs);
        }
        let packaged = tree
            .and_then(|tree| self.package_renderer(definition, &location, &tree))
            .unwrap_or_else(|error| Packaged::Missing(diagnostic(INVALID, format!("The renderer {path} is invalid: {error:#}"))));
        match packaged {
            Packaged::Built { html, notices, manifest } if inputs.is_ok() => {
                entry["status"] = json!("built");
                entry["document"] = json!(artifact::base64(&html));
                if let Some(notices) = notices {
                    entry["notices"] = json!(artifact::base64(&notices));
                }
                entry["manifest"] = manifest;
            }
            Packaged::Built { .. } => {
                let error = inputs.err().map(|error| format!("{error:#}")).unwrap_or_default();
                entry["status"] = json!("error");
                entry["diagnostics"] = json!([diagnostic(INVALID, format!("The renderer {path}'s sources can't be read: {error}"))]);
            }
            Packaged::Missing(diagnostic) => {
                entry["status"] = json!(if diagnostic["code"] == UNAVAILABLE {
                    "not-produced"
                } else {
                    "error"
                });
                entry["diagnostics"] = json!([diagnostic]);
            }
        }
        Some(entry)
    }

    /// The file `path` (repository-relative) in `tree`, at most `maximum` bytes; `None` when it isn't there.
    fn read_tree(&self, tree: &Tree, path: &str, maximum: usize) -> Result<Option<Vec<u8>>> {
        let root = self.repository_root()?;
        let Tree::Commit(commit) = tree else {
            return read_bounded(&root, path, maximum);
        };
        let object = format!("{commit}:{path}");
        let Ok(kind) = self.git_text(&root, &["cat-file", "-t", &object]) else {
            return Ok(None);
        };
        ensure!(kind == "blob", "{path} isn't a file at {commit}");
        let size: u64 = self.git_text(&root, &["cat-file", "-s", &object])?.parse()?;
        ensure!(size <= maximum as u64, "{path} is larger than {} MiB", maximum / (1024 * 1024));
        Ok(Some(self.git(&root, &["cat-file", "blob", &object], None, maximum)?))
    }

    /// The file a package's built `output` (at `path`) is known by: a directory's `index.html`, or the document.
    fn output_entry(&self, path: &str, output: &Output) -> String {
        match output {
            Output::Directory(_) => renderer_source::join(path, "index.html"),
            Output::Document(_) => path.to_owned(),
        }
    }

    /// Which tree the batch at `reference` reads its renderers from ([`Tree`]).
    fn renderer_tree(&self, reference: &str) -> Result<Tree> {
        if reference == WORKING_TREE {
            return Ok(Tree::Checkout);
        }
        let root = self.repository_root()?;
        let commit = self.git_text(
            &root,
            &["rev-parse", "--verify", "--end-of-options", &format!("{reference}^{{commit}}")],
        )?;
        let head = self.git_text(&root, &["rev-parse", "--verify", "HEAD^{commit}"]).ok();
        Ok(if head.as_deref() == Some(commit.as_str()) {
            Tree::Checkout
        } else {
            Tree::Commit(commit)
        })
    }

    /// The renderer's output in `tree`: built now only in the checkout, with trust.
    fn package_renderer(&self, definition: &Value, location: &Location, tree: &Tree) -> Result<Packaged> {
        let root = self.repository_root()?;
        let (directory, single) = match location {
            Location::Bundle(bundle) => (bundle.clone(), None),
            Location::Package(package) => {
                let bytes = self
                    .read_tree(tree, &renderer_source::join(package, SOURCE_FILE), MAX_DOCUMENT_BYTES)?
                    .with_context(|| format!("The renderer package {package} has no {SOURCE_FILE}"))?;
                let source = renderer_source::parse_bytes(&bytes).with_context(|| format!("{package}/{SOURCE_FILE} is invalid"))?;
                let output = renderer_source::join(package, source.output_path());
                if let (Some(_), Tree::Commit(commit)) = (&source.build, tree) {
                    // Another revision's build output was never in this job: only what that revision committed is.
                    if self
                        .read_tree(tree, &self.output_entry(&output, &source.output), MAX_DOCUMENT_BYTES)?
                        .is_none()
                    {
                        return Ok(Packaged::Missing(diagnostic(
                            UNAVAILABLE,
                            format!(
                                "The renderer {package}'s output {output} isn't committed at {}, and this job built only its own checkout's",
                                &commit[..commit.len().min(12)]
                            ),
                        )));
                    }
                } else if let Some(build) = &source.build {
                    if !root.join(&output).join("index.html").is_file() && !self.trust {
                        return Ok(Packaged::Missing(diagnostic(
                            UNAVAILABLE,
                            format!(
                                "The renderer {package}'s output {output} isn't there: build it in the job before Projections runs (`{}`), or grant trust (`trust: true`) so the Action builds it",
                                build.display()
                            ),
                        )));
                    }
                    if self.trust
                        && let Err(error) = crate::renderer_builds::build_once(&root, definition)
                    {
                        return Ok(Packaged::Missing(diagnostic(
                            INVALID,
                            format!("The renderer {package} didn't build: {error}"),
                        )));
                    }
                }
                match source.output {
                    Output::Directory(_) => (output, None),
                    Output::Document(_) => (output, Some(source.manifest)),
                }
            }
        };
        if let Some(manifest) = single {
            let Some(html) = self.read_tree(tree, &directory, MAX_DOCUMENT_BYTES)? else {
                return Ok(Packaged::Missing(diagnostic(
                    UNAVAILABLE,
                    format!("The renderer's output {directory} isn't there: build it in the job before Projections runs"),
                )));
            };
            return Ok(Packaged::Built {
                html,
                notices: None,
                manifest,
            });
        }
        let Some(html) = self.read_tree(tree, &renderer_source::join(&directory, "index.html"), MAX_DOCUMENT_BYTES)? else {
            return Ok(Packaged::Missing(diagnostic(
                UNAVAILABLE,
                format!("The renderer's output {directory} has no index.html: build it in the job before Projections runs"),
            )));
        };
        let manifest = self
            .read_tree(tree, &renderer_source::join(&directory, "renderer.json"), MAX_DOCUMENT_BYTES)?
            .with_context(|| format!("{directory} has no renderer.json"))?;
        let manifest: Value = serde_json::from_slice(&manifest).with_context(|| format!("{directory}/renderer.json isn't JSON"))?;
        let manifest = crate::fixtures::renderer_manifest(&manifest).with_context(|| format!("{directory}/renderer.json is invalid"))?;
        let notices = self.read_tree(tree, &renderer_source::join(&directory, NOTICES_FILE), MAX_NOTICES_BYTES)?;
        Ok(Packaged::Built { html, notices, manifest })
    }

    /// The SHA-256 of the renderer's sources at `reference`, as Git object IDs and paths: its declared `sources`, else
    /// its package (less the output its `build` writes) or its bundle. It changes only when they do. The working tree's
    /// are its files as Git would store them, so a clean one digests as its commit does.
    fn renderer_inputs(&self, definition: &Value, location: &Location, reference: &str, tree: &Tree) -> Result<String> {
        let root = self.repository_root()?;
        let declared: Vec<String> = definition["renderer"]["sources"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(crate::project::resolve)
            .collect::<Result<_>>()?;
        let excluded = match location {
            Location::Package(package) if declared.is_empty() => self
                .read_tree(tree, &renderer_source::join(package, SOURCE_FILE), MAX_DOCUMENT_BYTES)
                .ok()
                .flatten()
                .and_then(|bytes| renderer_source::parse_bytes(&bytes).ok())
                .and_then(|source| source.build)
                .map(|build| renderer_source::join(package, &build.output)),
            _ => None,
        };
        let paths = if declared.is_empty() {
            vec![if location.path().is_empty() {
                ".".to_owned()
            } else {
                location.path().to_owned()
            }]
        } else {
            declared
        };
        ensure!(!reference.is_empty(), "No revision to read the renderer's sources at");
        let listed = if reference == WORKING_TREE {
            self.working_tree_entries(&root, &paths)?
        } else {
            let commit = match tree {
                Tree::Commit(commit) => commit.as_str(),
                Tree::Checkout => reference,
            };
            let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
            let arguments = ["ls-tree", "-r", "-z", "--full-tree", commit];
            let listed = self.git_paths(&root, &arguments, &paths, 16 * 1024 * 1024, &[])?;
            let mut lines: Vec<String> = String::from_utf8(listed)?
                .split('\0')
                .filter(|line| !line.is_empty())
                .map(str::to_owned)
                .collect();
            // A long list of paths is listed in several runs, each in path order and a file inside two of them in both:
            // sorted by path, as one run lists them and the working tree's entries are, then each once.
            lines.sort_by(|a, b| {
                a.split_once('\t')
                    .map(|(_, path)| path)
                    .cmp(&b.split_once('\t').map(|(_, path)| path))
            });
            lines.dedup();
            lines
        };
        let mut digest = Sha256::new();
        for line in &listed {
            let Some((_, path)) = line.split_once('\t') else {
                bail!("Unexpected git ls-tree output");
            };
            if excluded
                .as_deref()
                .is_some_and(|output| path == output || path.starts_with(&format!("{output}/")))
            {
                continue;
            }
            digest.update(line.as_bytes());
            digest.update(b"\n");
        }
        Ok(format!("{:x}", digest.finalize()))
    }

    /// The working tree's files under `paths` (tracked and untracked, less what Git ignores), as `git ls-tree -r` lists a
    /// commit's: `mode blob object\tpath`, each object as `git add` would store it, in path order.
    fn working_tree_entries(&self, root: &std::path::Path, paths: &[String]) -> Result<Vec<String>> {
        let arguments = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name"];
        let pathspecs: Vec<&str> = paths.iter().map(String::as_str).collect();
        let listed = String::from_utf8(self.git_paths(root, &arguments, &pathspecs, 16 * 1024 * 1024, &[])?)?;
        let mut files: Vec<&str> = listed.split('\0').filter(|path| !path.is_empty()).collect();
        files.sort_unstable();
        files.dedup();
        let indexed = self.index_modes(root, paths)?;
        let mut entries = Vec::with_capacity(files.len());
        let mut regular = Vec::new();
        for path in files {
            // A file deleted from the working tree but still in the index isn't one of its files.
            let Ok(metadata) = std::fs::symlink_metadata(root.join(path)) else {
                continue;
            };
            ensure!(!path.contains('\n'), "{path:?} can't be digested: its name holds a line break");
            if metadata.file_type().is_symlink() {
                // Git stores a link as its target's text.
                let target = std::fs::read_link(root.join(path))?;
                let target = target.to_str().with_context(|| format!("{path}'s link target isn't UTF-8"))?;
                let object = self.git(root, &["hash-object", "--stdin"], Some(target.as_bytes()), 1024)?;
                entries.push((path, "120000", String::from_utf8(object)?.trim().to_owned()));
            } else if metadata.is_file() {
                regular.push((path, file_mode(&metadata, indexed.get(path).map(String::as_str))));
            }
        }
        if !regular.is_empty() {
            let input = regular.iter().map(|(path, _)| *path).collect::<Vec<_>>().join("\n");
            let objects = self.git(root, &["hash-object", "--stdin-paths"], Some(input.as_bytes()), 16 * 1024 * 1024)?;
            let objects = String::from_utf8(objects)?;
            let objects: Vec<&str> = objects.lines().collect();
            ensure!(
                objects.len() == regular.len(),
                "git hash-object answered {} of {} files",
                objects.len(),
                regular.len()
            );
            entries.extend(
                regular
                    .into_iter()
                    .zip(objects)
                    .map(|((path, mode), object)| (path, mode, object.to_owned())),
            );
        }
        entries.sort_unstable_by(|a, b| a.0.cmp(b.0));
        Ok(entries
            .into_iter()
            .map(|(path, mode, object)| format!("{mode} blob {object}\t{path}"))
            .collect())
    }

    /// The index's mode of each tracked file under `paths`, by path.
    fn index_modes(&self, root: &std::path::Path, paths: &[String]) -> Result<std::collections::HashMap<String, String>> {
        let arguments = ["ls-files", "-z", "--stage", "--full-name"];
        let pathspecs: Vec<&str> = paths.iter().map(String::as_str).collect();
        let listed = String::from_utf8(self.git_paths(root, &arguments, &pathspecs, 16 * 1024 * 1024, &[])?)?;
        Ok(listed
            .split('\0')
            .filter_map(|line| {
                let (fields, path) = line.split_once('\t')?;
                Some((path.to_owned(), fields.split(' ').next()?.to_owned()))
            })
            .collect())
    }
}

/// A regular file's Git mode: executable or not, by its permission bits where the file system has them, else as the
/// index has it (`indexed`).
fn file_mode(metadata: &std::fs::Metadata, indexed: Option<&str>) -> &'static str {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = indexed;
        if metadata.permissions().mode() & 0o111 != 0 {
            "100755"
        } else {
            "100644"
        }
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        if indexed == Some("100755") { "100755" } else { "100644" }
    }
}

/// The regular file `path` (repository-relative) in the checkout at `root`, at most `maximum` bytes; `None` when it isn't
/// there.
fn read_bounded(root: &std::path::Path, path: &str, maximum: usize) -> Result<Option<Vec<u8>>> {
    let file = root.join(path);
    let Ok(metadata) = std::fs::symlink_metadata(&file) else {
        return Ok(None);
    };
    ensure!(metadata.is_file(), "{path} isn't a regular file");
    ensure!(
        metadata.len() <= maximum as u64,
        "{path} is larger than {} MiB",
        maximum / (1024 * 1024)
    );
    let canonical = file.canonicalize()?;
    ensure!(canonical.starts_with(root.canonicalize()?), "{path} leaves the repository");
    Ok(Some(std::fs::read(canonical)?))
}

#[cfg(test)]
mod tests;
