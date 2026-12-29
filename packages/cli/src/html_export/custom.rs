//! The custom renderer an exported page draws with: from a supplied bundle (`--renderer-bundle`, a saved document's
//! projections folder) or the repository, under the same trust as every other surface; and, for a pull request
//! artifact page that would be too large with it, what the page says instead.

use anyhow::{Context, Result};
use serde_json::Value;

use super::{MAX_PR_ARTIFACT_BYTES, Request};
use crate::{document_renderer, runtime::Runner};
use crate::{document_renderer::definition, snapshot::definition_revision};

/// The size a renderer's build keeps under to fit a pull request artifact page with room to spare, for the notice that
/// says what to do when it doesn't (`maxArtifactRendererBuildBytes`).
const RENDERER_BUILD_BYTES: usize = 4 * 1024 * 1024;

/// A custom renderer the page draws with: its document, the license notices its build wrote beside it, and the
/// built-in renderers its manifest declares it nests.
pub(super) struct Custom {
    pub(super) html: String,
    pub(super) notices: Option<Vec<u8>>,
    pub(super) nests: Vec<String>,
    /// Its manifest's title, for what the page says about it.
    title: String,
}

/// The digits of a commit a page names it by.
const SHORT_COMMIT: usize = 7;

impl Custom {
    /// What a pull request artifact page says of where its renderer comes from, which About this projection shows: the
    /// bundle the pull request workflow supplies (`--renderer-bundle`) is the repository's renderer as merged on the base
    /// branch, at the comparison's base commit when `document` records one.
    pub(super) fn merged_origin(&self, document: &Value) -> String {
        let commit = document["before"]["provenance"]["revision"]["commit"]
            .as_str()
            .filter(|commit| commit.len() >= SHORT_COMMIT && commit.bytes().all(|byte| byte.is_ascii_hexdigit()));
        match commit {
            Some(commit) => format!(
                "Drawn by this repository's renderer, {}, as merged on the base branch at {}.",
                self.title,
                &commit[..SHORT_COMMIT]
            ),
            None => format!("Drawn by this repository's renderer, {}, as merged on the base branch.", self.title),
        }
    }
}

/// The built-in renderers `manifest` (a bundle's `renderer.json`) declares it nests; none when it has no manifest.
pub(super) fn declared_nests(manifest: Option<Vec<u8>>) -> Result<Vec<String>> {
    let Some(bytes) = manifest else { return Ok(Vec::new()) };
    let manifest =
        crate::fixtures::renderer_manifest(&serde_json::from_slice(&bytes).context("The custom renderer's renderer.json isn't JSON")?)?;
    Ok(manifest["nests"]
        .as_array()
        .map(|names| names.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default())
}

/// The custom renderer the page draws with, and why it doesn't when it is withheld.
pub(super) fn custom_renderer(request: &Request) -> Result<(Option<Custom>, Option<String>)> {
    let Some(bundle) = document_renderer::bundle(&request.document) else {
        return Ok((None, None));
    };
    let (html, notices, manifest) = if let Some(directory) = &request.renderer_bundle {
        let notices = directory.join("THIRD_PARTY_NOTICES.txt");
        let notices = std::fs::symlink_metadata(&notices)
            .is_ok_and(|metadata| metadata.is_file())
            .then(|| std::fs::read(&notices))
            .transpose()
            .with_context(|| format!("Cannot read {}", notices.display()))?;
        let html = std::fs::read(directory.join("index.html"))
            .with_context(|| format!("Cannot read {}", directory.join("index.html").display()))?;
        let manifest = std::fs::read(directory.join("renderer.json")).ok();
        (html, notices, manifest)
    } else {
        let revision = request
            .definition_revision
            .clone()
            .or_else(|| definition_revision(&request.document, request.definition))
            .context("The document does not name the revision of its custom renderer")?;
        let found = document_renderer::from_repository(&request.repo, request.trust, definition(&request.document), &revision)
            .with_context(|| format!("Cannot export the custom renderer {bundle}"))?;
        if let Some(withheld) = found.withheld {
            return Ok((
                None,
                Some(format!("{withheld}; the page uses the built-in renderer for its schema instead")),
            ));
        }
        let runner = Runner::new(request.repo.clone(), request.trust);
        let id = document_renderer::projection(&request.document);
        (
            runner.renderer_file(id, &found.revision, "index.html")?,
            runner.renderer_notices(id, &found.revision)?,
            runner.renderer_file(id, &found.revision, "renderer.json").ok(),
        )
    };
    let html = String::from_utf8(html).with_context(|| format!("The custom renderer {bundle} isn't UTF-8"))?;
    let title = manifest
        .as_deref()
        .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
        .and_then(|manifest| manifest["title"].as_str().map(str::to_owned))
        .unwrap_or_else(|| bundle.to_owned());
    let nests = declared_nests(manifest)?;
    Ok((
        Some(Custom {
            html,
            notices,
            nests,
            title,
        }),
        None,
    ))
}

/// Whether the page for `request` draws with its custom renderer: it names one, and that renderer isn't withheld.
pub fn carries_custom(request: &Request) -> Result<bool> {
    Ok(request.withhold.is_none() && custom_renderer(request)?.0.is_some())
}

/// What a pull request artifact page says when it leaves out its custom renderer because, with it, the page would be
/// `page` bytes, over GitHub's limit: which renderer, how large, and what to do.
pub fn oversize_notice(request: &Request, page: usize) -> Result<String> {
    let (Some(custom), _) = custom_renderer(request)? else {
        return Ok(String::new());
    };
    let mebibytes = |bytes: usize| format!("{:.1} MiB", bytes as f64 / (1024.0 * 1024.0));
    Ok(format!(
        "The custom renderer {} ({}) would make this page {}, over GitHub's {} limit for an artifact. Keep the renderer's build under {}, or view this comparison locally with projections compare --trust.",
        custom.title,
        mebibytes(custom.html.len()),
        mebibytes(page),
        mebibytes(MAX_PR_ARTIFACT_BYTES).replace(".0", ""),
        mebibytes(RENDERER_BUILD_BYTES).replace(".0", ""),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{html_export::Target, runtime::DefinitionSource};
    use serde_json::json;

    #[test]
    fn a_supplied_bundle_is_carried_and_a_page_too_large_with_it_says_which_and_what_to_do() {
        let bundle = tempfile::tempdir().unwrap();
        std::fs::write(bundle.path().join("index.html"), "x".repeat(3 * 1024 * 1024)).unwrap();
        std::fs::write(
            bundle.path().join("renderer.json"),
            r#"{"format": "projections.renderer", "version": 0, "name": "service-map", "title": "Service map", "handles": []}"#,
        )
        .unwrap();
        let document = json!({"format": "projections.extraction",
            "provenance": {"definition": {"id": "map", "renderer": {"source": ".github/projections/map/renderer"}}}});
        let request = |document: &Value, withhold: Option<String>| Request {
            document: document.clone(),
            repo: bundle.path().to_path_buf(),
            trust: false,
            definition: DefinitionSource::Base,
            definition_revision: None,
            renderer_bundle: Some(bundle.path().to_path_buf()),
            withhold,
            theme: None,
            target: Target::File,
        };
        assert!(carries_custom(&request(&document, None)).unwrap());
        assert!(!carries_custom(&request(&document, Some("too large".into()))).unwrap());
        let built_in = json!({"format": "projections.extraction", "provenance": {"definition": {"id": "map", "renderer": "graph"}}});
        assert!(
            !carries_custom(&request(&built_in, None)).unwrap(),
            "a document that names a built-in renderer draws with it"
        );
        assert_eq!(
            oversize_notice(&request(&document, None), 17_930_000).unwrap(),
            "The custom renderer Service map (3.0 MiB) would make this page 17.1 MiB, over GitHub's 16 MiB limit for an artifact. Keep the renderer's build under 4 MiB, or view this comparison locally with projections compare --trust."
        );
    }

    #[test]
    fn a_pull_request_artifacts_renderer_is_named_as_merged_on_the_base_branch_at_the_base_commit() {
        let custom = Custom {
            html: String::new(),
            notices: None,
            nests: Vec::new(),
            title: "Service map".into(),
        };
        let commit = "b2c19f831ce26ce1e2cc3d22ec120a8485efd56f";
        let comparison = json!({"format": "projections.comparison", "before": {"provenance": {"revision": {"commit": commit}}}});
        assert_eq!(
            custom.merged_origin(&comparison),
            "Drawn by this repository's renderer, Service map, as merged on the base branch at b2c19f8."
        );
        // A head drawn alone, or a base that records no commit, names no commit; nor does a value that isn't one.
        for document in [
            json!({"format": "projections.extraction"}),
            json!({"format": "projections.comparison", "before": {"provenance": {"revision": {"commit": "main; rm"}}}}),
        ] {
            assert_eq!(
                custom.merged_origin(&document),
                "Drawn by this repository's renderer, Service map, as merged on the base branch."
            );
        }
    }
}
