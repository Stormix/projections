//! A definition's build outputs (`execution.buildOutputs`): files an earlier
//! build step produced, such as exported reports or indexes, rather than files
//! the revision tracks. Git usually ignores them, so the examined tree can't
//! say what they hold; they're read from disk where the revision is on disk and
//! something produced them (the checkout, extracted in place, or a copy the
//! environment's prepare steps ran in), and are unavailable everywhere else.

use std::path::Path;

use anyhow::{Result, bail};
use globset::{GlobSet, GlobSetBuilder};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{Runner, effective_scope, placement::Placement, revision::Revision, short};

/// The most files a definition's build outputs may match.
const MAX_FILES: usize = 10_000;

/// A definition's build outputs couldn't be found where it was extracted, so
/// the extractor didn't run: an extraction without them would describe a
/// revision that doesn't exist, not this one.
#[derive(Debug)]
pub struct BuildOutputsUnavailable(pub String);

impl std::fmt::Display for BuildOutputsUnavailable {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for BuildOutputsUnavailable {}

/// The globs a definition declares in `execution.buildOutputs`, repository-relative.
pub(super) fn declared(definition: &Value) -> Vec<String> {
    let project = crate::project::prefix();
    definition["execution"]["buildOutputs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|glob| {
            if project.is_empty() {
                glob.to_owned()
            } else {
                format!("{project}/{glob}")
            }
        })
        .collect()
}

/// The directory a glob's matches are all under: its leading segments without
/// glob syntax.
fn base(glob: &str) -> &str {
    let mut end = 0;
    for (index, part) in glob.split('/').enumerate() {
        if part.contains(['*', '?', '[', '{']) {
            break;
        }
        end = if index == 0 { part.len() } else { end + 1 + part.len() };
    }
    &glob[..end]
}

fn matcher(glob: &str) -> Result<GlobSet> {
    let mut set = GlobSetBuilder::new();
    set.add(projections_extractor_sdk::runner_globs::or_literal(glob)?);
    Ok(set.build()?)
}

/// The regular files under `root` each glob matches, repository-relative, and
/// the globs that match none. Ignored files count; symbolic links and Git's own
/// directories don't, and directories are walked without following links.
pub(super) fn find(root: &Path, globs: &[String]) -> Result<(Vec<String>, Vec<String>)> {
    let mut found = std::collections::BTreeSet::new();
    let mut missing = Vec::new();
    for glob in globs {
        let set = matcher(glob)?;
        let start = base(glob);
        // Walked from the root, so no directory on the way is a link either.
        let toward = |relative: &str| {
            start.is_empty()
                || relative == start
                || start.strip_prefix(relative).is_some_and(|rest| rest.starts_with('/'))
                || relative.strip_prefix(start).is_some_and(|rest| rest.starts_with('/'))
        };
        let mut matched = false;
        let mut pending = vec![String::new()];
        while let Some(relative) = pending.pop() {
            let path = if relative.is_empty() {
                root.to_path_buf()
            } else {
                root.join(&relative)
            };
            let Ok(stat) = std::fs::symlink_metadata(&path) else { continue };
            if stat.is_file() {
                if set.is_match(&relative) {
                    matched = true;
                    found.insert(relative);
                    if found.len() > MAX_FILES {
                        bail!("execution.buildOutputs matches more than {MAX_FILES} files; narrow its globs");
                    }
                }
            } else if stat.is_dir() {
                for entry in std::fs::read_dir(&path)? {
                    let entry = entry?;
                    let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                        continue;
                    };
                    if name == ".git" {
                        continue;
                    }
                    let child = if relative.is_empty() { name } else { format!("{relative}/{name}") };
                    if toward(&child) {
                        pending.push(child);
                    }
                }
            }
        }
        if !matched {
            missing.push(glob.clone());
        }
    }
    Ok((found.into_iter().collect(), missing))
}

/// The files under `root` `definition`'s declared build outputs match now,
/// repository-relative; none when it declares none or they can't be listed.
#[expect(
    clippy::disallowed_methods,
    reason = "listing fails only past MAX_FILES, which extracting reports; a watcher fingerprints the rest of the tree all the same"
)]
pub fn matching(root: &Path, definition: &Value) -> Vec<String> {
    find(root, &declared(definition)).map(|(files, _)| files).unwrap_or_default()
}

/// Each file's `{path, sha256}`, reading it from `root` without following a
/// link at any component ([`projections_extractor_sdk::open_beneath`]).
pub(super) fn digests(root: &Path, files: &[String]) -> Result<Vec<Value>> {
    files
        .iter()
        .map(|file| {
            let mut hasher = Sha256::new();
            let mut reader = projections_extractor_sdk::open_beneath(root, file)?;
            std::io::copy(&mut reader, &mut hasher)?;
            Ok(json!({"path": file, "sha256": format!("{:x}", hasher.finalize())}))
        })
        .collect()
}

/// The build outputs `definition` declares as they are under `root` now,
/// `{path, sha256}` each; a glob that matches nothing adds none.
pub(super) fn current(root: &Path, definition: &Value) -> Result<Vec<Value>> {
    let (files, _) = find(root, &declared(definition))?;
    digests(root, &files)
}

/// Copies the build outputs `outputs` names (`{path, sha256}`) from `from` to
/// `to`, the same paths under each, reading each without following a link at
/// any component.
pub(super) fn copy_into(from: &Path, to: &Path, outputs: &[Value]) -> Result<()> {
    for file in outputs.iter().filter_map(|file| file["path"].as_str()) {
        let target = to.join(file);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut source = projections_extractor_sdk::open_beneath(from, file)?;
        let mut copy = std::fs::File::create(&target)?;
        std::io::copy(&mut source, &mut copy)?;
        // As `fs::copy` would: the copy keeps the original's permissions.
        copy.set_permissions(source.metadata()?.permissions())?;
    }
    Ok(())
}

/// What gives a revision extracted away from its build its build outputs:
/// extracting the checkout in place after the step that produces them, prepare
/// steps that produce them, or, when no CI artifact source is in use
/// (`using_ci`), CI's extraction of it. With `--remote` or `--artifact` CI had
/// none, and the error leads with why (a run its `paths` filter skipped, say),
/// so suggesting it again would send the reader in a circle.
fn remedies(using_ci: bool) -> &'static str {
    if using_ci {
        "Extract the checkout in place after the step that produces them, or declare prepare steps in .github/projections/environment.json that produce them"
    } else {
        "Extract the checkout in place after the step that produces them, reuse its CI extraction (--remote), or declare prepare steps in .github/projections/environment.json that produce them"
    }
}

impl Runner {
    /// The build outputs a placed extractor is given, `{path, sha256}` each, or
    /// [`BuildOutputsUnavailable`] when a declared glob matches nothing where it
    /// runs. They're looked for in the checkout extracted in place, and in a
    /// workspace or copy only once the environment's prepare steps ran there:
    /// anything else on disk there was left by another revision.
    pub(super) fn build_outputs(&self, examined: &Revision, definition: &Value, placement: &mut Placement) -> Result<Vec<Value>> {
        let globs = declared(definition);
        if globs.is_empty() {
            return Ok(Vec::new());
        }
        let revision = match examined.repository["kind"].as_str() {
            Some("commit") => short(examined.repository["commit"].as_str().unwrap_or_default()).to_owned(),
            _ => "the working tree".to_owned(),
        };
        let root = placement
            .root
            .clone()
            .filter(|_| placement.mode == "in-place" || !placement.prepared.is_empty());
        let Some(root) = root else {
            let read = match placement.mode {
                "git-objects" => "read from Git objects, which hold only what the commit tracks",
                "workspace" => "extracted in a workspace where no prepare step produced them",
                _ => "extracted in a temporary copy where no prepare step produced them",
            };
            bail!(BuildOutputsUnavailable(format!(
                "Build outputs unavailable at {revision}: it was {read} ({}). {}",
                globs.join(", "),
                remedies(self.artifacts.enabled())
            )));
        };
        let (files, missing) = find(&root, &globs)?;
        if !missing.is_empty() {
            let produced = if placement.mode == "in-place" {
                "Run the step that produces them before extracting"
            } else {
                "The environment's prepare steps didn't produce them"
            };
            bail!(BuildOutputsUnavailable(format!(
                "Build outputs unavailable at {revision}: no file matches {}. {produced}",
                missing.join(", ")
            )));
        }
        if placement.mode == "in-place" {
            self.current_build_outputs(&root, &revision, &files)?;
        }
        if let Some(scope) = effective_scope(definition)
            && let Some(outside) = files.iter().find(|file| !super::scope::within(&scope, file))
        {
            bail!(
                "Build output {outside} is outside the definition's scope ({}); add it to execution.scope",
                scope.join(", ")
            );
        }
        placement.limitations.push(format!(
            "Read {} matching execution.buildOutputs ({}) from disk: build output the examined tree doesn't hold, recorded with its digests.",
            if files.len() == 1 { "1 file".to_owned() } else { format!("{} files", files.len()) },
            globs.join(", ")
        ));
        digests(&root, &files)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_glob_is_walked_from_its_literal_directory() {
        assert_eq!(base("target/rewrite/datatables/**/*.csv"), "target/rewrite/datatables");
        assert_eq!(base("index.scip"), "index.scip");
        assert_eq!(base("**/*.csv"), "");
        assert_eq!(base("build/report-*.json"), "build");
    }

    #[test]
    fn finds_ignored_files_and_names_globs_that_match_nothing() {
        let root = tempfile::tempdir().unwrap();
        let tables = root.path().join("target/rewrite/datatables/2026-12-04_10-00-00");
        std::fs::create_dir_all(&tables).unwrap();
        std::fs::write(tables.join("org.openrewrite.java.table.TypeUses.csv"), "a\n").unwrap();
        std::fs::write(tables.join("notes.txt"), "b\n").unwrap();
        std::fs::write(root.path().join(".gitignore"), "target/\n").unwrap();
        let (files, missing) = find(
            root.path(),
            &["target/rewrite/datatables/**/*.csv".into(), "coverage/**/*.xml".into()],
        )
        .unwrap();
        assert_eq!(
            files,
            ["target/rewrite/datatables/2026-12-04_10-00-00/org.openrewrite.java.table.TypeUses.csv"]
        );
        assert_eq!(missing, ["coverage/**/*.xml"]);
        let digests = digests(root.path(), &files).unwrap();
        assert_eq!(
            digests[0]["sha256"],
            "87428fc522803d31065e7bce3cf03fe475096631e5e07bbd7a0fde60c4cf25c7"
        );
    }

    #[test]
    fn an_output_glob_whose_alternatives_nest_too_deep_finds_only_the_path_it_names() {
        let nested = |depth: usize| format!("build/{}x{}", "{a,".repeat(depth), "}".repeat(depth));
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("build")).unwrap();
        std::fs::write(root.path().join("build/a"), "a").unwrap();
        let deepest = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH);
        assert_eq!(find(root.path(), std::slice::from_ref(&deepest)).unwrap().0, ["build/a"]);
        let past = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH + 1);
        let (files, missing) = find(root.path(), std::slice::from_ref(&past)).unwrap();
        assert!(files.is_empty());
        assert_eq!(missing, [past]);
    }

    #[cfg(unix)]
    #[test]
    fn symbolic_links_are_neither_matched_nor_followed() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.csv"), "x\n").unwrap();
        std::fs::create_dir_all(root.path().join("build")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("build/linked")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret.csv"), root.path().join("build/direct.csv")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("target")).unwrap();
        let (files, missing) = find(root.path(), &["build/**/*.csv".into(), "target/*.csv".into()]).unwrap();
        assert!(files.is_empty());
        assert_eq!(missing, ["build/**/*.csv", "target/*.csv"]);
    }

    #[cfg(unix)]
    #[test]
    fn an_output_whose_directory_becomes_a_link_after_it_was_found_is_never_read() {
        use std::os::unix::fs::symlink;
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("report.json"), "outside").unwrap();
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("build")).unwrap();
        std::fs::write(root.path().join("build").join("report.json"), "inside").unwrap();
        let (files, _) = find(root.path(), &["build/*.json".into()]).unwrap();
        assert_eq!(files, ["build/report.json"]);
        let outputs = digests(root.path(), &files).unwrap();
        // After it was found, `build` becomes a link out of the checkout.
        std::fs::rename(root.path().join("build"), root.path().join("moved")).unwrap();
        symlink(outside.path(), root.path().join("build")).unwrap();
        let error = digests(root.path(), &files).unwrap_err();
        assert!(error.to_string().contains("is a symlink or not a directory"), "{error}");
        let copy = tempfile::tempdir().unwrap();
        let error = copy_into(root.path(), copy.path(), &outputs).unwrap_err();
        assert!(error.to_string().contains("is a symlink or not a directory"), "{error}");
    }
}
