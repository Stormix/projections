//! Comparing two revisions of a projection with one definition.

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

use super::{
    Runner,
    diagnostics::code,
    revision::{Revision, named_paths, unwritable_limitation},
};
use crate::artifact;

pub(super) const WORKING_TREE: &str = "working-tree";

/// Comparison notices naming the submodules and special entries neither
/// extraction saw, and the paths this platform couldn't write, when there are
/// any the definition's scope covers.
fn skipped_notice<'a>(revisions: impl IntoIterator<Item = &'a Revision> + Clone, definition: &Value) -> Vec<String> {
    let scope = super::effective_scope(definition);
    let gather = |each: &dyn Fn(&Revision) -> Vec<String>| {
        let mut paths: Vec<String> = revisions.clone().into_iter().flat_map(each).collect();
        paths.sort();
        paths.dedup();
        paths
    };
    let skipped = gather(&|revision| revision.skipped_within(scope.as_deref()));
    let unwritable = gather(&|revision| revision.unwritable_within(scope.as_deref()));
    let mut notices = Vec::new();
    if !skipped.is_empty() {
        notices.push(format!(
            "Submodules and special entries are not materialized, as git archive omits them, so this comparison does not cover {}",
            named_paths(&skipped)
        ));
    }
    if !unwritable.is_empty() {
        notices.push(unwritable_limitation(&unwritable));
    }
    notices
}

/// Which revision's projection definition explains a comparison.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DefinitionSource {
    Base,
    Head,
}

impl Runner {
    /// Compares two revisions with the base revision's definition.
    pub fn compare(&self, id: &str, before: &str, after: &str) -> Result<Value> {
        Ok(self.compare_with(id, before, after, DefinitionSource::Base)?.document)
    }

    pub fn compare_with(&self, id: &str, before: &str, after: &str, source: DefinitionSource) -> Result<Compared> {
        if let Some(compared) = self.compare_imports(id, before, after, source)? {
            return Ok(compared);
        }
        let before = self.capture(before)?;
        let after = self.capture(after)?;
        self.compare_from(id, &before, &after, source)
    }

    /// Compares two revisions with the base revision's definition or, when
    /// neither revision defines the projection, the working tree's, saying so,
    /// as bookmarks do: a projection adopted but not yet committed still
    /// explains history. A definition either revision has is read from there,
    /// so a committed definition applies as before. Also returns whether the
    /// working tree's definition applied.
    pub fn compare_by_default(&self, id: &str, before: &str, after: &str) -> Result<(Compared, bool)> {
        if let Some(compared) = self.compare_imports(id, before, after, DefinitionSource::Base)? {
            return Ok((compared, false));
        }
        let before = self.capture(before)?;
        let after = self.capture(after)?;
        if let Some(program) = self.fallback_definition(id, &[&before, &after])? {
            let reason = format!("Neither revision defines projection {id}, so both were extracted with the working tree's definition.");
            return Ok((
                self.compare_using_from(id, &before, &after, &program, WORKING_TREE, Some(reason))?,
                true,
            ));
        }
        Ok((self.compare_from(id, &before, &after, DefinitionSource::Base)?, false))
    }

    /// Only full object names can identify missing commits without Git. Never
    /// run extractors or infer a definition from the other side in this case.
    pub(crate) fn artifact_range(&self, before: &str, after: &str) -> bool {
        self.artifacts.names_commits(before, after)
            && [before, after]
                .iter()
                .any(|name| self.repository_root().and_then(|root| self.resolve(&root, name)).is_err())
    }

    pub(crate) fn artifact_ids(&self, before: &str, after: &str) -> Result<Vec<String>> {
        let mut ids = self.artifacts.ids(self, before)?;
        ids.extend(self.artifacts.ids(self, after)?);
        ensure!(!ids.is_empty(), "No projections in CI artifacts for {before}..{after}");
        Ok(ids.into_iter().collect())
    }

    fn compare_imports(&self, id: &str, before: &str, after: &str, source: DefinitionSource) -> Result<Option<Compared>> {
        if !self.artifact_range(before, after) {
            return Ok(None);
        }
        let side = |commit| match self.artifacts.lookup(self, commit, id, None)? {
            crate::ci_artifacts::Lookup::Found(document, comparator) => Ok((document, comparator)),
            crate::ci_artifacts::Lookup::Missing(reason) => anyhow::bail!("{}", reason.context("Missing CI artifact")?),
        };
        let (mut base, base_rules) = side(before)?;
        let (mut head, head_rules) = side(after)?;
        let changed = matches!((&base_rules, &head_rules), (Some(old), Some(new)) if old.bytes != new.bytes);
        // A comparator edit changes the definition digest, but not the extraction.
        // Only re-pair when both digests are reproducible from the comparator alone:
        // a change to extractor sources must still prevent a saved comparison.
        if let (Some(old), Some(new)) = (&base_rules, &head_rules)
            && changed
            && base["provenance"]["definitionDigest"] != head["provenance"]["definitionDigest"]
        {
            ensure!(
                old.project == new.project && old.path == new.path,
                "Different comparator locations for {id}"
            );
            for (document, copy) in [(&base, old), (&head, new)] {
                let definition = &document["provenance"]["definition"];
                ensure!(
                    Self::digest_sources(definition, &copy.project, [(copy.path.as_str(), copy.bytes.as_ref())])?
                        == document["provenance"]["definitionDigest"],
                    "Cannot verify that only the comparator file changed for {id}; compare with a checkout"
                );
            }
            let (selected, other) = match source {
                DefinitionSource::Base => (&base, &mut head),
                DefinitionSource::Head => (&head, &mut base),
            };
            other["provenance"]["definitionDigest"] = selected["provenance"]["definitionDigest"].clone();
        }
        let (reference, document, copy) = match source {
            DefinitionSource::Base => (before, &base, base_rules.map(|copy| copy.bytes)),
            DefinitionSource::Head => (after, &head, head_rules.map(|copy| copy.bytes)),
        };
        let rules = if self.repository_root().and_then(|root| self.resolve(&root, reference)).is_ok() {
            let program = self.capture(reference)?;
            let definition = self.definition(&program, id)?;
            ensure!(
                self.definition_digest(&definition, &program)? == document["provenance"]["definitionDigest"],
                "CI definition disagrees with {reference}"
            );
            let rules = self.comparator_bytes(&definition, &program)?;
            ensure!(
                copy.is_none() || copy.as_deref() == rules.as_deref(),
                "CI comparator disagrees with {reference}"
            );
            rules.map(std::sync::Arc::from)
        } else {
            copy
        };
        let mut compared = artifact::compare_extractions_with(&base, &head, rules.as_deref())?;
        // That the sides are CI artifacts is routine provenance, which each side's `provenance.execution` records and
        // the text names (`render::comparison`): not a notice a viewer would draw as a band above the stage.
        if changed {
            let mut notices = artifact::notices(&compared);
            notices.push(format!("The head changes the comparator file for {id}."));
            artifact::set_notices(&mut compared, &notices);
        }
        Ok(Some(Compared::new(compared)))
    }

    /// [`Runner::show`], except that without `definition_reference` a
    /// revision that doesn't define the projection is extracted with the
    /// working tree's definition, as `compare_by_default` does: a projection
    /// just defined still shows history. Also returns the notice saying so.
    pub fn show_by_default(&self, id: &str, reference: &str, definition_reference: Option<&str>) -> Result<(Value, Option<String>)> {
        if definition_reference.is_some() {
            return Ok((self.show(id, reference, definition_reference)?, None));
        }
        let examined = self.capture(reference)?;
        let Some(program) = self.fallback_definition(id, &[&examined])? else {
            return Ok((self.show_from(&examined, &examined, id)?, None));
        };
        let notice = format!("{reference} doesn't define projection {id}, so it was extracted with the working tree's definition.");
        Ok((self.show_from(&examined, &program, id)?, Some(notice)))
    }

    /// The working tree, to extract `revisions` with when none of them defines
    /// projection `id` and the working tree does. A bare repository has no
    /// working tree to fall back to: the usual diagnostic says what would work.
    pub(super) fn fallback_definition(&self, id: &str, revisions: &[&Revision]) -> Result<Option<Revision>> {
        if !self.has_working_tree()? {
            return Ok(None);
        }
        for revision in revisions {
            if self.defines(revision, id)? {
                return Ok(None);
            }
        }
        let program = self.capture(WORKING_TREE)?;
        Ok(self.defines(&program, id)?.then_some(program))
    }

    /// Compares two revisions with the definition and component code of a
    /// third, `definition_reference` (for example `working-tree`), so
    /// uncommitted projection code can be tried on real history.
    pub fn compare_using(&self, id: &str, before: &str, after: &str, definition_reference: &str) -> Result<Compared> {
        let before = self.capture(before)?;
        let after = self.capture(after)?;
        let program = self.capture(definition_reference)?;
        self.compare_using_from(id, &before, &after, &program, definition_reference, None)
    }

    /// Compares two captured revisions with the definition and component code
    /// of `program`, captured from `definition_reference`; `reason` replaces
    /// the notice saying which definition applied.
    pub(super) fn compare_using_from(
        &self,
        id: &str,
        before: &Revision,
        after: &Revision,
        program: &Revision,
        definition_reference: &str,
        reason: Option<String>,
    ) -> Result<Compared> {
        let definition = self
            .definition(program, id)
            .with_context(|| format!("Projection {id} is not defined at {definition_reference}"))?;
        self.require_trust(&definition, super::TrustRequired::Both)?;
        let rules = self.comparator_bytes(&definition, program)?;
        let mut notices = vec![reason.unwrap_or_else(|| {
            format!(
                "Both revisions were extracted with the {} definition of {id}.",
                definition_name(definition_reference)
            )
        })];
        notices.extend(skipped_notice([before, after], &definition));
        let mut document = artifact::compare_extractions_with(
            &self.extract(before, &definition, program)?,
            &self.extract(after, &definition, program)?,
            rules.as_deref(),
        )?;
        notices.extend(artifact::notices(&document));
        notices.extend(super::install_notices(&self.take_install_failures()));
        notices.extend(self.take_ci_notices());
        artifact::set_notices(&mut document, &notices);
        Ok(Compared::new(document))
    }

    /// The two revisions a range names; `<base>...<head>` starts at the merge base.
    pub fn resolve_range(&self, range: &str) -> Result<(String, String)> {
        let (base, head, symmetric) = parse_range(range)?;
        if !symmetric {
            return Ok((base, head));
        }
        ensure!(
            base != "working-tree" && head != "working-tree",
            "A merge-base range (<base>...<head>) requires two commits"
        );
        let root = self.repository_root()?;
        let (first, second) = (self.resolve(&root, &base)?, self.resolve(&root, &head)?);
        let merge_base = self.git_text(&root, &["merge-base", &first, &second])?;
        Ok((self.resolve(&root, &merge_base)?, head))
    }

    /// One definition, with one version of its component code, explains both
    /// revisions; it comes from the revision `source` names.
    pub(super) fn compare_from(&self, id: &str, before: &Revision, after: &Revision, source: DefinitionSource) -> Result<Compared> {
        let (program, other) = match source {
            DefinitionSource::Base => (before, after),
            DefinitionSource::Head => (after, before),
        };
        let sides = source.sides();
        let definition = self.definition(program, id).map_err(|error| {
            let missing = error.is::<super::fallback::Undefined>();
            error.context(self.undefined_advice(id, other, sides, missing))
        })?;
        self.require_trust(&definition, super::TrustRequired::Both)?;
        let digest = self.definition_digest(&definition, program)?;
        let mut notices: Vec<String> = self.definition_notice(id, &definition, &digest, other, sides).into_iter().collect();
        notices.extend(skipped_notice([before, after], &definition));
        let rules = self.comparator_bytes(&definition, program)?;
        let mut document = artifact::compare_extractions_with(
            &self.extract(before, &definition, program)?,
            &self.extract(after, &definition, program)?,
            rules.as_deref(),
        )?;
        notices.extend(artifact::notices(&document));
        notices.extend(super::install_notices(&self.take_install_failures()));
        notices.extend(self.take_ci_notices());
        artifact::set_notices(&mut document, &notices);
        Ok(Compared::new(document))
    }

    /// Why a comparison can't use the `sides.definition` revision's definition,
    /// and an option that would work: the other revision's definition when it
    /// has one, else the working tree's or `HEAD`'s. It names only the places it
    /// read: a bare repository has no working tree, and an empty one no `HEAD`.
    /// `missing` is whether the revision's definition is [`super::fallback::Undefined`].
    fn undefined_advice(&self, id: &str, other: &Revision, sides: Sides<'_>, missing: bool) -> String {
        let Sides {
            definition: side,
            other: other_side,
        } = sides;
        if self.definition(other, id).is_ok() {
            return format!(
                "Projection {id} is not defined at the {side} revision; compare with --definition {other_side} to use the {other_side} revision's definition"
            );
        }
        let defines = |reference: &str| {
            self.discover(reference)
                .is_ok_and(|definitions| definitions.iter().any(|definition| definition["id"] == id))
        };
        let read = self.fallback_references();
        if let Some((reference, _)) = read.iter().find(|(reference, _)| defines(reference)) {
            return format!(
                "Projection {id} is not defined at the base or the head revision; compare with --definition-revision {reference} to apply the {} definition to both",
                definition_name(reference)
            );
        }
        self.undefined_message(id, &read, missing)
    }

    /// Explains how `other` defines the projection differently, if it does.
    fn definition_notice(&self, id: &str, definition: &Value, digest: &str, other: &Revision, sides: Sides<'_>) -> Option<String> {
        let Sides {
            definition: side,
            other: other_side,
        } = sides;
        let shown = code(id);
        let advice = format!(
            "This comparison uses the {side} revision's definition; compare with `--definition {other_side}` to use the {other_side} revision's version, which runs the {other_side} revision's projection code"
        );
        let Ok(other_definition) = self.definition(other, id) else {
            return Some(format!(
                "The {other_side} revision does not define projection {shown}. This comparison uses the {side} revision's definition"
            ));
        };
        // Presentation defaults don't change what is extracted or compared.
        if projections_engine::extraction_definition(&other_definition) != projections_engine::extraction_definition(definition) {
            return Some(format!(
                "The {other_side} revision changes the definition of projection {shown}. {advice}"
            ));
        }
        match self.definition_digest(&other_definition, other) {
            Ok(other_digest) if other_digest == digest => None,
            _ => Some(format!(
                "The {other_side} revision changes the component code of projection {shown} (declared sources: {}). {advice}",
                artifact::extraction_sources(definition)
                    .iter()
                    .map(|source| code(source))
                    .collect::<Vec<_>>()
                    .join(", ")
            )),
        }
    }
}

/// A comparison and the notices that explain how its revisions define the
/// projection differently.
pub struct Compared {
    pub document: Value,
    pub notices: Vec<String>,
}

impl Compared {
    /// A comparison document with the notices it holds, in their order ([`artifact::set_notices`]).
    pub(super) fn new(document: Value) -> Self {
        let notices = artifact::notices(&document);
        Self { document, notices }
    }

    pub(super) fn batch_item(&self, id: &str) -> Value {
        let mut item = json!({"id":id,"status":changed(&self.document),"comparison":self.document,"notices":self.notices});
        if let Some(review) = review(&self.document) {
            item["review"] = review;
        }
        item
    }
}

/// A definition revision in words: "working tree's", else "<reference>".
pub(super) fn definition_name(reference: &str) -> String {
    if reference == WORKING_TREE {
        "working tree's".to_owned()
    } else {
        reference.to_owned()
    }
}

/// A short commit for messages; other references are unchanged.
pub fn short(reference: &str) -> String {
    if reference.len() >= 40 && reference.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        reference[..12].to_owned()
    } else {
        reference.to_owned()
    }
}

/// A comparison document's batch status, as the engine reviews it
/// ([`projections_engine::review`]): `changed` when a change is reviewable.
/// The engine validated the comparison, so it can't fail to review; were it
/// to, `changed` never hides a change.
pub fn changed(document: &Value) -> &'static str {
    projections_engine::review(&document["comparison"]).map_or("changed", |review| review.status())
}

/// A comparison document's review counts for a batch item, when the engine
/// can review it.
fn review(document: &Value) -> Option<Value> {
    projections_engine::review(&document["comparison"]).ok().map(|review| {
        let mut counts = review.to_json();
        counts.as_object_mut().map(|counts| counts.remove("status"));
        counts
    })
}

/// Parses `<base>[..<head>]` or `<base>...<head>`. One revision compares with
/// the working tree; an empty side means `HEAD`, as in Git.
pub fn parse_range(range: &str) -> Result<(String, String, bool)> {
    ensure!(!range.is_empty(), "A revision range is required");
    let side = |value: &str| {
        if value.is_empty() { "HEAD".to_owned() } else { value.to_owned() }
    };
    Ok(if let Some((base, head)) = range.split_once("...") {
        (side(base), side(head), true)
    } else if let Some((base, head)) = range.split_once("..") {
        (side(base), side(head), false)
    } else {
        (range.to_owned(), "working-tree".to_owned(), false)
    })
}

/// A definition's revision and the other revision of a comparison.
#[derive(Clone, Copy)]
pub struct Sides<'a> {
    pub definition: &'a str,
    pub other: &'a str,
}

impl DefinitionSource {
    pub fn sides(self) -> Sides<'static> {
        match self {
            DefinitionSource::Base => Sides {
                definition: "base",
                other: "head",
            },
            DefinitionSource::Head => Sides {
                definition: "head",
                other: "base",
            },
        }
    }
}
